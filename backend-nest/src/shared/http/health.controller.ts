import { Controller, Get } from '@nestjs/common';

@Controller('healthz')
export class HealthController {
  /** Process liveness only; does not check dependencies. */
  @Get()
  check() {
    return { status: 'ok' };
  }
}
