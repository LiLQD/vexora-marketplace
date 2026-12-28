const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Checked before a query, because PostgreSQL fails on malformed IDs and accepts other spellings. */
export const isUuid = (text: string): boolean => UUID.test(text);
