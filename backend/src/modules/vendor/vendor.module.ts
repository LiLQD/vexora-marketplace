import { type DynamicModule, Module } from '@nestjs/common';
import { Database } from '../../shared/database/database.js';
import { ManageOwnShop } from './application/manage-own-shop.js';
import { OwnShopController } from './delivery/http/own-shop.controller.js';
import { PostgresShopRepository } from './infrastructure/postgres/postgres-shop.repository.js';

@Module({})
export class VendorModule {
  /** Needs the application's own IamModule, which provides SessionGuard. */
  static forRoot(iam: DynamicModule): DynamicModule {
    return {
      module: VendorModule,
      imports: [iam],
      controllers: [OwnShopController],
      providers: [
        {
          provide: PostgresShopRepository,
          useFactory: (database: Database) => new PostgresShopRepository(database),
          inject: [Database],
        },
        {
          provide: ManageOwnShop,
          useFactory: (shops: PostgresShopRepository) => new ManageOwnShop(shops),
          inject: [PostgresShopRepository],
        },
      ],
    };
  }
}
