import { type DynamicModule, Module } from '@nestjs/common';
import type { Logger } from 'pino';
import type { Config } from '../config/config.js';
import { Database } from './database.js';

@Module({})
export class DatabaseModule {
  static forRoot(config: Config['database'], logger: Logger): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: [{ provide: Database, useFactory: () => new Database(config, logger) }],
      exports: [Database],
    };
  }
}
