import { destination } from 'pino';
import { loadConfig } from './shared/config/config.js';
import { migrateUp } from './shared/database/migrate.js';
import { createLogger } from './shared/logging/logger.js';

try {
  // Only the database URL matters here; everything else uses its default.
  await migrateUp(loadConfig({ DATABASE_URL: process.env.DATABASE_URL }).database.url);
  createLogger('info').info('Migrations applied');
} catch (error) {
  createLogger('info', destination({ dest: 2, sync: true })).error({ error }, 'Migration failed');
  process.exitCode = 1;
}
