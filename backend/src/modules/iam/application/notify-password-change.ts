import type { PasswordChangeNotifier } from '../domain/password-change.js';

/** Returns whether the email was sent. The password has already changed, so failing is no error. */
export async function notifyPasswordChange(
  notifier: PasswordChangeNotifier,
  email: string,
): Promise<boolean> {
  try {
    // Its own limit: hashing and storing may have used up the request's time.
    await notifier.passwordChanged(email, AbortSignal.timeout(2_000));
    return true;
  } catch {
    return false;
  }
}
