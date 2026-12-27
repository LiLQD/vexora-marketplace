import type { Server } from 'node:http';
import type { DynamicModule, INestApplication, Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger as NestLogger } from 'nestjs-pino';
import type { Logger } from 'pino';
import { HttpAdapter } from './shared/http/http.adapter.js';
import { requestLogging } from './shared/logging/request-logging.js';

/** Creates the application without listening, so tests and main() share one setup. */
export async function createApp(
  root: DynamicModule | Type,
  logger: Logger,
): Promise<INestApplication<Server>> {
  const app = await NestFactory.create<INestApplication<Server>>(root, new HttpAdapter(), {
    abortOnError: false,
    bodyParser: false,
    bufferLogs: true,
  });
  app.useLogger(app.get(NestLogger));
  // Ahead of Nest's own middleware, so even unroutable requests are identified and logged.
  app.use(requestLogging(logger));
  return app;
}
