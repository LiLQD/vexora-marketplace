import { createHash } from 'node:crypto';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';

const THROTTLED = 'Too many login attempts; retry later';

/** Limits password guesses. Shared, because a password reset forgives earlier ones. */
export class LoginAttempts {
  private readonly byIp = new RateLimiter(10, 60_000);
  // Per address and email together: a limit per email alone would let anyone
  // lock its owner out.
  private readonly byIpAndEmail = new RateLimiter(5, 15 * 60_000);

  countRequest(ip: string): void {
    this.byIp.enforce(ip, THROTTLED);
  }

  countGuess(ip: string, email: string): void {
    this.byIpAndEmail.enforce(keyOf(ip, email), THROTTLED);
  }

  undoGuess(ip: string, email: string): void {
    this.byIpAndEmail.undo(keyOf(ip, email));
  }

  forgetGuesses(ip: string, email: string): void {
    this.byIpAndEmail.reset(keyOf(ip, email));
  }
}

/** Hashed, so the limiter's memory holds no email addresses. */
function keyOf(ip: string, email: string): string {
  return createHash('sha256').update(`${ip}\0${email}`).digest('base64');
}
