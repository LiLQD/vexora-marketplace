import { type DynamicModule, Module } from '@nestjs/common';
import { Database } from '../../shared/database/database.js';
import { ProductOffers } from '../catalog/index.js';
import { PublicNames } from '../iam/index.js';
import { CompletedPurchases } from '../order/index.js';
import { BrowseReviews } from './application/browse-reviews.js';
import { ManageOwnReview } from './application/manage-own-review.js';
import { OwnReviewController } from './delivery/http/own-review.controller.js';
import { PublicReviewController } from './delivery/http/public-review.controller.js';
import { PostgresReviewRepository } from './infrastructure/postgres/postgres-review.repository.js';

type Needed = Record<'iam' | 'catalog' | 'order', DynamicModule>;

@Module({})
export class EngagementModule {
  /** Needs the application's own instances of the modules that know buyers, products, and orders. */
  static forRoot({ iam, catalog, order }: Needed): DynamicModule {
    return {
      module: EngagementModule,
      imports: [iam, catalog, order],
      controllers: [OwnReviewController, PublicReviewController],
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
      ],
    };
  }
}
