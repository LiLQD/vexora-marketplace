import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SmtpClient } from '../../../../shared/email/smtp-client.js';
import { SmtpMailer } from './smtp-mailer.js';

const TOKEN = 'a-canonical-test-token';
const LEAK = 'echoed-secret-token SMTP-password';
const never = new AbortController().signal;

let directory: string;
let certificate: { key: Buffer; cert: Buffer };
beforeAll(() => {
  // A throwaway certificate for localhost, valid for one day.
  directory = mkdtempSync(join(tmpdir(), 'vexora-smtp-'));
  const [key, cert] = [join(directory, 'key.pem'), join(directory, 'cert.pem')];
  const subject = ['-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'];
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-keyout',
      key,
      '-out',
      cert,
      ...subject,
    ],
    { stdio: 'pipe' },
  );
  certificate = { key: readFileSync(key), cert: readFileSync(cert) };
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

type Behavior = { startTls?: boolean; auth?: boolean; replies?: Record<string, string | null> };
type Session = { commands: string[]; message: string; encrypted: boolean };

/** A minimal SMTP server. A null reply drops the connection. */
async function smtpServer({ startTls = false, auth = false, replies = {} }: Behavior = {}) {
  const session: Session = { commands: [], message: '', encrypted: false };
  const serve = (socket: Socket) => {
    let buffered = '';
    let inMessage = false;
    const reply = (command: string, fallback: string) => {
      const text = command in replies ? replies[command]! : fallback;
      if (text === null) socket.destroy();
      else socket.write(`${text}\r\n`);
    };
    const onData = (chunk: Buffer) => {
      buffered += chunk.toString();
      for (let end = buffered.indexOf('\r\n'); end >= 0; end = buffered.indexOf('\r\n')) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        if (inMessage) {
          if (line === '.') {
            inMessage = false;
            reply('message', '250 queued');
          } else session.message += `${line}\n`;
          continue;
        }
        session.commands.push(line);
        const command = line.split(/[ :]/, 1)[0]!.toUpperCase();
        if (command === 'EHLO') {
          const extensions = [
            ...(startTls && !session.encrypted ? ['STARTTLS'] : []),
            ...(auth ? ['AUTH PLAIN'] : []),
          ];
          const lines = ['local.test', ...extensions];
          reply(
            'EHLO',
            lines.map((text, i) => `250${i === lines.length - 1 ? ' ' : '-'}${text}`).join('\r\n'),
          );
        } else if (command === 'STARTTLS') {
          socket.off('data', onData);
          socket.write('220 go ahead\r\n');
          const secure = new TLSSocket(socket, { isServer: true, ...certificate });
          secure.on('error', () => undefined);
          secure.on('secure', () => (session.encrypted = true));
          serve(secure);
        } else if (command === 'AUTH') reply('AUTH', '235 accepted');
        else if (command === 'DATA') {
          inMessage = !('DATA' in replies);
          reply('DATA', '354 send');
        } else if (command === 'QUIT') reply('QUIT', '221 bye');
        else reply(command, '250 OK');
      }
    };
    socket.on('error', () => undefined).on('data', onData);
  };
  const server = createServer((socket) => {
    if (replies.greeting !== '') socket.write(`${replies.greeting ?? '220 local.test'}\r\n`);
    serve(socket);
  });
  servers.push(server.listen(0, 'localhost'));
  await once(server, 'listening');
  return { server, session, port: (server.address() as AddressInfo).port };
}

const sender = (
  port: number,
  options: Partial<{ startTls: boolean; credentials: { user: string; pass: string } }> = {},
) =>
  new SmtpMailer(
    new SmtpClient({
      host: 'localhost',
      port,
      from: 'no-reply@example.com',
      startTls: false,
      credentials: undefined,
      ...options,
    }),
  );

describe('SmtpMailer', () => {
  it('delivers the token to one recipient', async () => {
    const { session, port } = await smtpServer();
    await sender(port).sendVerification('buyer@example.com', TOKEN, never);
    expect(session.commands).toContain('MAIL FROM:<no-reply@example.com>');
    expect(session.commands.filter((command) => command.startsWith('RCPT'))).toEqual([
      'RCPT TO:<buyer@example.com>',
    ]);
    expect(session.message).toContain('Subject: Verify your Vexora email');
    expect(session.message).toContain(TOKEN);
    expect(session.message).toContain('POST /api/v1/iam/email-verifications/confirm');
  });

  it('sends reset tokens and change notices', async () => {
    const reset = await smtpServer();
    await sender(reset.port).sendPasswordReset('buyer@example.com', TOKEN, never);
    expect(reset.session.message).toContain('Subject: Reset your Vexora password');
    expect(reset.session.message).toContain(TOKEN);
    expect(reset.session.message).toContain('POST /api/v1/iam/password-resets/confirm');
    const changed = await smtpServer();
    await sender(changed.port).passwordChanged('buyer@example.com', never);
    expect(changed.session.message).toContain('Subject: Your Vexora password was changed');
  });

  it('sends email change tokens to the new address and notices to the old one', async () => {
    const token = await smtpServer();
    await sender(token.port).sendEmailChange('new@example.com', TOKEN, never);
    expect(token.session.commands).toContain('RCPT TO:<new@example.com>');
    expect(token.session.message).toContain('Subject: Confirm your new Vexora email');
    expect(token.session.message).toContain(TOKEN);
    expect(token.session.message).toContain('POST /api/v1/iam/me/email-changes/confirm');
    const requested = await smtpServer();
    await sender(requested.port).emailChangeRequested('old@example.com', never);
    expect(requested.session.commands).toContain('RCPT TO:<old@example.com>');
    expect(requested.session.message).toContain('Subject: Vexora email change requested');
    const changed = await smtpServer();
    await sender(changed.port).emailChanged('old@example.com', never);
    expect(changed.session.message).toContain('Subject: Your Vexora email was changed');
  });

  it.each([
    ['accountDeactivated', 'Your Vexora account was deactivated'],
    ['accountSuspended', 'Your Vexora account was suspended'],
    ['accountRestored', 'Your Vexora account was restored'],
  ] as const)('sends the notice %s', async (notice, subject) => {
    const { session, port } = await smtpServer();
    await sender(port)[notice]('buyer@example.com', never);
    expect(session.commands).toContain('RCPT TO:<buyer@example.com>');
    expect(session.message).toContain(`Subject: ${subject}`);
  });

  it('counts a message as sent once accepted, even if QUIT fails', async () => {
    const { port } = await smtpServer({ replies: { QUIT: null } });
    await sender(port).sendVerification('buyer@example.com', TOKEN, never);
  });

  it.each<[string, Record<string, string | null>]>([
    ['greeting', { greeting: `554 ${LEAK}` }],
    ['sender', { MAIL: `550 ${LEAK}` }],
    ['recipient', { RCPT: `550 ${LEAK}` }],
    ['message', { message: `550 ${LEAK}` }],
    ['lost acknowledgement', { message: null }],
  ])('hides the server reply when delivery fails at: %s', async (_name, replies) => {
    const { port } = await smtpServer({ replies });
    const error = await sender(port)
      .sendVerification('buyer@example.com', TOKEN, never)
      .catch((thrown: unknown) => thrown);
    expect(error).toEqual(new Error('SMTP delivery failed'));
    expect((error as Error).cause).toBeUndefined();
  });

  it('refuses to continue without STARTTLS when it is required', async () => {
    const { session, port } = await smtpServer({ auth: true });
    const secure = sender(port, { startTls: true, credentials: { user: 'user', pass: 'secret' } });
    await expect(secure.sendVerification('buyer@example.com', TOKEN, never)).rejects.toThrow(
      'SMTP delivery failed',
    );
    expect(session.commands.join()).not.toMatch(/AUTH|MAIL/);
  });

  it('refuses an untrusted certificate before sending credentials', async () => {
    const { session, port } = await smtpServer({ startTls: true, auth: true });
    const secure = sender(port, { startTls: true, credentials: { user: 'user', pass: 'secret' } });
    await expect(secure.sendVerification('buyer@example.com', TOKEN, never)).rejects.toThrow(
      'SMTP delivery failed',
    );
    expect(session.commands).toContain('STARTTLS');
    expect(session.commands.join()).not.toMatch(/AUTH|MAIL/);
  });

  it('authenticates and sends only after a verified STARTTLS upgrade', async () => {
    const defaults = getCACertificates('default');
    setDefaultCACertificates([...defaults, certificate.cert.toString()]);
    try {
      const { session, port } = await smtpServer({ startTls: true, auth: true });
      const secure = sender(port, {
        startTls: true,
        credentials: { user: 'user', pass: 'secret' },
      });
      await secure.sendVerification('buyer@example.com', TOKEN, never);
      const names = session.commands.map((command) => command.split(/[ :]/, 1)[0]);
      expect(names.slice(0, 5)).toEqual(['EHLO', 'STARTTLS', 'EHLO', 'AUTH', 'MAIL']);
      expect(session.encrypted).toBe(true);
      expect(session.message).toContain(TOKEN);
    } finally {
      setDefaultCACertificates(defaults);
    }
  });

  it('closes the connection when the time limit is reached', async () => {
    const { server, port } = await smtpServer({ replies: { greeting: '' } });
    const closed = once(server, 'connection').then(([socket]) => once(socket as Socket, 'close'));
    const start = performance.now();
    const sending = sender(port).sendVerification(
      'buyer@example.com',
      TOKEN,
      AbortSignal.timeout(50),
    );
    await expect(sending).rejects.toThrow('SMTP delivery failed');
    await closed;
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});
