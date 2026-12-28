import { request, type IncomingHttpHeaders } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { assertDocumented } from './openapi.ts';

export type Reply = { status: number; headers: IncomingHttpHeaders; text: string; json: any; elapsedMs: number };
export type SendOptions = { method?: string; body?: string | Buffer; headers?: Record<string, string>; ip?: string; /** Names a path with parameters. */ documentedAs?: string };

let addresses = 0;
/** A loopback source address with unused rate limits. Linux accepts all of 127.0.0.0/8. */
export function newIp(): string {
  addresses++;
  return `127.10.${addresses >> 8}.${addresses & 255}`;
}

export class Client {
  readonly #baseUrl: string;
  constructor(baseUrl: string) {
    this.#baseUrl = baseUrl;
  }

  send(path: string, { method = 'GET', body, headers = {}, ip = newIp() }: SendOptions = {}): Promise<Reply> {
    const start = performance.now();
    return new Promise((resolve, reject) => {
      const outgoing = request(
        this.#baseUrl + path,
        { method, headers, localAddress: ip, agent: false, timeout: 10_000 },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json: unknown;
            try {
              json = JSON.parse(text);
            } catch {
              json = undefined;
            }
            resolve({ status: response.statusCode!, headers: response.headers, text, json, elapsedMs: performance.now() - start });
          });
        },
      );
      outgoing.on('timeout', () => outgoing.destroy(new Error(`${method} ${path} timed out`)));
      outgoing.on('error', reject);
      outgoing.end(body);
    });
  }

  /** Sends JSON to a documented operation and checks the reply against the OpenAPI document. */
  post(path: string, body: unknown, options: SendOptions = {}): Promise<Reply> {
    return this.json('POST', path, body, options);
  }
  put(path: string, body: unknown, options: SendOptions = {}): Promise<Reply> {
    return this.json('PUT', path, body, options);
  }
  patch(path: string, body: unknown, options: SendOptions = {}): Promise<Reply> {
    return this.json('PATCH', path, body, options);
  }

  /** Sends a request without a body and checks the reply. `documentedAs` names a path with parameters. */
  async call(method: string, path: string, headers: Record<string, string> = {}, documentedAs = path, ip = newIp()): Promise<Reply> {
    const reply = await this.send(path, { method, headers, ip });
    assertDocumented(method, documentedAs, reply);
    return reply;
  }

  async json(method: string, path: string, body: unknown, options: SendOptions = {}): Promise<Reply> {
    const raw = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', ...options.headers };
    const reply = await this.send(path, { ...options, method, body: raw, headers });
    assertDocumented(method, options.documentedAs ?? path, reply);
    return reply;
  }
}

export type Mail = { from: string; to: string[]; subject: string; text: string };

export class Mailbox {
  readonly #url: string;
  constructor(url: string) {
    this.#url = url;
  }

  async #get(path: string): Promise<any> {
    const response = await fetch(this.#url + path, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) throw new Error(`Mailpit ${path}: ${response.status}`);
    return response.json();
  }

  async sentTo(address: string): Promise<Mail[]> {
    const { messages } = await this.#get('/api/v1/messages?limit=500');
    const matching = messages.filter((message: any) => message.To.some((to: any) => to.Address === address));
    return Promise.all(
      matching.map(async ({ ID }: { ID: string }) => {
        const message = await this.#get(`/api/v1/message/${ID}`);
        return {
          from: message.From.Address,
          to: message.To.map((to: any) => to.Address),
          subject: message.Subject,
          text: message.Text,
        };
      }),
    );
  }

  /** Returns the only token sent to an address with this subject. */
  async token(address: string, subject = 'Verify your Vexora email'): Promise<string> {
    const mails = (await this.sentTo(address)).filter((mail) => mail.subject === subject);
    const tokens = mails.flatMap((mail) => mail.text.split(/\s+/).filter((word) => /^[A-Za-z0-9_-]{43}$/.test(word)));
    if (tokens.length !== 1) throw new Error(`expected one token for ${address}, got ${tokens.length}`);
    return tokens[0]!;
  }
}

/** Waits for a condition that another process satisfies shortly. */
export async function eventually(check: () => boolean, timeoutMs = 2000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await sleep(20);
  }
  return check();
}
