import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import type { Logger } from 'pino';
import { ErrorFilter } from './shared/http/error.filter.js';
import { HealthController } from './shared/http/health.controller.js';

@Module({})
export class AppModule {
  static forRoot(logger: Logger): DynamicModule {
    return {
      module: AppModule,
      // createApp() mounts request logging; this makes its logger injectable.
      imports: [
        LoggerModule.forRoot({
          pinoHttp: { logger, customAttributeKeys: { err: 'error' } },
          useExisting: true,
        }),
      ],
      controllers: [HealthController],
      providers: [{ provide: APP_FILTER, useClass: ErrorFilter }],
    };
  }
}
