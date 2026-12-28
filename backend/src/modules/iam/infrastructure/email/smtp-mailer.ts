import { isIP } from 'node:net';
import { createTransport } from 'nodemailer';
import type { Config } from '../../../../shared/config/config.js';
import type { PasswordChangeNotifier } from '../../domain/password-change.js';

const TIMEOUT_MS = 2_000;

export class SmtpMailer implements PasswordChangeNotifier {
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

  /** Lines are short, so messages stay readable without transfer encoding. */
  async sendVerification(email: string, token: string, signal: AbortSignal): Promise<void> {
    const lines = [
      'Your verification token (valid for 30 minutes):',
      token,
      '',
      'Submit it as the token field, with a password you choose, in:',
      'POST /api/v1/iam/email-verifications/confirm',
      '',
      'Only the most recently requested token is valid.',
      'If you did not register this account, ignore this email.',
    ];
    await this.send(email, 'Verify your Vexora email', lines, signal);
  }

  async sendPasswordReset(email: string, token: string, signal: AbortSignal): Promise<void> {
    const lines = [
      'Your password reset token (valid for 30 minutes):',
      token,
      '',
      'Submit it as the token field, with your new password, in:',
      'POST /api/v1/iam/password-resets/confirm',
      '',
      'Only the most recently requested token is valid.',
      'If you did not ask for this, ignore this email.',
      'Your password has not changed.',
    ];
    await this.send(email, 'Reset your Vexora password', lines, signal);
  }

  async passwordChanged(email: string, signal: AbortSignal): Promise<void> {
    const lines = [
      'The password of your Vexora account was changed.',
      'All earlier sessions were logged out.',
      '',
      'If this was not you, reset your password now:',
      'POST /api/v1/iam/password-resets',
    ];
    await this.send(email, 'Your Vexora password was changed', lines, signal);
  }

  private async send(email: string, subject: string, lines: string[], signal: AbortSignal) {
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
