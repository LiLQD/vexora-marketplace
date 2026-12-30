import { type DynamicModule, Module } from '@nestjs/common';
import { Database } from '../../shared/database/database.js';
import { SmtpClient } from '../../shared/email/smtp-client.js';
import { ActiveUsers } from './application/active-users.js';
import { AuthenticateSession } from './application/authenticate-session.js';
import { ChangeAccountStatus } from './application/change-account-status.js';
import { ChangePassword } from './application/change-password.js';
import { ChangeRoles } from './application/change-roles.js';
import { ConfirmEmailChange } from './application/confirm-email-change.js';
import { ConfirmPasswordReset } from './application/confirm-password-reset.js';
import { ConfirmVerification } from './application/confirm-verification.js';
import { DeactivateAccount } from './application/deactivate-account.js';
import { LogIn } from './application/log-in.js';
import { LogOut } from './application/log-out.js';
import { ManageSessions } from './application/manage-sessions.js';
import { PublicNames } from './application/public-names.js';
import { RegisterUser } from './application/register-user.js';
import { RequestEmailChange } from './application/request-email-change.js';
import { RequestPasswordReset, RequestVerification } from './application/request-email-token.js';
import { UpdateProfile } from './application/update-profile.js';
import { UserContacts } from './application/user-contacts.js';
import { AccountStatusController } from './delivery/http/account-status.controller.js';
import { EmailChangeController } from './delivery/http/email-change.controller.js';
import { LoginAttempts } from './delivery/http/login-attempts.js';
import { PasswordGuesses } from './delivery/http/password-guesses.js';
import { PasswordController } from './delivery/http/password.controller.js';
import { ProfileController } from './delivery/http/profile.controller.js';
import { RegistrationController } from './delivery/http/registration.controller.js';
import { RoleController } from './delivery/http/role.controller.js';
import { SessionListController } from './delivery/http/session-list.controller.js';
import { SessionController } from './delivery/http/session.controller.js';
import { VerificationController } from './delivery/http/verification.controller.js';
import { SmtpMailer } from './infrastructure/email/smtp-mailer.js';
import { Argon2PasswordHasher } from './infrastructure/password/argon2-password-hasher.js';
import { PostgresAccountStatusRepository } from './infrastructure/postgres/postgres-account-status.repository.js';
import { PostgresEmailChangeRepository } from './infrastructure/postgres/postgres-email-change.repository.js';
import {
  PostgresPasswordChangeRepository,
  PostgresPasswordResetRepository,
} from './infrastructure/postgres/postgres-password.repositories.js';
import { PostgresRoleRepository } from './infrastructure/postgres/postgres-role.repository.js';
import { PostgresSessionRepository } from './infrastructure/postgres/postgres-session.repository.js';
import { PostgresUserRepository } from './infrastructure/postgres/postgres-user.repository.js';
import { PostgresVerificationRepository } from './infrastructure/postgres/postgres-verification.repository.js';

@Module({})
export class IamModule {
  static forRoot(): DynamicModule {
    // Factories keep Nest decorators out of the domain and application layers.
    return {
      module: IamModule,
      controllers: [
        RegistrationController,
        VerificationController,
        SessionController,
        SessionListController,
        PasswordController,
        ProfileController,
        EmailChangeController,
        RoleController,
        AccountStatusController,
      ],
      // Lets other modules use SessionGuard, AdminGuard, and @CurrentUser().
      exports: [ActiveUsers, AuthenticateSession, PublicNames, UserContacts],
      providers: [
        Argon2PasswordHasher,
        LoginAttempts,
        PasswordGuesses,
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
        {
          provide: PostgresPasswordResetRepository,
          useFactory: (database: Database) => new PostgresPasswordResetRepository(database),
          inject: [Database],
        },
        {
          provide: PostgresPasswordChangeRepository,
          useFactory: (database: Database) => new PostgresPasswordChangeRepository(database),
          inject: [Database],
        },
        {
          provide: PostgresEmailChangeRepository,
          useFactory: (database: Database) => new PostgresEmailChangeRepository(database),
          inject: [Database],
        },
        {
          provide: PostgresRoleRepository,
          useFactory: (database: Database) => new PostgresRoleRepository(database),
          inject: [Database],
        },
        {
          provide: PostgresAccountStatusRepository,
          useFactory: (database: Database) => new PostgresAccountStatusRepository(database),
          inject: [Database],
        },
        {
          provide: SmtpMailer,
          useFactory: (smtp: SmtpClient) => new SmtpMailer(smtp),
          inject: [SmtpClient],
        },
        {
          provide: ActiveUsers,
          useFactory: (users: PostgresUserRepository) => new ActiveUsers(users),
          inject: [PostgresUserRepository],
        },
        {
          provide: PublicNames,
          useFactory: (users: PostgresUserRepository) => new PublicNames(users),
          inject: [PostgresUserRepository],
        },
        {
          provide: UserContacts,
          useFactory: (users: PostgresUserRepository) => new UserContacts(users),
          inject: [PostgresUserRepository],
        },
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
          provide: RequestPasswordReset,
          useFactory: (resets: PostgresPasswordResetRepository, mailer: SmtpMailer) =>
            new RequestPasswordReset(resets, {
              send: (...message) => mailer.sendPasswordReset(...message),
            }),
          inject: [PostgresPasswordResetRepository, SmtpMailer],
        },
        {
          provide: ConfirmPasswordReset,
          useFactory: (
            resets: PostgresPasswordResetRepository,
            passwords: Argon2PasswordHasher,
            mailer: SmtpMailer,
          ) => new ConfirmPasswordReset(resets, passwords, mailer),
          inject: [PostgresPasswordResetRepository, Argon2PasswordHasher, SmtpMailer],
        },
        {
          provide: ChangePassword,
          useFactory: (
            users: PostgresUserRepository,
            passwords: Argon2PasswordHasher,
            changes: PostgresPasswordChangeRepository,
            mailer: SmtpMailer,
          ) => new ChangePassword(users, passwords, changes, mailer),
          inject: [
            PostgresUserRepository,
            Argon2PasswordHasher,
            PostgresPasswordChangeRepository,
            SmtpMailer,
          ],
        },
        {
          provide: UpdateProfile,
          useFactory: (users: PostgresUserRepository) => new UpdateProfile(users),
          inject: [PostgresUserRepository],
        },
        {
          provide: RequestEmailChange,
          useFactory: (
            users: PostgresUserRepository,
            passwords: Argon2PasswordHasher,
            changes: PostgresEmailChangeRepository,
            mailer: SmtpMailer,
          ) => new RequestEmailChange(users, passwords, changes, mailer),
          inject: [
            PostgresUserRepository,
            Argon2PasswordHasher,
            PostgresEmailChangeRepository,
            SmtpMailer,
          ],
        },
        {
          provide: ConfirmEmailChange,
          useFactory: (changes: PostgresEmailChangeRepository, mailer: SmtpMailer) =>
            new ConfirmEmailChange(changes, mailer),
          inject: [PostgresEmailChangeRepository, SmtpMailer],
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
          provide: ChangeRoles,
          useFactory: (
            users: PostgresUserRepository,
            passwords: Argon2PasswordHasher,
            roles: PostgresRoleRepository,
          ) => new ChangeRoles(users, passwords, roles),
          inject: [PostgresUserRepository, Argon2PasswordHasher, PostgresRoleRepository],
        },
        {
          provide: DeactivateAccount,
          useFactory: (
            users: PostgresUserRepository,
            passwords: Argon2PasswordHasher,
            accounts: PostgresAccountStatusRepository,
            mailer: SmtpMailer,
          ) => new DeactivateAccount(users, passwords, accounts, mailer),
          inject: [
            PostgresUserRepository,
            Argon2PasswordHasher,
            PostgresAccountStatusRepository,
            SmtpMailer,
          ],
        },
        {
          provide: ChangeAccountStatus,
          useFactory: (
            users: PostgresUserRepository,
            passwords: Argon2PasswordHasher,
            accounts: PostgresAccountStatusRepository,
            mailer: SmtpMailer,
          ) => new ChangeAccountStatus(users, passwords, accounts, mailer),
          inject: [
            PostgresUserRepository,
            Argon2PasswordHasher,
            PostgresAccountStatusRepository,
            SmtpMailer,
          ],
        },
        {
          provide: ManageSessions,
          useFactory: (sessions: PostgresSessionRepository) => new ManageSessions(sessions),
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
