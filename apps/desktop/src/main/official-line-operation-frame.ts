// Operation frame of the official LINE control (spec: 操作進行中，官方 LINE 視窗外圍顯示不取得焦點、可點穿的外框).
// While an item drives the official LINE client, a frame is drawn around each visible window of the client, so the user knows not to type in it.
// The frame windows never take focus (focusable false, showInactive), clicks go through them (setIgnoreMouseEvents) and they are not in the task bar.
// Port of LineBridge `send-glow.ts` (0.1.36 to 0.1.39: window order above the LINE window, red state for the key steps).
// Differences from LineBridge: the reader of the LINE window rectangles is injected from the facade (the module that owns the UIA client),
// the type of the rectangle comes from the official-line-uia interface, and the module is called "frame".
import { BrowserWindow, screen } from 'electron';
import type { LineWindowRect } from './services/official-line-uia/index.js';

export interface FrameRect { x: number; y: number; width: number; height: number }

/** The frame is drawn outside the LINE window: the window rectangle grows by this margin (DIP). */
export const FRAME_MARGIN = 10;

/** Pure function: the DIP rectangle of a LINE window -> the rectangle of the frame window (every side grows by `margin`). */
export function frameBounds(rect: FrameRect, margin: number): FrameRect {
  return { x: rect.x - margin, y: rect.y - margin, width: rect.width + 2 * margin, height: rect.height + 2 * margin };
}

const FRAME_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
.glow{position:absolute;inset:${FRAME_MARGIN - 4}px;border:3px solid rgba(255,153,51,.95);border-radius:0;
box-shadow:0 0 12px 4px rgba(255,153,51,.75),inset 0 0 10px 2px rgba(255,153,51,.45);animation:pulse 1.6s ease-in-out infinite}
@keyframes pulse{0%,100%{opacity:.55}50%{opacity:1}}
</style></head><body><div class="glow"></div></body></html>`;

export interface OperationFrameDeps {
  /** The visible top-level windows of the official LINE (physical pixels); null when they cannot be read (the frame stays as it is). */
  readWindows(signal: AbortSignal): Promise<LineWindowRect[] | null>;
  /** The time between two reads of the window positions (the LINE window moves, or a chat opens in its own window). */
  pollMs: number;
}

/** The key steps (fill text to Enter, paste, file dialog) turn the frame red. */
// insertCSS puts the style before the page style (LineBridge 0.1.38 showed orange all the time), so every declaration has !important.
const ALERT_CSS = `.glow{border-color:rgba(235,40,40,.98)!important;
box-shadow:0 0 14px 5px rgba(235,40,40,.8),inset 0 0 10px 2px rgba(235,40,40,.5)!important;animation-duration:.6s!important}`;

export interface OperationFrame {
  start(): void;
  /** true: red (key step); false: back to orange. */
  setAlert(alert: boolean): void;
  stop(): void;
}

export function createOperationFrame(deps: OperationFrameDeps): OperationFrame {
  let windows: BrowserWindow[] = [];
  let active: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let alert = false;
  const alertKeys = new Map<BrowserWindow, string>();

  const paint = (win: BrowserWindow): void => {
    if (win.isDestroyed()) return;
    const key = alertKeys.get(win);
    if (alert && key === undefined) {
      alertKeys.set(win, '');
      void win.webContents.insertCSS(ALERT_CSS).then((inserted) => {
        if (win.isDestroyed()) return;
        if (alert && alertKeys.get(win) === '') alertKeys.set(win, inserted);
        else void win.webContents.removeInsertedCSS(inserted).catch(() => undefined);
      }, () => { alertKeys.delete(win); });
    } else if (!alert && key !== undefined) {
      alertKeys.delete(win);
      if (key !== '') void win.webContents.removeInsertedCSS(key).catch(() => undefined);
    }
  };

  const createFrameWindow = (): BrowserWindow => {
    const win = new BrowserWindow({
      show: false, frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
      focusable: false, skipTaskbar: true, hasShadow: false, fullscreenable: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
    });
    win.setIgnoreMouseEvents(true);
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(FRAME_HTML)}`).then(() => paint(win), () => undefined);
    return win;
  };

  const apply = (rects: readonly LineWindowRect[]): void => {
    const bounds = rects.map((rect) => frameBounds(screen.screenToDipRect(null, rect), FRAME_MARGIN));
    while (windows.length > bounds.length) {
      const removed = windows.pop();
      if (removed) { alertKeys.delete(removed); removed.destroy(); }
    }
    while (windows.length < bounds.length) windows.push(createFrameWindow());
    bounds.forEach((b, i) => {
      const win = windows[i];
      const rect = rects[i];
      if (!win || win.isDestroyed() || !rect) return;
      win.setBounds({ x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) });
      if (!win.isVisible()) win.showInactive();
      // Not always on top: the frame sits directly above its LINE window, so a window that covers LINE also covers the frame (LineBridge 0.1.39).
      try { win.moveAbove(`window:${rect.hwnd}:0`); } catch { /* the LINE window just closed: the next read puts the frame in order */ }
    });
  };

  const poll = async (controller: AbortController): Promise<void> => {
    const rects = await deps.readWindows(controller.signal).catch(() => null);
    if (active !== controller) return;
    if (rects) apply(rects);
    timer = setTimeout(() => { void poll(controller); }, deps.pollMs);
  };

  const clear = (): void => {
    active?.abort();
    active = null;
    if (timer) clearTimeout(timer);
    timer = null;
    for (const win of windows) if (!win.isDestroyed()) win.destroy();
    windows = [];
    alertKeys.clear();
    alert = false;
  };

  return {
    start() {
      clear();
      const controller = new AbortController();
      active = controller;
      void poll(controller);
    },
    setAlert(next) {
      alert = next;
      for (const win of windows) paint(win);
    },
    stop: clear,
  };
}
