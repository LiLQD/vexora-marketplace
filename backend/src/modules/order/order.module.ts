import { type DynamicModule, Module } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { Database } from '../../shared/database/database.js';
import { Baskets } from '../cart/index.js';
import { StockReservations } from '../catalog/index.js';
import { OpenShops, SellerShops } from '../vendor/index.js';
import { CancelOrder } from './application/cancel-order.js';
import { CleanUpOrders } from './application/clean-up-orders.js';
import { CompletedPurchases } from './application/completed-purchases.js';
import { ConfirmReceipt } from './application/confirm-receipt.js';
import { FulfilOrders } from './application/fulfil-orders.js';
import { OrderPayments } from './application/order-payments.js';
import { PlaceOrder } from './application/place-order.js';
import { ViewOrders } from './application/view-orders.js';
import { OrderController } from './delivery/http/order.controller.js';
import { ShopOrderController } from './delivery/http/shop-order.controller.js';
import { OrderCleanupTimer } from './delivery/schedule/order-cleanup.timer.js';
import { PostgresOrderRepository } from './infrastructure/postgres/postgres-order.repository.js';

type Needed = Record<'iam' | 'vendor' | 'catalog' | 'cart', DynamicModule>;

@Module({})
export class OrderModule {
  /** Needs the application's own instances of the modules that take part in checkout. */
  static forRoot({ iam, vendor, catalog, cart }: Needed): DynamicModule {
    return {
      module: OrderModule,
      imports: [iam, vendor, catalog, cart],
      exports: [CompletedPurchases, OrderPayments],
      controllers: [OrderController, ShopOrderController],
      providers: [
        {
          provide: PostgresOrderRepository,
          useFactory: (database: Database) => new PostgresOrderRepository(database),
          inject: [Database],
        },
        {
          provide: PlaceOrder,
          useFactory: (
            orders: PostgresOrderRepository,
            baskets: Baskets,
            stock: StockReservations,
            shops: OpenShops,
            sellers: SellerShops,
          ) => new PlaceOrder(orders, baskets, stock, shops, sellers),
          inject: [PostgresOrderRepository, Baskets, StockReservations, OpenShops, SellerShops],
        },
        {
          provide: ViewOrders,
          useFactory: (orders: PostgresOrderRepository) => new ViewOrders(orders),
          inject: [PostgresOrderRepository],
        },
        {
          provide: CancelOrder,
          useFactory: (
            orders: PostgresOrderRepository,
            views: ViewOrders,
            stock: StockReservations,
          ) => new CancelOrder(orders, views, stock),
          inject: [PostgresOrderRepository, ViewOrders, StockReservations],
        },
        {
          provide: ConfirmReceipt,
          useFactory: (orders: PostgresOrderRepository, views: ViewOrders) =>
            new ConfirmReceipt(orders, views),
          inject: [PostgresOrderRepository, ViewOrders],
        },
        {
          provide: FulfilOrders,
          useFactory: (
            orders: PostgresOrderRepository,
            stock: StockReservations,
            sellers: SellerShops,
          ) => new FulfilOrders(orders, stock, sellers),
          inject: [PostgresOrderRepository, StockReservations, SellerShops],
        },
        {
          provide: OrderPayments,
          useFactory: (
            orders: PostgresOrderRepository,
            views: ViewOrders,
            sales: FulfilOrders,
            stock: StockReservations,
          ) => new OrderPayments(orders, views, sales, stock),
          inject: [PostgresOrderRepository, ViewOrders, FulfilOrders, StockReservations],
        },
        {
          provide: CompletedPurchases,
          useFactory: (orders: PostgresOrderRepository) => new CompletedPurchases(orders),
          inject: [PostgresOrderRepository],
        },
        {
          provide: CleanUpOrders,
          useFactory: (orders: PostgresOrderRepository, stock: StockReservations) =>
            new CleanUpOrders(orders, stock),
          inject: [PostgresOrderRepository, StockReservations],
        },
        {
          provide: OrderCleanupTimer,
          useFactory: (cleanup: CleanUpOrders, logger: PinoLogger) =>
            new OrderCleanupTimer(cleanup, logger, 'Order'),
          inject: [CleanUpOrders, PinoLogger],
        },
      ],
    };
  }
}
