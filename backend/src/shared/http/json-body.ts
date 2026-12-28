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

function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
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

/**
 * Parses one flat JSON object of strings and lists of strings. JSON.parse() cannot be used on the
 * whole body because it silently keeps the last of several duplicate keys.
 * Returns undefined for anything else.
 */
export function parseStringObject(
  body: Uint8Array,
  fields: readonly string[],
  lists: readonly string[] = [],
): Record<string, string | string[]> | undefined {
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

  const result = new Map<string, string | string[]>();
  if (take(punctuation) !== '{') return undefined;
  if (text[position] === '}') {
    take(punctuation);
  } else {
    let separator: string | undefined;
    do {
      const name = takeString();
      if (name === undefined || take(punctuation) !== ':') return undefined;
      const isList = lists.includes(name);
      if ((!isList && !fields.includes(name)) || result.has(name)) return undefined;
      const value = isList ? takeList() : takeString();
      if (value === undefined) return undefined;
      result.set(name, value);
      separator = take(punctuation);
    } while (separator === ',');
    if (separator !== '}') return undefined;
  }
  return position === text.length ? Object.fromEntries(result) : undefined;
}

type Options<Field extends string, List extends string> = {
  fields: readonly Field[];
  /** Fields that hold a list of strings. */
  lists?: readonly List[];
  limit: number;
  /** Shown when the body is not one JSON object with only these fields. */
  expected: string;
};

/** Reads a request body that must be one JSON object of known fields. */
export async function readJsonBody<Field extends string, List extends string = never>(
  request: IncomingMessage,
  { fields, lists = [], limit, expected }: Options<Field, List>,
): Promise<Partial<Record<Field, string> & Record<List, string[]>>> {
  if (!isJson(request.headers['content-type'])) {
    const message = 'Content-Type must be application/json';
    throw new AppError('media_type', 'unsupported_media_type', message);
  }
  const input = parseStringObject(await readBody(request, limit), fields, lists);
  if (!input) throw new AppError('bad_request', 'invalid_json', expected);
  return input as Partial<Record<Field, string> & Record<List, string[]>>;
}
