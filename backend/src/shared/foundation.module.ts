import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import type { Logger } from 'pino';
import { ErrorFilter } from './http/error.filter.js';
import { HealthController } from './http/health.controller.js';

/** Everything every route needs: logging, error responses, and liveness. */
@Module({})
export class FoundationModule {
  static forRoot(logger: Logger): DynamicModule {
    return {
      module: FoundationModule,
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
