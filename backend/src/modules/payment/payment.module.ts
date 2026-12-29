import { type DynamicModule, Module } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { Config } from '../../shared/config/config.js';
import { Database } from '../../shared/database/database.js';
import { OrderPayments } from '../order/index.js';
import { SellerShops } from '../vendor/index.js';
import { CleanUpPayments } from './application/clean-up-payments.js';
import { CleanUpWallets } from './application/clean-up-wallets.js';
import { ReceivePayment } from './application/receive-payment.js';
import { RefundOrder } from './application/refund-order.js';
import { StartPayment } from './application/start-payment.js';
import { ViewPayments } from './application/view-payments.js';
import { ViewWallet } from './application/view-wallet.js';
import { WithdrawMoney } from './application/withdraw-money.js';
import { PaymentController } from './delivery/http/payment.controller.js';
import { PaymentWebhookController } from './delivery/http/payment-webhook.controller.js';
import { RefundController } from './delivery/http/refund.controller.js';
import { WalletController } from './delivery/http/wallet.controller.js';
import { PaymentCleanupTimer } from './delivery/schedule/payment-cleanup.timer.js';
import { WalletCleanupTimer } from './delivery/schedule/wallet-cleanup.timer.js';
import { PostgresPaymentRepository } from './infrastructure/postgres/postgres-payment.repository.js';
import { PostgresWalletRepository } from './infrastructure/postgres/postgres-wallet.repository.js';
import { SimulatedProvider } from './infrastructure/provider/simulated-provider.js';

@Module({})
export class PaymentModule {
  /** Needs the application's own instances of the modules that take part in payments. */
  static forRoot(
    { iam, vendor, order }: Record<'iam' | 'vendor' | 'order', DynamicModule>,
    { webhookSecret }: Config['payments'],
  ): DynamicModule {
    return {
      module: PaymentModule,
      imports: [iam, vendor, order],
      controllers: [
        PaymentWebhookController,
        PaymentController,
        RefundController,
        WalletController,
      ],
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
        {
          provide: PostgresWalletRepository,
          useFactory: (database: Database) => new PostgresWalletRepository(database),
          inject: [Database],
        },
        {
          provide: ViewWallet,
          useFactory: (wallets: PostgresWalletRepository, sellers: SellerShops) =>
            new ViewWallet(wallets, sellers),
          inject: [PostgresWalletRepository, SellerShops],
        },
        {
          provide: WithdrawMoney,
          useFactory: (wallets: PostgresWalletRepository, sellers: SellerShops) =>
            new WithdrawMoney(wallets, sellers),
          inject: [PostgresWalletRepository, SellerShops],
        },
        {
          provide: CleanUpWallets,
          useFactory: (
            wallets: PostgresWalletRepository,
            orders: OrderPayments,
            bank: SimulatedProvider,
          ) => new CleanUpWallets(wallets, orders, bank),
          inject: [PostgresWalletRepository, OrderPayments, SimulatedProvider],
        },
        {
          provide: WalletCleanupTimer,
          useFactory: (cleanup: CleanUpWallets, logger: PinoLogger) =>
            new WalletCleanupTimer(cleanup, logger, 'Wallet'),
          inject: [CleanUpWallets, PinoLogger],
        },
      ],
    };
  }
}
