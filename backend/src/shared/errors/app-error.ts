export type ErrorKind =
  | 'bad_request'
  | 'validation'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'too_large'
  | 'media_type'
  | 'throttled'
  | 'unavailable';

type Details = { fields?: Record<string, string>; cause?: unknown };

/** A failure whose code, message, and fields are safe to show. `cause` is only for logs. */
export class AppError extends Error {
  readonly kind: ErrorKind;
  readonly code: string;
  readonly fields: Record<string, string> | undefined;

  constructor(kind: ErrorKind, code: string, message: string, { fields, cause }: Details = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'AppError';
    this.kind = kind;
    this.code = code;
    this.fields = fields;
  }
}
