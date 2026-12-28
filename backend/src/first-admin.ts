import { destination } from 'pino';
import { GrantFirstAdmin } from './modules/iam/application/grant-first-admin.js';
import { PostgresRoleRepository } from './modules/iam/infrastructure/postgres/postgres-role.repository.js';
import { loadConfig } from './shared/config/config.js';
import { Database } from './shared/database/database.js';
import { createLogger } from './shared/logging/logger.js';

const errors = createLogger('info', destination({ dest: 2, sync: true }));
let database: Database | undefined;
try {
  // Only the database URL matters here; everything else uses its default.
  const config = loadConfig({ DATABASE_URL: process.env.DATABASE_URL });
  database = new Database(config.database, errors);
  const useCase = new GrantFirstAdmin(new PostgresRoleRepository(database));
  await useCase.execute(process.env.EMAIL ?? '', AbortSignal.timeout(10_000));
  createLogger('info').info('First admin granted');
} catch (error) {
  errors.error({ error }, 'First admin not granted');
  process.exitCode = 1;
} finally {
  await database?.onApplicationShutdown();
}
