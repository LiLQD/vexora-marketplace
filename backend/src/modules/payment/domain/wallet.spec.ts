import { expect, it } from 'vitest';
import { vnd } from '../../../shared/money/vnd.js';
import { accountProblems, cleanAccount, commissionOf } from './wallet.js';

it.each([
  [1, 0],
  [19, 0],
  [20, 1],
  [39, 1],
  [150_000, 7_500],
  [150_019, 7_500],
  // The largest total of an order: 50 products, 99 of each, at the highest price.
  [4_950_000_000_000, 247_500_000_000],
])('keeps 5%% of %i, rounded down', (total, commission) => {
  expect(commissionOf(vnd(total))).toBe(commission);
});

const account = { bankName: 'ACB', accountNumber: '0123456789', accountName: 'NGUYEN VAN AN' };

it('tidies what people type', () => {
  const typed = {
    bankName: ' ACB ',
    accountNumber: '0123 456-789',
    accountName: 'NGUYEN VAN AN\n',
  };
  expect(cleanAccount(typed)).toEqual(account);
});

it.each([
  [{}, undefined],
  [{ accountNumber: '123456' }, undefined],
  [{ accountNumber: '1'.repeat(19) }, undefined],
  [{ accountNumber: '12345' }, 'account_number'],
  [{ accountNumber: '1'.repeat(20) }, 'account_number'],
  [{ accountNumber: '12345a' }, 'account_number'],
  [{ accountNumber: '１２３４５６' }, 'account_number'],
  [{ bankName: '' }, 'bank_name'],
  [{ bankName: 'x'.repeat(101) }, 'bank_name'],
  [{ accountName: '' }, 'account_name'],
  [{ accountName: 'a\u202eb' }, 'account_name'],
])('checks the account %j', (changes, field) => {
  const problems = Object.entries(accountProblems({ ...account, ...changes }));
  const wrong = problems.filter(([, problem]) => problem !== undefined).map(([name]) => name);
  expect(wrong).toEqual(field ? [field] : []);
});
