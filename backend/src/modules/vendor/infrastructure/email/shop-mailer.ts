import type { SmtpClient } from '../../../../shared/email/smtp-client.js';
import type { ShopReviewNotifier } from '../../domain/shop-review.js';
import type { ShopStatusNotifier } from '../../domain/shop-status.js';

/** Texts written by users stay out of the subject. */
export class ShopMailer implements ShopReviewNotifier, ShopStatusNotifier {
  constructor(private readonly smtp: SmtpClient) {}

  async shopApproved(email: string, shopName: string, signal: AbortSignal): Promise<void> {
    const lines = ['Your Vexora shop was approved:', shopName];
    await this.smtp.send(email, 'Your Vexora shop was approved', lines, signal);
  }

  async shopRejected(
    email: string,
    shopName: string,
    reason: string,
    signal: AbortSignal,
  ): Promise<void> {
    const lines = [
      'Your application for a Vexora shop was rejected:',
      shopName,
      '',
      'Reason:',
      reason,
      '',
      'Change the shop to send it for review again:',
      'PATCH /api/v1/vendor/shop',
    ];
    await this.smtp.send(email, 'Your Vexora shop was rejected', lines, signal);
  }

  async shopSuspended(
    email: string,
    shopName: string,
    reason: string,
    signal: AbortSignal,
  ): Promise<void> {
    const lines = [
      'Your Vexora shop was suspended and is no longer public:',
      shopName,
      '',
      'Reason:',
      reason,
      '',
      'You can still correct its description:',
      'PATCH /api/v1/vendor/shop',
      'Then contact Vexora support to have it restored.',
    ];
    await this.smtp.send(email, 'Your Vexora shop was suspended', lines, signal);
  }

  async shopRestored(email: string, shopName: string, signal: AbortSignal): Promise<void> {
    const lines = ['Your Vexora shop was restored and is public again:', shopName];
    await this.smtp.send(email, 'Your Vexora shop was restored', lines, signal);
  }
}
