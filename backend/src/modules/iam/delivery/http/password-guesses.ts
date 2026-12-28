import { AppError } from '../../../../shared/errors/app-error.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';

/**
 * Limits guesses of the current password by someone using a stolen session.
 * Shared, so every operation that asks for it draws on the same allowance.
 */
export class PasswordGuesses {
  private readonly byUser = new RateLimiter(5, 15 * 60_000);

  /** Runs work that checks the user's current password. */
  async limit<T>(userId: string, work: () => Promise<T>): Promise<T> {
    this.byUser.enforce(userId, 'Too many password attempts; retry later');
    try {
      const result = await work();
      this.byUser.reset(userId);
      return result;
    } catch (error) {
      // Counted up front to bound parallel guesses, but only a wrong password is a guess.
      const wrong = error instanceof AppError && error.code === 'incorrect_password';
      if (!wrong) this.byUser.undo(userId);
      throw error;
    }
  }
}
