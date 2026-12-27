import { type DynamicModule, Module } from '@nestjs/common';
import type { Logger } from 'pino';
import { IamModule } from './modules/iam/iam.module.js';
import type { Config } from './shared/config/config.js';
import { DatabaseModule } from './shared/database/database.module.js';
import { FoundationModule } from './shared/foundation.module.js';

@Module({})
export class AppModule {
  static forRoot(config: Config, logger: Logger): DynamicModule {
    return {
      module: AppModule,
      imports: [
        FoundationModule.forRoot(logger),
        DatabaseModule.forRoot(config.database, logger),
        IamModule.forRoot(config.smtp),
      ],
    };
  }
}
