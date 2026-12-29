import { Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { readBody } from '../../../../shared/http/json-body.js';
import { ReceivePayment } from '../../application/receive-payment.js';

/**
 * For the payment provider, which has no session: its signature is the only proof.
 * There is no rate limit, because refusing its messages would delay real payments.
 */
@Controller('api/v1/payments/webhook')
export class PaymentWebhookController {
  constructor(private readonly payments: ReceivePayment) {}

  @Post()
  @HttpCode(204)
  async receive(@Req() request: Request): Promise<void> {
    const body = await readBody(request, 4096);
    const signature = request.get('payment-signature');
    await this.payments.receive(body, signature, AbortSignal.timeout(5_000));
  }
}
