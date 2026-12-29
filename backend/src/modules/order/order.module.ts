import { type DynamicModule, Module } from '@nestjs/common';
import { Database } from '../../shared/database/database.js';
import { Baskets } from '../cart/index.js';
import { StockReservations } from '../catalog/index.js';
import { OpenShops, SellerShops } from '../vendor/index.js';
import { PlaceOrder } from './application/place-order.js';
import { ViewOrders } from './application/view-orders.js';
import { OrderController } from './delivery/http/order.controller.js';
import { PostgresOrderRepository } from './infrastructure/postgres/postgres-order.repository.js';

type Needed = Record<'iam' | 'vendor' | 'catalog' | 'cart', DynamicModule>;

@Module({})
export class OrderModule {
  /** Needs the application's own instances of the modules that take part in checkout. */
  static forRoot({ iam, vendor, catalog, cart }: Needed): DynamicModule {
    return {
      module: OrderModule,
      imports: [iam, vendor, catalog, cart],
      controllers: [OrderController],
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
      ],
    };
  }
}
