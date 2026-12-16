import { describe, expect, it } from 'vitest';
import { tipMethod } from './tip-reader';

describe('tipMethod (ADR 0093)', () => {
  it.each([
    ['cash only', '20.00', '2.40', 'cash'],
    ['card only', '0', '2.40', 'card'],
    ['mixed, the cash covers the tip', '10.00', '2.40', 'cash'],
    ['mixed, the cash is exactly the tip', '2.40', '2.40', 'cash'],
    ['mixed, too little cash', '2.39', '2.40', 'card'],
  ])('%s', (_, cash, tip, method) => {
    expect(tipMethod(cash, tip)).toBe(method);
  });
});
