import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';
import type { Reply } from './client.ts';

const document = parse(readFileSync(resolve(import.meta.dirname, '../../docs/openapi.yaml'), 'utf8'));
const ajv = new Ajv2020({ strict: false, validateSchema: false, allErrors: true });
addFormats.default(ajv);
ajv.addSchema(document, 'openapi');

const escape = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');

/** Asserts that a reply's status, headers, and body are documented in docs/openapi.yaml. */
export function assertDocumented(method: string, path: string, reply: Reply): void {
  const label = `${method} ${path} -> ${reply.status}`;
  let pointer = `/paths/${escape(path)}/${method.toLowerCase()}/responses/${reply.status}`;
  let response = document.paths[path]?.[method.toLowerCase()]?.responses?.[reply.status];
  assert.ok(response, `${label} is not documented`);
  if (response.$ref) {
    pointer = response.$ref.slice(1);
    response = document.components.responses[pointer.split('/').at(-1)!];
  }
  for (const header of Object.keys(response.headers ?? {})) {
    assert.ok(reply.headers[header.toLowerCase()], `${label} is missing ${header}`);
  }
  if (!response.content) return assert.equal(reply.text, '', `${label} has a body`);
  assert.equal(reply.headers['content-type'], 'application/json', `${label} content type`);
  const validate = ajv.compile({ $ref: `openapi#${pointer}/content/application~1json/schema` });
  assert.ok(validate(reply.json), `${label}: ${ajv.errorsText(validate.errors)}\n${reply.text}`);
}
