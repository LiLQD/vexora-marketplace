import { type DynamicModule, Module } from '@nestjs/common';
import type { Logger } from 'pino';
import { CartModule } from './modules/cart/index.js';
import { CatalogModule } from './modules/catalog/index.js';
import { EngagementModule } from './modules/engagement/index.js';
import { IamModule } from './modules/iam/index.js';
import { OrderModule } from './modules/order/index.js';
import { PaymentModule } from './modules/payment/index.js';
import { VendorModule } from './modules/vendor/index.js';
import type { Config } from './shared/config/config.js';
import { DatabaseModule } from './shared/database/database.module.js';
import { EmailModule } from './shared/email/email.module.js';
import { FoundationModule } from './shared/foundation.module.js';

@Module({})
export class AppModule {
  static forRoot(config: Config, logger: Logger): DynamicModule {
    const iam = IamModule.forRoot();
    const vendor = VendorModule.forRoot(iam);
    const catalog = CatalogModule.forRoot(iam, vendor);
    const cart = CartModule.forRoot(iam, catalog);
    const order = OrderModule.forRoot({ iam, vendor, catalog, cart });
    return {
      module: AppModule,
      imports: [
        FoundationModule.forRoot(logger),
        DatabaseModule.forRoot(config.database, logger),
        EmailModule.forRoot(config.smtp),
        iam,
        vendor,
        catalog,
        cart,
        order,
        PaymentModule.forRoot({ iam, vendor, order }, config.payments),
        EngagementModule.forRoot({ iam, vendor, catalog, order }),
      ],
    };
  }
}
