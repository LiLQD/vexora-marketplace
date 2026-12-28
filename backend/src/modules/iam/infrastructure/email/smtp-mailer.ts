import type { SmtpClient } from '../../../../shared/email/smtp-client.js';
import type { AccountStatusNotifier } from '../../domain/account-status.js';
import type { EmailChangeMessages } from '../../domain/email-change.js';
import type { PasswordChangeNotifier } from '../../domain/password-change.js';

export class SmtpMailer
  implements PasswordChangeNotifier, EmailChangeMessages, AccountStatusNotifier
{
  constructor(private readonly smtp: SmtpClient) {}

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
    await this.smtp.send(email, 'Verify your Vexora email', lines, signal);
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
    await this.smtp.send(email, 'Reset your Vexora password', lines, signal);
  }

  async passwordChanged(email: string, signal: AbortSignal): Promise<void> {
    const lines = [
      'The password of your Vexora account was changed.',
      'All earlier sessions were logged out.',
      '',
      'If this was not you, reset your password now:',
      'POST /api/v1/iam/password-resets',
    ];
    await this.smtp.send(email, 'Your Vexora password was changed', lines, signal);
  }

  async sendEmailChange(newEmail: string, token: string, signal: AbortSignal): Promise<void> {
    const lines = [
      'Your email change token (valid for 30 minutes):',
      token,
      '',
      'While logged in, submit it as the token field in:',
      'POST /api/v1/iam/me/email-changes/confirm',
      '',
      'Only the most recently requested token is valid.',
      'If you did not ask for this, ignore this email.',
    ];
    await this.smtp.send(newEmail, 'Confirm your new Vexora email', lines, signal);
  }

  async emailChangeRequested(currentEmail: string, signal: AbortSignal): Promise<void> {
    const lines = [
      'Someone with your password asked to move your Vexora account',
      'to another email address. It has not moved yet.',
      '',
      'If this was not you, reset your password now, which cancels it:',
      'POST /api/v1/iam/password-resets',
    ];
    await this.smtp.send(currentEmail, 'Vexora email change requested', lines, signal);
  }

  async emailChanged(previousEmail: string, signal: AbortSignal): Promise<void> {
    const lines = [
      'Your Vexora account now uses another email address.',
      'This address can no longer log in or reset the password.',
      'All earlier sessions were logged out.',
      '',
      'If this was not you, contact Vexora support.',
    ];
    await this.smtp.send(previousEmail, 'Your Vexora email was changed', lines, signal);
  }

  async accountDeactivated(email: string, signal: AbortSignal): Promise<void> {
    const lines = [
      'Your Vexora account was deactivated, as asked for with your password.',
      'You can no longer log in, and all sessions were logged out.',
      '',
      'To restore the account, or if this was not you, contact Vexora support.',
    ];
    await this.smtp.send(email, 'Your Vexora account was deactivated', lines, signal);
  }

  async accountSuspended(email: string, signal: AbortSignal): Promise<void> {
    const lines = [
      'Your Vexora account was suspended by an administrator.',
      'You can no longer log in, and all sessions were logged out.',
      '',
      'If you have questions, contact Vexora support.',
    ];
    await this.smtp.send(email, 'Your Vexora account was suspended', lines, signal);
  }

  async accountRestored(email: string, signal: AbortSignal): Promise<void> {
    const lines = [
      'Your Vexora account was restored by an administrator.',
      'You can log in again with your password.',
    ];
    await this.smtp.send(email, 'Your Vexora account was restored', lines, signal);
  }
}
