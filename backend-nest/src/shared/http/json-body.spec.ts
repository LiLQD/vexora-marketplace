import { describe, expect, it } from 'vitest';
import { parseStringObject } from './json-body.js';

const parse = (text: string) => parseStringObject(Buffer.from(text), ['email', 'password']);

describe('parseStringObject', () => {
  it.each([
    ['{}', {}],
    [' \t\r\n{ } \n', {}],
    ['{"email":"a"}', { email: 'a' }],
    [' { "email" : "a" , "password" : "b" } ', { email: 'a', password: 'b' }],
    ['{"password":"  {\\"email\\":1},  "}', { password: '  {"email":1},  ' }],
    ['{"\\u0065mail":"\\ud83d\\udd11 🔑 \\n\\/"}', { email: '🔑 🔑 \n/' }],
    ['{"email":""}', { email: '' }],
  ])('accepts %s', (text, expected) => {
    expect(parse(text)).toEqual(expected);
  });

  it.each([
    '',
    ' ',
    '{',
    '}',
    'null',
    '[]',
    '"email"',
    '{"email"}',
    '{"email":}',
    '{"email":"a"',
    '{"email":"a",}',
    '{,"email":"a"}',
    '{"email":"a""password":"b"}',
    '{"email":"a":"password"}',
    '{"email":null}',
    '{"email":1}',
    '{"email":["a"]}',
    "{'email':'a'}",
    '{email:"a"}',
    '{"email":"a"}{}',
    '{"email":"a"} x',
    '{"email":"a\nb"}',
    '{"email":"\\x"}',
    '{"email":"\\u12"}',
    '{"email":"a","email":"b"}',
    '{"email":"a","\\u0065mail":"b"}',
    '{"role":"admin"}',
    '{"__proto__":"x"}',
    '\ufeff{}',
    '\u00a0{}',
  ])('rejects %j', (text) => {
    expect(parse(text)).toBeUndefined();
  });

  it('rejects invalid UTF-8', () => {
    const body = Buffer.concat([Buffer.from('{"email":"'), Buffer.from([0xff]), Buffer.from('"}')]);
    expect(parseStringObject(body, ['email'])).toBeUndefined();
  });
});
