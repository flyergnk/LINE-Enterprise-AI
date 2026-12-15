// 送出中的光暈（0.1.36）：LineUia line_windows 回傳 LINE 看得到的頂層視窗矩形（實體像素、螢幕座標）。只讀，不碰 LINE。
import type { UiaClient, UiaResponse } from '../uia-client.js';

export interface LineWindowRect {
  /** 視窗 hwnd（光暈排在它正上方，用 BrowserWindow.moveAbove）。 */
  hwnd: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

const MAX_WINDOWS = 8;

/** 純函式：line_windows 的回應 → 矩形清單；失敗或格式不對回 null。 */
export function parseLineWindows(response: UiaResponse): LineWindowRect[] | null {
  if (!response.ok || !Array.isArray(response.windows) || response.windows.length > MAX_WINDOWS) return null;
  const rects: LineWindowRect[] = [];
  for (const value of response.windows as unknown[]) {
    if (!value || typeof value !== 'object') return null;
    const { hwnd, x, y, width, height } = value as Record<string, unknown>;
    if (![hwnd, x, y, width, height].every((n) => typeof n === 'number' && Number.isInteger(n))) return null;
    if ((hwnd as number) <= 0 || (width as number) <= 0 || (height as number) <= 0) return null;
    rects.push({ hwnd: hwnd as number, x: x as number, y: y as number, width: width as number, height: height as number });
  }
  return rects;
}

export interface LineWindowReader {
  read(signal: AbortSignal): Promise<LineWindowRect[] | null>;
}

export function createLineWindowReader(client: UiaClient): LineWindowReader {
  return { read: async (signal) => parseLineWindows(await client.request('line_windows', {}, signal)) };
}
