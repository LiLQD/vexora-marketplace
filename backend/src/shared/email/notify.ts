/** Returns whether the email was sent. What it reports has already happened, so failing is no error. */
export async function notify(send: (signal: AbortSignal) => Promise<void>): Promise<boolean> {
  try {
    // Its own limit: earlier work may have used up the request's time.
    await send(AbortSignal.timeout(2_000));
    return true;
  } catch {
    return false;
  }
}
