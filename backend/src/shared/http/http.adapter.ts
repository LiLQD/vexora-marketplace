import { createServer } from 'node:http';
import { MethodNotAllowedException, type NestApplicationOptions } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import express, { type NextFunction, type Request, type Response } from 'express';

// The part of Express's router layers used below; match() is missing from its types.
type RouteLayer = { route?: { stack: { method: string }[] }; match(path: string): boolean };

function createExpress() {
  const app = express();
  // These must be set before the first use(), which creates the router.
  app.enable('case sensitive routing');
  app.enable('strict routing');
  app.disable('x-powered-by');
  app.disable('etag');
  // Forwarded headers are untrusted: request.ip is always the peer address.
  app.disable('trust proxy');
  return app;
}

/** Express adapter with this API's routing, JSON response, and timeout rules. */
export class HttpAdapter extends ExpressAdapter {
  constructor() {
    super(createExpress());
  }

  override initHttpServer(options: NestApplicationOptions): void {
    super.initHttpServer(options);
    // Nest cannot pass server options, so replace the unused server it created.
    const server = createServer(
      {
        headersTimeout: 5_000,
        requestTimeout: 15_000,
        keepAliveTimeout: 60_000,
        // The default checks the two request limits only every 30 seconds.
        connectionsCheckingInterval: 1_000,
      },
      this.getInstance(),
    );
    server.setTimeout(15_000);
    this.setHttpServer(server);
  }

  /** Sends JSON exactly as documented: no charset parameter and never cached. */
  override reply(response: Response, body: unknown, statusCode?: number): void {
    if (statusCode !== undefined) response.statusCode = statusCode;
    response.setHeader('Cache-Control', 'no-store');
    if (body === undefined) {
      // A 204 must not announce content.
      response.end();
      return;
    }
    const payload = Buffer.from(`${JSON.stringify(body)}\n`);
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Content-Length', payload.length);
    response.end(payload);
  }

  /** Express answers 404 for a known path with the wrong method; answer 405 instead. */
  override setNotFoundHandler(handler: Function, prefix?: string): void {
    this.use((request: Request, response: Response, next: NextFunction) => {
      const allowed = this.allowedMethods(request);
      if (allowed.length === 0) return next();
      response.setHeader('Allow', allowed.join(', '));
      next(new MethodNotAllowedException());
    });
    super.setNotFoundHandler(handler, prefix);
  }

  private allowedMethods({ method, path }: Request): string[] {
    const allowed = new Set<string>();
    const layers = this.getInstance<express.Express>().router.stack as unknown as RouteLayer[];
    for (const layer of layers) {
      if (!layer.route || !layer.match(path)) continue;
      const methods = layer.route.stack.map((handler) => handler.method.toUpperCase());
      // A route that accepts this method has already run and passed the request
      // on, so it is one of Nest's middleware wrappers rather than an endpoint.
      if (methods.includes(method)) continue;
      for (const accepted of methods) allowed.add(accepted);
    }
    if (allowed.has('GET')) allowed.add('HEAD');
    return [...allowed].sort();
  }
}
