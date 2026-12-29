import 'reflect-metadata';
import { destination } from 'pino';
import { AppModule } from './app.module.js';
import { createApp } from './app.js';
import { loadConfig } from './shared/config/config.js';
import { shutdown } from './shared/http/shutdown.js';
import { createLogger } from './shared/logging/logger.js';

async function run(): Promise<void> {
  const config = loadConfig(process.env);
  // Commands and tests do without it, but the API must be able to take payments.
  if (config.payments.webhookSecret === undefined) {
    throw new Error('invalid configuration: PAYMENT_WEBHOOK_SECRET is required');
  }
  const logger = createLogger(config.logLevel);
  // once(): a second signal terminates the process immediately.
  const stopRequested = new Promise<void>((resolve) => {
    process.once('SIGINT', () => resolve());
    process.once('SIGTERM', () => resolve());
  });

  const app = await createApp(AppModule.forRoot(config, logger), logger);
  const { host, port } = config.http;
  await (host === undefined ? app.listen(port) : app.listen(port, host));
  logger.info({ address: app.getHttpServer().address() }, 'HTTP server listening');

  await stopRequested;
  logger.info('HTTP server shutting down');
  await shutdown(app, config.shutdownTimeoutMs);
  logger.info('HTTP server stopped');
}

try {
  await run();
  process.exit(0);
} catch (error) {
  createLogger('info', destination({ dest: 2, sync: true })).error({ error }, 'API failed');
  process.exit(1);
}
