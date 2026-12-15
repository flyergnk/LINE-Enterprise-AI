// T6.3 送檔案前的檢查（F3〈已決定〉）：給定 realpath 後的路徑與 stat 結果（tests/fixtures/send-file.ts 的假資料），斷言判斷結果。不讀檔案系統。
import { describe, expect, it } from 'vitest';
import { BLOCKED_FILE_NAMES, LOCAL_PATH_CASES, SEND_FILE_CHECK_CASES } from '../test-fixtures/send-file.js';
import { EXPECTED_BLOCKED_RESULT, FAKE_BLOCKED_DIR, FAKE_SMALL_FILE_STAT } from '../test-fixtures/send-file-check-data.js';
import { decideSendFile, isLocalAbsolutePath } from './send-file-check.js';

describe('send file check', () => {
  it('sorts images (.jpg .jpeg .png .gif, any case, up to 20 MB) from other files (up to 100 MB), and refuses invalid or oversize files', () => {
    expect(SEND_FILE_CHECK_CASES.map((c) => decideSendFile(c.path, c.stat))).toEqual(SEND_FILE_CHECK_CASES.map((c) => c.expected));
  });

  it('refuses program files by extension, whatever the size', () => {
    expect(BLOCKED_FILE_NAMES.map((name) => decideSendFile(`${FAKE_BLOCKED_DIR}${name}`, FAKE_SMALL_FILE_STAT)))
      .toEqual(BLOCKED_FILE_NAMES.map(() => EXPECTED_BLOCKED_RESULT));
  });

  it('accepts only drive-letter paths that are already normalized', () => {
    expect(LOCAL_PATH_CASES.map((c) => isLocalAbsolutePath(c.path))).toEqual(LOCAL_PATH_CASES.map((c) => c.local));
  });
});
