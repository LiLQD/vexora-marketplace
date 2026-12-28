import { type DynamicModule, Module } from '@nestjs/common';
import type { Logger } from 'pino';
import { IamModule } from './modules/iam/index.js';
import { VendorModule } from './modules/vendor/index.js';
import type { Config } from './shared/config/config.js';
import { DatabaseModule } from './shared/database/database.module.js';
import { EmailModule } from './shared/email/email.module.js';
import { FoundationModule } from './shared/foundation.module.js';

@Module({})
export class AppModule {
  static forRoot(config: Config, logger: Logger): DynamicModule {
    const iam = IamModule.forRoot();
    return {
      module: AppModule,
      imports: [
        FoundationModule.forRoot(logger),
        DatabaseModule.forRoot(config.database, logger),
        EmailModule.forRoot(config.smtp),
        iam,
        VendorModule.forRoot(iam),
      ],
    };
  }
}
