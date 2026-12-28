import { isIP } from 'node:net';
import { createTransport } from 'nodemailer';
import type { Config } from '../config/config.js';

const TIMEOUT_MS = 2_000;

/** Sends plain text. Each module writes its own messages. */
export class SmtpClient {
  private readonly transport;

  constructor(private readonly config: Config['smtp']) {
    this.transport = createTransport({
      host: config.host,
      port: config.port,
      name: 'localhost', // Do not reveal the machine's name to the mail server.
      secure: false,
      requireTLS: config.startTls,
      ignoreTLS: !config.startTls,
      tls: {
        minVersion: 'TLSv1.2',
        ...(isIP(config.host) === 0 && { servername: config.host }),
      },
      ...(config.credentials && { auth: config.credentials, forceAuth: true }),
      dnsTimeout: TIMEOUT_MS,
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: TIMEOUT_MS,
      logger: false,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  async send(email: string, subject: string, lines: string[], signal: AbortSignal): Promise<void> {
    try {
      await this.transport.sendMail({
        // Structured addresses are never parsed for display names or lists.
        from: { name: '', address: this.config.from },
        to: { name: '', address: email },
        subject,
        text: `${lines.join('\n')}\n`,
        signal,
      });
    } catch {
      // No cause: server replies may repeat credentials or the message.
      throw new Error('SMTP delivery failed');
    }
  }
}
