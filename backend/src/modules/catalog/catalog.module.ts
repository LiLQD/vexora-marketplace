import { type DynamicModule, Module } from '@nestjs/common';
import { Database } from '../../shared/database/database.js';
import { SellerShops } from '../vendor/index.js';
import { ManageProducts } from './application/manage-products.js';
import { StockReservations } from './application/stock-reservations.js';
import { ProductController } from './delivery/http/product.controller.js';
import { PostgresReservationRepository } from './infrastructure/postgres/postgres-reservation.repository.js';
import { PostgresProductRepository } from './infrastructure/postgres/postgres-product.repository.js';

@Module({})
export class CatalogModule {
  /** Needs the application's own IamModule, for SessionGuard, and VendorModule, for SellerShops. */
  static forRoot(iam: DynamicModule, vendor: DynamicModule): DynamicModule {
    return {
      module: CatalogModule,
      imports: [iam, vendor],
      controllers: [ProductController],
      exports: [StockReservations],
      providers: [
        {
          provide: PostgresReservationRepository,
          useFactory: (database: Database) => new PostgresReservationRepository(database),
          inject: [Database],
        },
        {
          provide: StockReservations,
          useFactory: (reservations: PostgresReservationRepository) =>
            new StockReservations(reservations),
          inject: [PostgresReservationRepository],
        },
        {
          provide: PostgresProductRepository,
          useFactory: (database: Database) => new PostgresProductRepository(database),
          inject: [Database],
        },
        {
          provide: ManageProducts,
          useFactory: (products: PostgresProductRepository, sellers: SellerShops) =>
            new ManageProducts(products, sellers),
          inject: [PostgresProductRepository, SellerShops],
        },
      ],
    };
  }
}
