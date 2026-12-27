import { describe, expect, it } from 'vitest';
import { passwordProblem } from './password.js';

describe('passwordProblem', () => {
  it.each([
    ['15 characters', 'x'.repeat(15)],
    ['15 emoji', '🔑'.repeat(15)],
    ['128 emoji', '🔑'.repeat(128)],
    ['spaces only', ' '.repeat(15)],
  ])('accepts %s', (_name, password) => expect(passwordProblem(password)).toBeUndefined());

  it.each([
    ['nothing', '', /15 and 128/],
    ['14 characters', 'x'.repeat(14), /15 and 128/],
    ['14 emoji', '🔑'.repeat(14), /15 and 128/],
    ['129 emoji', '🔑'.repeat(129), /15 and 128/],
    ['a common password', 'passwordpassword', /less common/],
    ['a common password in another case', 'PasswordPassword', /less common/],
  ])('refuses %s', (_name, password, problem) => {
    expect(passwordProblem(password)).toMatch(problem);
  });
});
