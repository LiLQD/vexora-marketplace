import { type DynamicModule, Module } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { Config } from '../../shared/config/config.js';
import { Database } from '../../shared/database/database.js';
import { OrderPayments } from '../order/index.js';
import { CleanUpPayments } from './application/clean-up-payments.js';
import { ReceivePayment } from './application/receive-payment.js';
import { RefundOrder } from './application/refund-order.js';
import { StartPayment } from './application/start-payment.js';
import { ViewPayments } from './application/view-payments.js';
import { PaymentController } from './delivery/http/payment.controller.js';
import { PaymentWebhookController } from './delivery/http/payment-webhook.controller.js';
import { RefundController } from './delivery/http/refund.controller.js';
import { PaymentCleanupTimer } from './delivery/schedule/payment-cleanup.timer.js';
import { PostgresPaymentRepository } from './infrastructure/postgres/postgres-payment.repository.js';
import { SimulatedProvider } from './infrastructure/provider/simulated-provider.js';

@Module({})
export class PaymentModule {
  /** Needs the application's own IamModule, for SessionGuard, and OrderModule, for OrderPayments. */
  static forRoot(
    iam: DynamicModule,
    order: DynamicModule,
    { webhookSecret }: Config['payments'],
  ): DynamicModule {
    return {
      module: PaymentModule,
      imports: [iam, order],
      controllers: [PaymentWebhookController, PaymentController, RefundController],
      providers: [
        { provide: SimulatedProvider, useFactory: () => new SimulatedProvider(webhookSecret) },
        {
          provide: PostgresPaymentRepository,
          useFactory: (database: Database) => new PostgresPaymentRepository(database),
          inject: [Database],
        },
        {
          provide: StartPayment,
          useFactory: (payments: PostgresPaymentRepository, orders: OrderPayments) =>
            new StartPayment(payments, orders),
          inject: [PostgresPaymentRepository, OrderPayments],
        },
        {
          provide: ViewPayments,
          useFactory: (payments: PostgresPaymentRepository) => new ViewPayments(payments),
          inject: [PostgresPaymentRepository],
        },
        {
          provide: ReceivePayment,
          useFactory: (
            provider: SimulatedProvider,
            payments: PostgresPaymentRepository,
            orders: OrderPayments,
          ) => new ReceivePayment(provider, payments, orders),
          inject: [SimulatedProvider, PostgresPaymentRepository, OrderPayments],
        },
        {
          provide: RefundOrder,
          useFactory: (payments: PostgresPaymentRepository, orders: OrderPayments) =>
            new RefundOrder(payments, orders),
          inject: [PostgresPaymentRepository, OrderPayments],
        },
        {
          provide: CleanUpPayments,
          useFactory: (
            payments: PostgresPaymentRepository,
            orders: OrderPayments,
            provider: SimulatedProvider,
          ) => new CleanUpPayments(payments, orders, provider),
          inject: [PostgresPaymentRepository, OrderPayments, SimulatedProvider],
        },
        {
          provide: PaymentCleanupTimer,
          useFactory: (cleanup: CleanUpPayments, logger: PinoLogger) =>
            new PaymentCleanupTimer(cleanup, logger, 'Payment'),
          inject: [CleanUpPayments, PinoLogger],
        },
      ],
    };
  }
}
