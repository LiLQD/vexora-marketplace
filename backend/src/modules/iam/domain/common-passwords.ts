// V1: small original curated list of common long patterns; not a breached-password corpus.
// Authored for this repository; maintained with the password policy. Compare in lowercase.
export const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  'passwordpassword',
  'passwordpasswordpassword',
  '123456789012345',
  '1234567890123456',
  '12345678901234567890',
  'qwertyuiopasdfgh',
  'qwertyuiopasdfghjkl',
  'letmeinletmeinletmein',
  'iloveyouiloveyou',
  'password123456789',
  'abcdefghijklmnop',
  'aaaaaaaaaaaaaaa',
]);
