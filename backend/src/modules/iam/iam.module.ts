import { type DynamicModule, Module } from '@nestjs/common';
import type { Config } from '../../shared/config/config.js';
import { Database } from '../../shared/database/database.js';
import { AuthenticateSession } from './application/authenticate-session.js';
import { ConfirmVerification } from './application/confirm-verification.js';
import { LogIn } from './application/log-in.js';
import { LogOut } from './application/log-out.js';
import { RegisterUser } from './application/register-user.js';
import { RequestVerification } from './application/request-email-token.js';
import { RegistrationController } from './delivery/http/registration.controller.js';
import { SessionController } from './delivery/http/session.controller.js';
import { VerificationController } from './delivery/http/verification.controller.js';
import { SmtpMailer } from './infrastructure/email/smtp-mailer.js';
import { Argon2PasswordHasher } from './infrastructure/password/argon2-password-hasher.js';
import { PostgresSessionRepository } from './infrastructure/postgres/postgres-session.repository.js';
import { PostgresUserRepository } from './infrastructure/postgres/postgres-user.repository.js';
import { PostgresVerificationRepository } from './infrastructure/postgres/postgres-verification.repository.js';

@Module({})
export class IamModule {
  static forRoot(smtp: Config['smtp']): DynamicModule {
    // Factories keep Nest decorators out of the domain and application layers.
    return {
      module: IamModule,
      controllers: [RegistrationController, VerificationController, SessionController],
      // Lets other modules use @UseGuards(SessionGuard) and @CurrentUser().
      exports: [AuthenticateSession],
      providers: [
        Argon2PasswordHasher,
        {
          provide: PostgresUserRepository,
          useFactory: (database: Database) => new PostgresUserRepository(database),
          inject: [Database],
        },
        {
          provide: PostgresVerificationRepository,
          useFactory: (database: Database) => new PostgresVerificationRepository(database),
          inject: [Database],
        },
        {
          provide: PostgresSessionRepository,
          useFactory: (database: Database) => new PostgresSessionRepository(database),
          inject: [Database],
        },
        { provide: SmtpMailer, useFactory: () => new SmtpMailer(smtp) },
        {
          provide: RegisterUser,
          useFactory: (users: PostgresUserRepository) => new RegisterUser(users),
          inject: [PostgresUserRepository],
        },
        {
          provide: RequestVerification,
          useFactory: (verifications: PostgresVerificationRepository, mailer: SmtpMailer) =>
            new RequestVerification(verifications, {
              send: (...message) => mailer.sendVerification(...message),
            }),
          inject: [PostgresVerificationRepository, SmtpMailer],
        },
        {
          provide: ConfirmVerification,
          useFactory: (
            verifications: PostgresVerificationRepository,
            passwords: Argon2PasswordHasher,
          ) => new ConfirmVerification(verifications, passwords),
          inject: [PostgresVerificationRepository, Argon2PasswordHasher],
        },
        {
          provide: LogIn,
          useFactory: (
            users: PostgresUserRepository,
            passwords: Argon2PasswordHasher,
            sessions: PostgresSessionRepository,
          ) => new LogIn(users, passwords, sessions),
          inject: [PostgresUserRepository, Argon2PasswordHasher, PostgresSessionRepository],
        },
        {
          provide: LogOut,
          useFactory: (sessions: PostgresSessionRepository) => new LogOut(sessions),
          inject: [PostgresSessionRepository],
        },
        {
          provide: AuthenticateSession,
          useFactory: (sessions: PostgresSessionRepository) => new AuthenticateSession(sessions),
          inject: [PostgresSessionRepository],
        },
      ],
    };
  }
}
