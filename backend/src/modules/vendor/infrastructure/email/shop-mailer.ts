import type { SmtpClient } from '../../../../shared/email/smtp-client.js';
import type { ShopReviewNotifier } from '../../domain/shop-review.js';

/** Texts written by users stay out of the subject. */
export class ShopMailer implements ShopReviewNotifier {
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
}
