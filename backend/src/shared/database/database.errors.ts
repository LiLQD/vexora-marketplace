import { DrizzleQueryError } from 'drizzle-orm/errors';
import { DatabaseError } from 'pg';
import { AppError } from '../errors/app-error.js';

/**
 * Returns the driver's own error. Drizzle's wrapper must never be logged: its
 * message contains the query parameters, such as password hashes.
 */
export function driverError(error: unknown): unknown {
  return error instanceof DrizzleQueryError ? error.cause : error;
}

/** Whether a named constraint or unique index refused the change. */
export function violatesConstraint(error: unknown, constraint: string): boolean {
  const cause = driverError(error);
  return cause instanceof DatabaseError && cause.constraint === constraint;
}

// Failures raised by pg itself; they have no SQLSTATE or system error code.
const DRIVER_OUTAGE =
  /^(timeout exceeded when trying to connect|Connection terminated|Query read timeout|Client has encountered a connection error|Client was closed)/;

/** Reports temporary failures that a caller may retry. */
export function isUnavailable(error: unknown): boolean {
  if (error instanceof DatabaseError) {
    const code = error.code ?? '';
    return (
      code.startsWith('08') || // connection exception
      ['53300', '57014', '57P01', '57P02', '57P03'].includes(code) // full, timed out, or restarting
    );
  }
  // DOMException from AbortSignal.timeout(), which is an Error in Node.js.
  if (!(error instanceof Error)) return false;
  if (error.name === 'TimeoutError') return true;
  // Connecting to a name with several addresses fails with an AggregateError.
  if (error instanceof AggregateError) return error.errors.some(isUnavailable);
  return 'syscall' in error || DRIVER_OUTAGE.test(error.message);
}

/** Translates a failed query into an error that is safe to log and return. */
export function translateDatabaseError(
  error: unknown,
  operation: string,
  unavailableMessage: string,
): Error {
  const cause = driverError(error);
  return isUnavailable(cause)
    ? new AppError('unavailable', 'database_unavailable', unavailableMessage, { cause })
    : new Error(`${operation} failed`, { cause });
}
