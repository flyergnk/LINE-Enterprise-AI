// Port of the decideCallAction cases of the LineBridge test call-tools.test.ts. callVisible has no case in the original test.
import { describe, expect, it } from 'vitest';
import { decideCallAction } from './call-policy.js';
import { DECIDE_CALL_CASES } from './test-fixtures/call-policy-data.js';

describe('decideCallAction', () => {
  it.each(DECIDE_CALL_CASES)('$name', ({ input, expected }) => {
    expect(decideCallAction(input)).toEqual(expected);
  });
});
