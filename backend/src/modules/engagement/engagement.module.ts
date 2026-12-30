import { type DynamicModule, Module } from '@nestjs/common';
import { Database } from '../../shared/database/database.js';
import { ProductOffers, ProductShops } from '../catalog/index.js';
import { PublicNames } from '../iam/index.js';
import { CompletedPurchases } from '../order/index.js';
import { SellerShops } from '../vendor/index.js';
import { AnswerReview } from './application/answer-review.js';
import { BrowseReviews } from './application/browse-reviews.js';
import { ManageOwnReview } from './application/manage-own-review.js';
import { ModerateReviews } from './application/moderate-reviews.js';
import { ModerationController } from './delivery/http/moderation.controller.js';
import { OwnReviewController } from './delivery/http/own-review.controller.js';
import { PublicReviewController } from './delivery/http/public-review.controller.js';
import { ReplyController } from './delivery/http/reply.controller.js';
import { PostgresModerationRepository } from './infrastructure/postgres/postgres-moderation.repository.js';
import { PostgresReviewRepository } from './infrastructure/postgres/postgres-review.repository.js';

type Needed = Record<'iam' | 'vendor' | 'catalog' | 'order', DynamicModule>;

@Module({})
export class EngagementModule {
  /** Needs the application's own instances of the modules that know users, shops, products, and orders. */
  static forRoot({ iam, vendor, catalog, order }: Needed): DynamicModule {
    return {
      module: EngagementModule,
      imports: [iam, vendor, catalog, order],
      controllers: [
        ModerationController,
        OwnReviewController,
        PublicReviewController,
        ReplyController,
      ],
      providers: [
        {
          provide: PostgresReviewRepository,
          useFactory: (database: Database) => new PostgresReviewRepository(database),
          inject: [Database],
        },
        {
          provide: ManageOwnReview,
          useFactory: (reviews: PostgresReviewRepository, purchases: CompletedPurchases) =>
            new ManageOwnReview(reviews, purchases),
          inject: [PostgresReviewRepository, CompletedPurchases],
        },
        {
          provide: BrowseReviews,
          useFactory: (
            reviews: PostgresReviewRepository,
            products: ProductOffers,
            authors: PublicNames,
          ) => new BrowseReviews(reviews, products, authors),
          inject: [PostgresReviewRepository, ProductOffers, PublicNames],
        },
        {
          provide: AnswerReview,
          useFactory: (
            replies: PostgresReviewRepository,
            sellers: SellerShops,
            products: ProductShops,
          ) => new AnswerReview(replies, sellers, products),
          inject: [PostgresReviewRepository, SellerShops, ProductShops],
        },
        {
          provide: PostgresModerationRepository,
          useFactory: (database: Database) => new PostgresModerationRepository(database),
          inject: [Database],
        },
        {
          provide: ModerateReviews,
          useFactory: (
            reviews: PostgresModerationRepository,
            sellers: SellerShops,
            products: ProductShops,
          ) => new ModerateReviews(reviews, sellers, products),
          inject: [PostgresModerationRepository, SellerShops, ProductShops],
        },
      ],
    };
  }
}
