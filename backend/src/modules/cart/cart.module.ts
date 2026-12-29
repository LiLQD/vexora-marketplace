import { type DynamicModule, Module } from '@nestjs/common';
import { Database } from '../../shared/database/database.js';
import { ProductOffers } from '../catalog/index.js';
import { Baskets } from './application/baskets.js';
import { ManageCart } from './application/manage-cart.js';
import { CartController } from './delivery/http/cart.controller.js';
import { PostgresCartRepository } from './infrastructure/postgres/postgres-cart.repository.js';

@Module({})
export class CartModule {
  /** Needs the application's own IamModule, for SessionGuard, and CatalogModule, for ProductOffers. */
  static forRoot(iam: DynamicModule, catalog: DynamicModule): DynamicModule {
    return {
      module: CartModule,
      imports: [iam, catalog],
      controllers: [CartController],
      exports: [Baskets],
      providers: [
        {
          provide: PostgresCartRepository,
          useFactory: (database: Database) => new PostgresCartRepository(database),
          inject: [Database],
        },
        {
          provide: ManageCart,
          useFactory: (carts: PostgresCartRepository, offers: ProductOffers) =>
            new ManageCart(carts, offers),
          inject: [PostgresCartRepository, ProductOffers],
        },
        {
          provide: Baskets,
          useFactory: (cart: ManageCart, carts: PostgresCartRepository) => new Baskets(cart, carts),
          inject: [ManageCart, PostgresCartRepository],
        },
      ],
    };
  }
}
