// T6.3 送圖片與檔案的假資料（M6 里程碑審查 P3：測試資料集中在 fixtures）。路徑都在不存在的 C:\Fake 底下，訊息 Name 都是假的。

export const MB = 1024 * 1024;

/** 檔案檢查（send-file-check）：realpath 後的路徑、stat 結果（null = 讀不到）、預期結果。 */
export const SEND_FILE_CHECK_CASES: { path: string; stat: { isFile: boolean; size: number } | null; expected: Record<string, unknown> }[] = [
  { path: 'C:\\Fake\\a.PNG', stat: { isFile: true, size: 20 * MB }, expected: { ok: true, media: 'image', path: 'C:\\Fake\\a.PNG', sizeBytes: 20 * MB } },
  { path: 'C:\\Fake\\a.jpeg', stat: { isFile: true, size: 1 }, expected: { ok: true, media: 'image', path: 'C:\\Fake\\a.jpeg', sizeBytes: 1 } },
  { path: 'C:\\Fake\\a.Gif', stat: { isFile: true, size: 1 }, expected: { ok: true, media: 'image', path: 'C:\\Fake\\a.Gif', sizeBytes: 1 } },
  { path: 'C:\\Fake\\a.webp', stat: { isFile: true, size: 30 * MB }, expected: { ok: true, media: 'file', path: 'C:\\Fake\\a.webp', sizeBytes: 30 * MB } },
  { path: 'C:\\Fake\\report.pdf', stat: { isFile: true, size: 100 * MB },
    expected: { ok: true, media: 'file', path: 'C:\\Fake\\report.pdf', sizeBytes: 100 * MB } },
  { path: 'C:\\Fake\\no extension', stat: { isFile: true, size: 5 }, expected: { ok: true, media: 'file', path: 'C:\\Fake\\no extension', sizeBytes: 5 } },
  { path: 'C:\\Fake\\a.jpg', stat: { isFile: true, size: 20 * MB + 1 }, expected: { ok: false, code: 'official_line_send_file_too_large' } },
  { path: 'C:\\Fake\\a.zip', stat: { isFile: true, size: 100 * MB + 1 }, expected: { ok: false, code: 'official_line_send_file_too_large' } },
  { path: 'C:\\Fake\\folder', stat: { isFile: false, size: 0 }, expected: { ok: false, code: 'official_line_send_file_invalid' } },
  { path: 'C:\\Fake\\empty.txt', stat: { isFile: true, size: 0 }, expected: { ok: false, code: 'official_line_send_file_invalid' } },
  { path: 'C:\\Fake\\gone.txt', stat: null, expected: { ok: false, code: 'official_line_send_file_invalid' } },
  { path: '\\\\server\\share\\a.txt', stat: { isFile: true, size: 1 }, expected: { ok: false, code: 'official_line_send_file_invalid' } },
];

/** 執行檔副檔名（大小寫混用），一律 official_line_send_file_blocked。 */
export const BLOCKED_FILE_NAMES = ['a.exe', 'a.BAT', 'a.cmd', 'a.com', 'a.msi', 'a.scr', 'a.ps1', 'a.vbs', 'a.js', 'a.jse', 'a.wsf', 'a.wsh',
  'a.cpl', 'a.hta', 'a.pif', 'a.lnk', 'a.reg', 'a.jar'];

/** isLocalAbsolutePath 的輸入：本機磁碟代號開頭、已正規化的路徑才是 true。 */
export const LOCAL_PATH_CASES: { path: string; local: boolean }[] = [
  { path: 'C:\\Fake\\a.txt', local: true },
  { path: 'd:\\x y\\中文.pdf', local: true },
  { path: 'a.txt', local: false },
  { path: 'C:a.txt', local: false },
  { path: 'C:/Fake/a.txt', local: false },
  { path: 'C:\\Fake\\..\\a.txt', local: false },
  { path: 'C:\\Fake\\.\\a.txt', local: false },
  { path: '\\\\server\\share\\a.txt', local: false },
  { path: 'C:\\Fake\\', local: false },
];
