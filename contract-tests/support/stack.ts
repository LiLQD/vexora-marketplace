import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = resolve(import.meta.dirname, '../..');
// Opt-in for Linux hosts without bridge/veth support.
const hostNetwork = process.env.IAM_TEST_HOST_NETWORK === '1';

type Command = { file: string; args: string[] };

/** Compiled outside the source tree so parallel test files do not share dist/. */
async function buildBackend(out: string): Promise<void> {
  const source = join(root, 'backend');
  const tsc = join(source, 'node_modules/typescript/bin/tsc');
  const steps: Command[] = [
    { file: 'node', args: [tsc, '-p', 'tsconfig.build.json', '--outDir', join(out, 'dist')] },
    { file: 'cp', args: ['-r', 'package.json', 'migrations', out] },
    { file: 'ln', args: ['-s', join(source, 'node_modules'), join(out, 'node_modules')] },
  ];
  for (const { file, args } of steps) await run(file, args, { cwd: source });
}

// Test files run in parallel, and the port is only taken a moment after it is chosen.
// So each process has its own ports, below those that the system gives to connections.
let nextPort = 20_000 + (process.pid % 1_000) * 12;

async function freePort(): Promise<number> {
  for (;;) {
    const port = nextPort++;
    const server = createServer().listen(port, '127.0.0.1');
    const isFree = await once(server, 'listening').then(
      () => true,
      () => false,
    );
    if (!isFree) continue;
    server.close();
    await once(server, 'close');
    return port;
  }
}

async function until(what: string, check: () => Promise<boolean>, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return;
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const reachable = async (url: string) => (await fetch(url, { signal: AbortSignal.timeout(1000) })).ok;

type Container = { id: string; ports: number[] };

/** Starts a disposable container whose ports are only reachable from loopback. */
async function startContainer(
  image: string,
  containerPorts: number[],
  options: string[],
  hostArgs: (ports: number[]) => string[],
  args: string[] = [],
): Promise<Container> {
  const base = ['run', '--detach', '--rm', '--label', 'vexora.contract-tests=1', ...options];
  if (hostNetwork) {
    const ports: number[] = [];
    for (const _ of containerPorts) ports.push(await freePort());
    const { stdout } = await run('docker', [...base, '--network', 'host', image, ...hostArgs(ports), ...args]);
    return { id: stdout.trim(), ports };
  }
  const publish = containerPorts.flatMap((port) => ['--publish', `127.0.0.1::${port}`]);
  const { stdout } = await run('docker', [...base, ...publish, image, ...args]);
  const id = stdout.trim();
  const ports: number[] = [];
  for (const port of containerPorts) {
    const mapping = await run('docker', ['port', id, `${port}/tcp`]);
    ports.push(Number(mapping.stdout.trim().split(':').at(-1)));
  }
  return { id, ports };
}

export class Stack {
  baseUrl = '';
  mailUrl = '';
  logs = '';
  #out = '';
  #databaseUrl = '';
  #api: ChildProcess | undefined;
  #postgres: Container | undefined;
  #mailpit: Container | undefined;

  static async start(): Promise<Stack> {
    const stack = new Stack();
    try {
      await stack.#start();
      return stack;
    } catch (error) {
      await stack.dispose();
      throw error;
    }
  }

  async #start(): Promise<void> {
    this.#out = await mkdtemp(join(tmpdir(), 'vexora-contract-'));

    const outcomes = await Promise.allSettled([
      buildBackend(this.#out),
      this.#startPostgres(),
      this.#startMailpit(),
    ]);
    for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;

    const port = await freePort();
    this.baseUrl = `http://127.0.0.1:${port}`;
    const [postgresPort] = this.#postgres!.ports;
    this.#databaseUrl = `postgres://contract:isolated_test_only@127.0.0.1:${postgresPort}/contract?sslmode=disable`;
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      HTTP_ADDR: `127.0.0.1:${port}`,
      LOG_LEVEL: 'INFO',
      SHUTDOWN_TIMEOUT: '10s',
      DATABASE_URL: this.#databaseUrl,
      SMTP_ADDR: `127.0.0.1:${this.#mailpit!.ports[0]}`,
      SMTP_FROM: 'no-reply@vexora.local',
      SMTP_TLS: 'none',
    };
    await run('node', [join(this.#out, 'dist/migrate.js')], { cwd: this.#out, env });

    const api = spawn('node', [join(this.#out, 'dist/main.js')], {
      cwd: this.#out,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.#api = api;
    for (const stream of [api.stdout, api.stderr]) stream.setEncoding('utf8').on('data', (chunk) => (this.logs += chunk));
    await until('API', async () => {
      if (api.exitCode !== null) return true;
      return reachable(`${this.baseUrl}/healthz`);
    });
    if (api.exitCode !== null) throw new Error(`API exited with ${api.exitCode}:\n${this.logs}`);
  }

  async #startPostgres(): Promise<void> {
    const env = { POSTGRES_USER: 'contract', POSTGRES_PASSWORD: 'isolated_test_only', POSTGRES_DB: 'contract' };
    const options = Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`]);
    const container = await startContainer('postgres:18.1', [5432], options, ([port]) => [
      'postgres', '-p', String(port), '-c', 'listen_addresses=127.0.0.1',
    ]);
    this.#postgres = container;
    const port = hostNetwork ? container.ports[0] : 5432;
    // TCP only: the image's temporary initialization server listens on a Unix socket.
    await until('PostgreSQL', async () => {
      await run('docker', ['exec', container.id, 'pg_isready', '-h', '127.0.0.1', '-p', String(port), '-U', 'contract']);
      return true;
    });
  }

  async #startMailpit(): Promise<void> {
    const container = await startContainer(
      'axllent/mailpit:v1.35.1',
      [1025, 8025],
      [],
      ([smtp, http]) => ['--smtp', `127.0.0.1:${smtp}`, '--listen', `127.0.0.1:${http}`],
      ['--disable-version-check', '--smtp-disable-rdns'],
    );
    this.#mailpit = container;
    this.mailUrl = `http://127.0.0.1:${container.ports[1]}`;
    await until('Mailpit', () => reachable(`${this.mailUrl}/readyz`));
  }

  /** Runs the operator's command, and keeps its output with the API's logs. */
  async firstAdmin(email: string): Promise<{ ok: boolean; output: string }> {
    const env = { PATH: process.env.PATH, DATABASE_URL: this.#databaseUrl, EMAIL: email };
    const { ok, output } = await run('node', [join(this.#out, 'dist/first-admin.js')], { cwd: this.#out, env }).then(
      ({ stdout }) => ({ ok: true, output: stdout }),
      ({ stderr }) => ({ ok: false, output: String(stderr) }),
    );
    this.logs += output;
    return { ok, output };
  }

  /** Stands in for the payment module, which does not exist yet: nothing in the API can pay for an order. */
  async payOrder(id: string): Promise<void> {
    const { id: container, ports } = this.#postgres!;
    const port = hostNetwork ? ports[0] : 5432;
    const sql = `UPDATE orders.orders SET status = 'confirmed' WHERE id = '${id}' AND status = 'pending_payment'`;
    const { stdout } = await run('docker', [
      'exec', '--env', 'PGPASSWORD=isolated_test_only', container, 'psql', '-h', '127.0.0.1', '-p', String(port), '-U', 'contract', '-c', sql,
    ]);
    if (stdout.trim() !== 'UPDATE 1') throw new Error(`order ${id} was not paid: ${stdout}`);
  }

  async stopMail(): Promise<void> {
    await run('docker', ['stop', '--timeout', '5', this.#mailpit!.id]);
  }

  async stopDatabase(): Promise<void> {
    // SIGINT is PostgreSQL's fast shutdown: it disconnects clients immediately.
    await run('docker', ['stop', '--signal', 'SIGINT', '--timeout', '5', this.#postgres!.id]);
  }

  /** Sends SIGTERM and resolves with the API's exit code. */
  async terminate(): Promise<number | null> {
    const api = this.#api!;
    if (api.exitCode !== null) return api.exitCode;
    const exit = once(api, 'exit');
    api.kill('SIGTERM');
    const [code] = await exit;
    return code;
  }

  async dispose(): Promise<void> {
    const api = this.#api;
    if (api && api.exitCode === null && api.signalCode === null) {
      const exit = once(api, 'exit');
      api.kill('SIGKILL');
      await exit;
    }
    const ids = [this.#postgres, this.#mailpit].flatMap((container) => (container ? [container.id] : []));
    // Containers stopped by a test are already gone, so failures here are expected.
    await Promise.all(ids.map((id) => run('docker', ['rm', '--force', '--volumes', id]).catch(() => undefined)));
    if (this.#out) await rm(this.#out, { recursive: true, force: true });
  }
}
