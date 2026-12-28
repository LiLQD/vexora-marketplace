import { describe, expect, it } from 'vitest';
import { displayNameProblem } from './display-name.js';

describe('displayNameProblem', () => {
  it.each([
    ['nothing', ''],
    ['50 emoji', '🔑'.repeat(50)],
    ['accents and spaces', 'Nguyễn Văn Đức'],
    ['a joined emoji', '👩‍💻'],
    ['punctuation', `O'Neil-Smith, <Jr.> "&"`],
  ])('accepts %s', (_name, value) => expect(displayNameProblem(value)).toBeUndefined());

  it.each([
    ['51 emoji', '🔑'.repeat(51), /at most 50/],
    ['a NUL', 'a\0b', /control/],
    ['a line feed', 'a\nb', /control/],
    ['a line separator', 'a\u2028b', /control/],
    ['half a surrogate pair', 'a\ud83d', /control/],
    ['a direction override', 'a\u202eb', /control/],
  ])('refuses %s', (_name, value, problem) => {
    expect(displayNameProblem(value)).toMatch(problem);
  });
});
