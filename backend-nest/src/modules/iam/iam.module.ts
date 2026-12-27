import { Module } from '@nestjs/common';
import { Database } from '../../shared/database/database.js';
import { RegisterUser } from './application/register-user.js';
import { RegistrationController } from './delivery/http/registration.controller.js';
import { Argon2PasswordHasher } from './infrastructure/password/argon2-password-hasher.js';
import { PostgresUserRepository } from './infrastructure/postgres/postgres-user.repository.js';

// Factories keep Nest decorators out of the domain and application layers.
@Module({
  controllers: [RegistrationController],
  providers: [
    Argon2PasswordHasher,
    {
      provide: PostgresUserRepository,
      useFactory: (database: Database) => new PostgresUserRepository(database),
      inject: [Database],
    },
    {
      provide: RegisterUser,
      useFactory: (users: PostgresUserRepository, passwords: Argon2PasswordHasher) =>
        new RegisterUser(users, passwords),
      inject: [PostgresUserRepository, Argon2PasswordHasher],
    },
  ],
})
export class IamModule {}
