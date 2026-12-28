import { type DynamicModule, Module } from '@nestjs/common';
import type { Config } from '../config/config.js';
import { SmtpClient } from './smtp-client.js';

@Module({})
export class EmailModule {
  static forRoot(config: Config['smtp']): DynamicModule {
    return {
      module: EmailModule,
      global: true,
      providers: [{ provide: SmtpClient, useFactory: () => new SmtpClient(config) }],
      exports: [SmtpClient],
    };
  }
}
