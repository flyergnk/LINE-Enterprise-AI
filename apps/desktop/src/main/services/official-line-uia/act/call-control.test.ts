// T11.6 通話元件的純函式：斷言輸入 → 輸出。
import { describe, expect, it } from 'vitest';
import { callActionCode, parseCallState } from '../index.js';
import { CALL_ACTION_CODE_CASES, CALL_STATE_PARSE_CASES } from '../test-fixtures/call-control-data.js';

describe('parseCallState', () => {
  it.each(CALL_STATE_PARSE_CASES)('$name', ({ response, expected }) => {
    expect(parseCallState(response)).toEqual(expected);
  });
});

describe('callActionCode', () => {
  it.each(CALL_ACTION_CODE_CASES)('$code', ({ code, expected }) => {
    expect(callActionCode(code)).toEqual(expected);
  });
});
