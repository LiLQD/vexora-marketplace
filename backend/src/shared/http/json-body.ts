import type { IncomingMessage } from 'node:http';
import { MIMEType } from 'node:util';
import { AppError } from '../errors/app-error.js';

function isJson(contentType: string | undefined): boolean {
  try {
    return new MIMEType(contentType ?? '').essence === 'application/json';
  } catch {
    return false;
  }
}

/** Reads the exact bytes of a request body. */
export function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const settle = (finish: () => void) => {
      request.off('data', onData).off('end', onEnd).off('error', onAbort).off('close', onAbort);
      finish();
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) return void chunks.push(chunk);
      const message = `Request body exceeds ${limit} bytes`;
      settle(() => reject(new AppError('too_large', 'body_too_large', message)));
    };
    const onEnd = () => settle(() => resolve(Buffer.concat(chunks)));
    const onAbort = () => {
      const message = 'Could not read request body';
      settle(() => reject(new AppError('bad_request', 'invalid_json', message)));
    };
    request.on('data', onData).on('end', onEnd).on('error', onAbort).on('close', onAbort);
  });
}

type Value = string | string[] | number;

/**
 * Parses one flat JSON object of strings, lists of strings, and whole numbers. JSON.parse() cannot be used on the
 * whole body because it silently keeps the last of several duplicate keys.
 * Returns undefined for anything else.
 */
export function parseFlatObject(
  body: Uint8Array,
  fields: readonly string[],
  lists: readonly string[] = [],
  integers: readonly string[] = [],
): Record<string, Value> | undefined {
  let text: string;
  try {
    // ignoreBOM keeps a byte order mark in the text, where it is a syntax error.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    return undefined;
  }
  let position = 0;
  const take = (token: RegExp): string | undefined => {
    token.lastIndex = position;
    const match = token.exec(text);
    if (!match) return undefined;
    position = token.lastIndex;
    return match[1];
  };
  // Sticky tokens that skip surrounding JSON whitespace.
  const punctuation = /[ \t\r\n]*([{}[\]:,])[ \t\r\n]*/y;
  // oxlint-disable-next-line no-control-regex -- JSON forbids raw control characters
  const string = /("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")/y;

  // Digits only: a fraction or exponent is left over, and then refused as punctuation.
  const integer = /(-?(?:0|[1-9][0-9]*))/y;

  const takeInteger = (): number | undefined => {
    const value = Number(take(integer) ?? NaN);
    return Number.isSafeInteger(value) ? value : undefined;
  };
  const takeString = (): string | undefined => {
    const token = take(string);
    return token === undefined ? undefined : (JSON.parse(token) as string);
  };
  const takeList = (): string[] | undefined => {
    if (take(punctuation) !== '[') return undefined;
    const items: string[] = [];
    if (text[position] === ']') {
      take(punctuation);
      return items;
    }
    for (;;) {
      const item = takeString();
      if (item === undefined) return undefined;
      items.push(item);
      const next = take(punctuation);
      if (next === ']') return items;
      if (next !== ',') return undefined;
    }
  };

  const result = new Map<string, Value>();
  if (take(punctuation) !== '{') return undefined;
  if (text[position] === '}') {
    take(punctuation);
  } else {
    let separator: string | undefined;
    do {
      const name = takeString();
      if (name === undefined || take(punctuation) !== ':') return undefined;
      if (result.has(name)) return undefined;
      let value: Value | undefined;
      if (fields.includes(name)) value = takeString();
      else if (lists.includes(name)) value = takeList();
      else if (integers.includes(name)) value = takeInteger();
      if (value === undefined) return undefined;
      result.set(name, value);
      separator = take(punctuation);
    } while (separator === ',');
    if (separator !== '}') return undefined;
  }
  return position === text.length ? Object.fromEntries(result) : undefined;
}

type Options<Field extends string, List extends string, Integer extends string> = {
  fields: readonly Field[];
  /** Fields that hold a list of strings. */
  lists?: readonly List[];
  /** Fields that hold a whole number. */
  integers?: readonly Integer[];
  limit: number;
  /** Shown when the body is not one JSON object with only these fields. */
  expected: string;
};

/** Reads a request body that must be one JSON object of known fields. */
export async function readJsonBody<
  Field extends string,
  List extends string = never,
  Integer extends string = never,
>(
  request: IncomingMessage,
  { fields, lists = [], integers = [], limit, expected }: Options<Field, List, Integer>,
): Promise<Partial<Record<Field, string> & Record<List, string[]> & Record<Integer, number>>> {
  if (!isJson(request.headers['content-type'])) {
    const message = 'Content-Type must be application/json';
    throw new AppError('media_type', 'unsupported_media_type', message);
  }
  const input = parseFlatObject(await readBody(request, limit), fields, lists, integers);
  if (!input) throw new AppError('bad_request', 'invalid_json', expected);
  return input as Partial<Record<Field, string> & Record<List, string[]> & Record<Integer, number>>;
}
