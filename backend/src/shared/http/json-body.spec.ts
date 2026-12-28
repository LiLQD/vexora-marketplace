import { describe, expect, it } from 'vitest';
import { parseFlatObject } from './json-body.js';

const parse = (text: string) => parseFlatObject(Buffer.from(text), ['email', 'password']);

describe('parseFlatObject', () => {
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

  const parseList = (text: string) => parseFlatObject(Buffer.from(text), ['email'], ['roles']);

  it.each([
    ['{"roles":[]}', { roles: [] }],
    ['{ "roles" : [ ] , "email" : "a" }', { roles: [], email: 'a' }],
    ['{"roles":["a"]}', { roles: ['a'] }],
    [' {"email":"a","roles": [ "a" , "],\\"" ] } ', { email: 'a', roles: ['a', '],"'] }],
  ])('accepts the list in %s', (text, expected) => {
    expect(parseList(text)).toEqual(expected);
  });

  it.each([
    '{"roles":"a"}',
    '{"roles":["a",]}',
    '{"roles":[,"a"]}',
    '{"roles":["a" "b"]}',
    '{"roles":["a"}',
    '{"roles":["a"]',
    '{"roles":["a"]]}',
    '{"roles":[1]}',
    '{"roles":[null]}',
    '{"roles":[["a"]]}',
    '{"roles":{"a":"b"}}',
    '{"roles":[],"roles":["admin"]}',
    '{"email":["a"]}',
    '["roles"]',
  ])('rejects the list in %s', (text) => {
    expect(parseList(text)).toBeUndefined();
  });

  const parsePrice = (text: string) => parseFlatObject(Buffer.from(text), ['email'], [], ['price']);

  it.each([
    ['{"price":0}', { price: 0 }],
    ['{ "price" : 1500 , "email" : "a" }', { price: 1500, email: 'a' }],
    ['{"price":-5}', { price: -5 }],
    ['{"price":9007199254740991}', { price: Number.MAX_SAFE_INTEGER }],
  ])('accepts the whole number in %s', (text, expected) => {
    expect(parsePrice(text)).toEqual(expected);
  });

  it.each([
    '{"price":}',
    '{"price":"1500"}',
    '{"price":1500.5}',
    '{"price":1500.0}',
    '{"price":1e3}',
    '{"price":01500}',
    '{"price":+1500}',
    '{"price":- 1500}',
    '{"price":0x10}',
    '{"price":1 500}',
    '{"price":1500"email":"a"}',
    '{"price":NaN}',
    '{"price":null}',
    '{"price":[1500]}',
    '{"price":9007199254740992}',
    '{"price":1500,"price":1}',
    '{"email":1500}',
    '1500',
  ])('rejects the number in %s', (text) => {
    expect(parsePrice(text)).toBeUndefined();
  });

  it('rejects invalid UTF-8', () => {
    const body = Buffer.concat([Buffer.from('{"email":"'), Buffer.from([0xff]), Buffer.from('"}')]);
    expect(parseFlatObject(body, ['email'])).toBeUndefined();
  });
});
