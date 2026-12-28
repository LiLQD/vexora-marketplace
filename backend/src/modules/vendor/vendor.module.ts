import { type DynamicModule, Module } from '@nestjs/common';
import { Database } from '../../shared/database/database.js';
import { SmtpClient } from '../../shared/email/smtp-client.js';
import { ActiveUsers, UserContacts } from '../iam/index.js';
import { ChangeShopStatus } from './application/change-shop-status.js';
import { ListShops } from './application/list-shops.js';
import { ManageOwnShop } from './application/manage-own-shop.js';
import { OpenShops } from './application/open-shops.js';
import { ReviewShop } from './application/review-shop.js';
import { SellerShops } from './application/seller-shops.js';
import { ViewShop } from './application/view-shop.js';
import { OwnShopController } from './delivery/http/own-shop.controller.js';
import { PublicShopController } from './delivery/http/public-shop.controller.js';
import { ShopReviewController } from './delivery/http/shop-review.controller.js';
import { ShopStatusController } from './delivery/http/shop-status.controller.js';
import { ShopMailer } from './infrastructure/email/shop-mailer.js';
import { PostgresShopReviewRepository } from './infrastructure/postgres/postgres-shop-review.repository.js';
import { PostgresShopRepository } from './infrastructure/postgres/postgres-shop.repository.js';

@Module({})
export class VendorModule {
  /** Needs the application's own IamModule, which provides the guards and lookups of users. */
  static forRoot(iam: DynamicModule): DynamicModule {
    return {
      module: VendorModule,
      imports: [iam],
      controllers: [
        OwnShopController,
        PublicShopController,
        ShopReviewController,
        ShopStatusController,
      ],
      exports: [OpenShops, SellerShops],
      providers: [
        {
          provide: SellerShops,
          useFactory: (shops: PostgresShopRepository) => new SellerShops(shops),
          inject: [PostgresShopRepository],
        },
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
        {
          provide: PostgresShopReviewRepository,
          useFactory: (database: Database) => new PostgresShopReviewRepository(database),
          inject: [Database],
        },
        {
          provide: ShopMailer,
          useFactory: (smtp: SmtpClient) => new ShopMailer(smtp),
          inject: [SmtpClient],
        },
        {
          provide: ListShops,
          useFactory: (shops: PostgresShopReviewRepository) => new ListShops(shops),
          inject: [PostgresShopReviewRepository],
        },
        {
          provide: ReviewShop,
          useFactory: (
            shops: PostgresShopReviewRepository,
            owners: UserContacts,
            mailer: ShopMailer,
          ) => new ReviewShop(shops, owners, mailer),
          inject: [PostgresShopReviewRepository, UserContacts, ShopMailer],
        },
        {
          provide: ChangeShopStatus,
          useFactory: (
            shops: PostgresShopReviewRepository,
            owners: UserContacts,
            mailer: ShopMailer,
          ) => new ChangeShopStatus(shops, owners, mailer),
          inject: [PostgresShopReviewRepository, UserContacts, ShopMailer],
        },
        {
          provide: OpenShops,
          useFactory: (shops: PostgresShopRepository, owners: ActiveUsers) =>
            new OpenShops(shops, owners),
          inject: [PostgresShopRepository, ActiveUsers],
        },
        {
          provide: ViewShop,
          useFactory: (shops: OpenShops) => new ViewShop(shops),
          inject: [OpenShops],
        },
      ],
    };
  }
}
