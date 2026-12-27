import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';

/** Stops accepting connections and drains active requests, up to a deadline. */
export async function shutdown(app: INestApplication<Server>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      app.getHttpServer().closeAllConnections();
      reject(new Error(`shutdown did not finish within ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    await Promise.race([app.close(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
