import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = resolve(import.meta.dirname, '../..');
// Same opt-in as the Go integration tests, for Linux hosts without bridge/veth support.
const hostNetwork = process.env.IAM_TEST_HOST_NETWORK === '1';

type Command = { file: string; args: string[]; cwd: string };
type Target = { build(out: string): Command[]; migrate(out: string): Command; start(out: string): Command };

// Each backend under test only has to say how it is built, migrated, and started.
const targets: Record<string, Target> = {
  go: {
    build: (out) => [
      { file: 'go', args: ['build', '-o', `${out}/`, './cmd/api', './cmd/migrate'], cwd: join(root, 'backend') },
    ],
    migrate: (out) => ({ file: join(out, 'migrate'), args: ['up'], cwd: out }),
    start: (out) => ({ file: join(out, 'api'), args: [], cwd: out }),
  },
  nest: {
    // Compiled outside the source tree so parallel test files do not share dist/.
    build: (out) => {
      const source = join(root, 'backend-nest');
      const tsc = join(source, 'node_modules/typescript/bin/tsc');
      return [
        { file: 'node', args: [tsc, '-p', 'tsconfig.build.json', '--outDir', join(out, 'dist')], cwd: source },
        { file: 'cp', args: ['-r', 'package.json', 'migrations', out], cwd: source },
        { file: 'ln', args: ['-s', join(source, 'node_modules'), join(out, 'node_modules')], cwd: source },
      ];
    },
    migrate: (out) => ({ file: 'node', args: [join(out, 'dist/migrate.js')], cwd: out }),
    start: (out) => ({ file: 'node', args: [join(out, 'dist/main.js')], cwd: out }),
  },
};

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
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
    const name = process.env.CONTRACT_TARGET ?? 'go';
    const target = targets[name];
    if (!target) throw new Error(`CONTRACT_TARGET must be one of: ${Object.keys(targets).join(', ')}`);
    this.#out = await mkdtemp(join(tmpdir(), 'vexora-contract-'));

    const outcomes = await Promise.allSettled([
      (async () => {
        for (const step of target.build(this.#out)) await run(step.file, step.args, { cwd: step.cwd });
      })(),
      this.#startPostgres(),
      this.#startMailpit(),
    ]);
    for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;

    const port = await freePort();
    this.baseUrl = `http://127.0.0.1:${port}`;
    const [postgresPort] = this.#postgres!.ports;
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      HTTP_ADDR: `127.0.0.1:${port}`,
      LOG_LEVEL: 'INFO',
      SHUTDOWN_TIMEOUT: '10s',
      DATABASE_URL: `postgres://contract:isolated_test_only@127.0.0.1:${postgresPort}/contract?sslmode=disable`,
      SMTP_ADDR: `127.0.0.1:${this.#mailpit!.ports[0]}`,
      SMTP_FROM: 'no-reply@vexora.local',
      SMTP_TLS: 'none',
    };
    const migrate = target.migrate(this.#out);
    await run(migrate.file, migrate.args, { cwd: migrate.cwd, env });

    const start = target.start(this.#out);
    const api = spawn(start.file, start.args, { cwd: start.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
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
