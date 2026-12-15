// 送出中的光暈：line_windows 回應的解析（輸入→輸出）。
import { describe, expect, it } from 'vitest';
import { parseLineWindows } from '../index.js';
import { LINE_WINDOWS_CASES } from '../test-fixtures/line-windows-data.js';

describe('parseLineWindows', () => {
  for (const c of LINE_WINDOWS_CASES) {
    it(c.name, () => { expect(parseLineWindows(c.response)).toEqual(c.expected); });
  }
});
