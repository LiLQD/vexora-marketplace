import { type DynamicModule, Module } from '@nestjs/common';
import { Database } from '../../shared/database/database.js';
import { OpenShops, SellerShops } from '../vendor/index.js';
import { BrowseProducts } from './application/browse-products.js';
import { ManageCategories } from './application/manage-categories.js';
import { ManageProducts } from './application/manage-products.js';
import { ProductOffers } from './application/product-offers.js';
import { ProductShops } from './application/product-shops.js';
import { StockReservations } from './application/stock-reservations.js';
import { CategoryAdminController } from './delivery/http/category-admin.controller.js';
import { CategoryController } from './delivery/http/category.controller.js';
import { PublicProductController } from './delivery/http/public-product.controller.js';
import { ProductController } from './delivery/http/product.controller.js';
import { PostgresCategoryRepository } from './infrastructure/postgres/postgres-category.repository.js';
import { PostgresPublishedProductRepository } from './infrastructure/postgres/postgres-published-product.repository.js';
import { PostgresReservationRepository } from './infrastructure/postgres/postgres-reservation.repository.js';
import { PostgresProductRepository } from './infrastructure/postgres/postgres-product.repository.js';

@Module({})
export class CatalogModule {
  /** Needs the application's own IamModule, for its guards, and VendorModule, for its shops. */
  static forRoot(iam: DynamicModule, vendor: DynamicModule): DynamicModule {
    return {
      module: CatalogModule,
      imports: [iam, vendor],
      controllers: [
        CategoryAdminController,
        CategoryController,
        ProductController,
        PublicProductController,
      ],
      exports: [ProductOffers, ProductShops, StockReservations],
      providers: [
        {
          provide: PostgresPublishedProductRepository,
          useFactory: (database: Database) => new PostgresPublishedProductRepository(database),
          inject: [Database],
        },
        {
          provide: ProductOffers,
          useFactory: (products: PostgresPublishedProductRepository, shops: OpenShops) =>
            new ProductOffers(products, shops),
          inject: [PostgresPublishedProductRepository, OpenShops],
        },
        {
          provide: BrowseProducts,
          useFactory: (products: PostgresPublishedProductRepository, shops: OpenShops) =>
            new BrowseProducts(products, shops),
          inject: [PostgresPublishedProductRepository, OpenShops],
        },
        {
          provide: PostgresCategoryRepository,
          useFactory: (database: Database) => new PostgresCategoryRepository(database),
          inject: [Database],
        },
        {
          provide: ManageCategories,
          useFactory: (categories: PostgresCategoryRepository) => new ManageCategories(categories),
          inject: [PostgresCategoryRepository],
        },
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
          provide: ProductShops,
          useFactory: (products: PostgresProductRepository) => new ProductShops(products),
          inject: [PostgresProductRepository],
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
