// F4〈系統元件〉送檔案前的檢查（F3〈已決定〉2026-12-08 T6.3）。在佇列送出那一項之前呼叫；不通過的那一項回 failed，不碰 LINE。
// 判斷照搬 D:\LINEJS\apps\desktop\src\main\services\agent-line-send-service.ts 的 `prepare`（realpath → stat：不是一般檔案或
// 0 位元組拒絕；`IMAGE_EXTENSIONS` 是圖片，上限 `SEND_IMAGE_MAX_BYTES`，其他上限 `SEND_FILE_MAX_BYTES`，常數在
// D:\LINEJS\packages\contracts\src\mcp.ts）。LineBridge 的調整：
// - 不限資料夾（使用者決定：任何本機絕對路徑；LINEJS 只收工作資料夾內的路徑）。
// - 〔補強〕先擋執行檔副檔名（BLOCKED_EXTENSIONS）：LINE 對這些檔案會跳出「傳送」的確認視窗，按了會壓縮送出（T6.2）。
// - 判斷抽成純函式 `decideSendFile`；讀檔案系統的部分只做 realpath 與 stat。路徑不寫 log。
import { realpathSync, statSync } from 'node:fs';
import { extname, win32 } from 'node:path';

/**
 * 送檔案檢查的錯誤代碼（ARCHITECTURE〈錯誤代碼〉）。
 * - `official_line_send_file_invalid`：路徑不是本機絕對路徑、不存在、讀不到、不是一般檔案，或 0 位元組（LINEJS send_file_invalid）。
 * - `official_line_send_file_too_large`：圖片超過 20 MB、其他檔案超過 100 MB（LINEJS send_too_large）。
 * - `official_line_send_file_blocked`：〔補強〕執行檔副檔名。
 */
export const SEND_FILE_CHECK_ERROR_CODES = ['official_line_send_file_invalid', 'official_line_send_file_too_large', 'official_line_send_file_blocked',
  /** The real path is inside a protected root folder (the App data folders and the install folder). The rule is the same for every caller. */
  'official_line_send_file_protected'] as const;
export type SendFileCheckErrorCode = typeof SEND_FILE_CHECK_ERROR_CODES[number];

/** LINEJS agent-line-send-service.ts `IMAGE_EXTENSIONS`。 */
export const SEND_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['.jpg', '.jpeg', '.png', '.gif']);
/** LINEJS packages/contracts/src/mcp.ts `SEND_IMAGE_MAX_BYTES`、`SEND_FILE_MAX_BYTES`。 */
export const SEND_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const SEND_FILE_MAX_BYTES = 100 * 1024 * 1024;
/** 〔補強〕F3〈已決定〉列出的執行檔副檔名。 */
export const SEND_BLOCKED_EXTENSIONS: ReadonlySet<string> = new Set(['.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.ps1', '.vbs', '.js',
  '.jse', '.wsf', '.wsh', '.cpl', '.hta', '.pif', '.lnk', '.reg', '.jar']);

/** The limits and the extension lists of the check. The assembly point passes the configured value; the constants above are the defaults. */
export interface SendFileCheckConfig {
  imageExtensions: ReadonlySet<string>;
  imageMaxBytes: number;
  fileMaxBytes: number;
  blockedExtensions: ReadonlySet<string>;
  /** Root folders whose files are never sent (the assembly passes the App data and install folders). Compared case-insensitively after realpath. */
  protectedRoots: readonly string[];
}

export const DEFAULT_SEND_FILE_CHECK_CONFIG: SendFileCheckConfig = {
  imageExtensions: SEND_IMAGE_EXTENSIONS, imageMaxBytes: SEND_IMAGE_MAX_BYTES, fileMaxBytes: SEND_FILE_MAX_BYTES,
  blockedExtensions: SEND_BLOCKED_EXTENSIONS, protectedRoots: [],
};

/** Pure function: true when `real` is the root or inside it (Windows rule: case-insensitive, whole path segments). */
export function isInsideProtectedRoot(real: string, roots: readonly string[]): boolean {
  const lower = win32.normalize(real).toLowerCase();
  return roots.some((root) => {
    const base = win32.normalize(root).toLowerCase().replace(/\\+$/, '');
    return base !== '' && (lower === base || lower.startsWith(`${base}\\`));
  });
}

export type SendFileCheckResult =
  | { ok: true; media: 'image' | 'file'; /** realpath 之後的完整路徑（交給 LineUia）。 */ path: string; sizeBytes: number }
  | { ok: false; code: SendFileCheckErrorCode };

/** 本機絕對路徑：磁碟機代號開頭、已經正規化（和 LineUia 的 Path.GetFullPath(path) == path 一致）。網路路徑（\\server）不收。 */
export function isLocalAbsolutePath(path: string): boolean {
  return /^[A-Za-z]:\\/.test(path) && win32.normalize(path) === path && !/[\\]$/.test(path);
}

/** 純函式：realpath 後的路徑與 stat 結果 → 檢查結果。`stat` 為 null＝讀不到。 */
export function decideSendFile(realPath: string, stat: { isFile: boolean; size: number } | null,
  config: SendFileCheckConfig = DEFAULT_SEND_FILE_CHECK_CONFIG): SendFileCheckResult {
  if (!stat || !stat.isFile || stat.size < 1 || !isLocalAbsolutePath(realPath)) return { ok: false, code: 'official_line_send_file_invalid' };
  if (isInsideProtectedRoot(realPath, config.protectedRoots)) return { ok: false, code: 'official_line_send_file_protected' };
  const extension = extname(realPath).toLowerCase();
  if (config.blockedExtensions.has(extension)) return { ok: false, code: 'official_line_send_file_blocked' };
  const media = config.imageExtensions.has(extension) ? 'image' : 'file';
  if (stat.size > (media === 'image' ? config.imageMaxBytes : config.fileMaxBytes)) return { ok: false, code: 'official_line_send_file_too_large' };
  return { ok: true, media, path: realPath, sizeBytes: stat.size };
}

/** 讀檔案系統（realpath、stat）後交給 decideSendFile。不丟例外。 */
export function checkSendFile(path: string, config: SendFileCheckConfig = DEFAULT_SEND_FILE_CHECK_CONFIG): SendFileCheckResult {
  if (!isLocalAbsolutePath(path)) return { ok: false, code: 'official_line_send_file_invalid' };
  let real: string;
  let stat: { isFile: boolean; size: number };
  try {
    real = realpathSync.native(path);
    const info = statSync(real);
    stat = { isFile: info.isFile(), size: info.size };
  } catch {
    return { ok: false, code: 'official_line_send_file_invalid' };
  }
  // A root can be a link: the real path of each root is protected too.
  const realRoots = config.protectedRoots.flatMap((root) => {
    try { return [root, realpathSync.native(root)]; } catch { return [root]; }
  });
  return decideSendFile(real, stat, { ...config, protectedRoots: realRoots });
}
