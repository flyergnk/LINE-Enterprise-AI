// send-file-check 測試的假資料：假的資料夾路徑、假的 stat 結果與被擋下時的預期結果。不含任何真實使用者資料。

/** 被擋下的程式檔放在這個假資料夾。 */
export const FAKE_BLOCKED_DIR = 'C:\\Fake\\';
/** 被擋下的程式檔的假 stat：很小的一般檔案。 */
export const FAKE_SMALL_FILE_STAT = { isFile: true, size: 10 } as const;
/** 程式檔被擋下時的預期結果。 */
export const EXPECTED_BLOCKED_RESULT = { ok: false, code: 'official_line_send_file_blocked' } as const;
