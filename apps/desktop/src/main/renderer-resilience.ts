import type { SafeDiagnostic } from '@line-agent/contracts';

/**
 * 階段⑨：renderer 白屏／無回應的偵測與自動恢復（純決策函式＋薄接線，比照 hermes-resume-retry.ts 的先例風格）。
 *
 * 背景（本機實測）：桌面 app 偶爾出現「視窗在但沒反應（白畫面／卡死）」，時機不定。
 * Windows 事件紀錄 18 小時內無 Application Error、內嵌 PostgreSQL 正常關閉與啟動、無資源洩漏；
 * 判定為 Electron renderer 層問題（render-process-gone／GPU 白屏族）。現行程式對 renderer 消失或無回應
 * 沒有任何偵測與恢復，本模組補上：
 * - webContents 的 `render-process-gone`（crashed／killed／oom／abnormal-exit）→ 診斷＋自動 reload()。
 * - BrowserWindow 的 `unresponsive` → 診斷＋延後 reload；`responsive` 在延後期限內抵達 → 取消並記一筆恢復。
 *
 * 決策層是純函式：decideRendererResilience 吃事件序列與狀態，回傳動作與固定診斷碼，不碰 Electron API；
 * 接線層 installRendererResilience 只綁事件、計時器並轉發給純函式。
 * 所有診斷內容一律固定碼（detail 僅 `code:<固定碼>`），絕不帶入頁面內容、URL 或任何敏感文字。
 * 診斷沿用既有 renderer 回報的先例（ipc.ts 的 reportRendererFailure）：operation 'renderer'、stage 'execute'；
 * stage 不新增 'runtime'，因為 audit_logs 的 SQL trigger 詞彙由 migration 鎖住，而紅線禁止新增 migration。
 */

/** 觸發自動恢復的 renderer 結束原因（Electron 44 的 RenderProcessGoneDetails.reason 列舉子集）。 */
export const RENDERER_GONE_RECOVERABLE_REASONS: readonly string[] = ['crashed', 'killed', 'oom', 'abnormal-exit'];

/** 時間窗長度、reload 上限與 unresponsive 寬限期的數字。 */
export const RENDERER_RESILIENCE_TIMING = {
  /** reload 風暴計數的滑動時間窗（毫秒）。 */
  windowMs: 60_000,
  /** 時間窗內允許的自動 reload 上限；超過後只記上限碼，不再 reload，直到舊計數滑出時間窗。 */
  maxReloads: 3,
  /** `unresponsive` 之後延後 reload 的寬限期（毫秒）；期限內收到 `responsive` 就取消。 */
  unresponsiveGraceMs: 5_000,
} as const;

/** 固定診斷碼。基础碼＋動作 suffix；全部符合 contracts 的 DIAGNOSTIC_DETAIL_PATTERN。 */
export const RENDERER_RESILIENCE_CODES = {
  /** renderer 程序消失（可恢復原因），已派發 reload。 */
  gone: 'RENDERER_GONE',
  /** renderer 程序消失，但時間窗內 reload 已達上限（或重載中），不再 reload。 */
  goneCapped: 'RENDERER_GONE:RELOAD_CAPPED',
  /** renderer 程序消失，但 app 正在關閉，不 reload。 */
  goneQuitting: 'RENDERER_GONE:RELOAD_QUITTING',
  /** 視窗無回應，已排定延後 reload。 */
  unresponsive: 'WINDOW_UNRESPONSIVE',
  /** 寬限期到、仍無回應，已派發 reload。 */
  unresponsiveReload: 'WINDOW_UNRESPONSIVE:RELOAD',
  /** 寬限期到，但時間窗內 reload 已達上限，不再 reload。 */
  unresponsiveCapped: 'WINDOW_UNRESPONSIVE:RELOAD_CAPPED',
  /** 寬限期到，但 app 正在關閉，不 reload。 */
  unresponsiveQuitting: 'WINDOW_UNRESPONSIVE:RELOAD_QUITTING',
  /** 視窗恢復回應：取消排定的延後 reload，記一筆恢復。 */
  responsive: 'WINDOW_RESPONSIVE',
} as const;

/** 進入決策層的事件。reason 只允許 Electron 的固定列舉文字，不含任何用戶內容。 */
export type RendererResilienceEvent =
  | { readonly type: 'render_process_gone'; readonly reason: string }
  | { readonly type: 'unresponsive' }
  | { readonly type: 'responsive' }
  /** 延後 reload 的計時器到期（接線層計時；決策層只負責最後一次上限與關閉檢查）。 */
  | { readonly type: 'unresponsive_reload_due' };

export type RendererResilienceAction = 'reload' | 'schedule_reload' | 'cancel_reload' | 'none';

/** 決策狀態：時間窗內的 reload 時間戳＋是否有一筆排定中的延後 reload。 */
export interface RendererResilienceState {
  readonly reloadTimes: readonly number[];
  readonly unresponsiveReloadPending: boolean;
}

/** 每次決策的外部環境：注入時鐘與 app 關閉旗標，供單測控制。 */
export interface RendererResilienceContext {
  readonly now: number;
  readonly quitting: boolean;
}

export interface RendererResilienceDecision {
  readonly action: RendererResilienceAction;
  /** 要記錄的固定診斷碼；undefined 代表不記錄（例如重複事件或忽略的原因）。 */
  readonly code: string | undefined;
  readonly state: RendererResilienceState;
}

export function initialRendererResilienceState(): RendererResilienceState {
  return { reloadTimes: [], unresponsiveReloadPending: false };
}

function reloadsInWindow(state: RendererResilienceState, context: RendererResilienceContext): readonly number[] {
  return state.reloadTimes.filter((reloadTime) => context.now - reloadTime < RENDERER_RESILIENCE_TIMING.windowMs);
}

function isRecoverableGone(event: Extract<RendererResilienceEvent, { type: 'render_process_gone' }>): boolean {
  return RENDERER_GONE_RECOVERABLE_REASONS.includes(event.reason);
}

/**
 * 純決策：事件序列 →（是否 reload、要記什麼固定碼、新狀態）。
 *
 * 語意：
 * - `render_process_gone`：僅 crashed／killed／oom／abnormal-exit 會進入恢復路徑（clean-exit、launch-failed、
 *   integrity-failure、memory-eviction 一律忽略，不記不 reload）。關閉中 → 記 RELOAD_QUITTING 不 reload；
 *   時間窗內已達 maxReloads → 記 RELOAD_CAPPED 不 reload；否則 reload 並把現在時間塞進計數窗。
 *   gone 會同時清掉排定中的延後 reload（程序都死了，延後重載沒有意義）。
 * - `unresponsive`：已有排定中的延後 reload → 不重複記、不重複排（Electron 無回應期間可能重複發事件）。
 *   關閉中 → 記 RELOAD_QUITTING、不排。否則記 WINDOW_UNRESPONSIVE 並排定寬限期後的 reload。
 * - `unresponsive_reload_due`：計時器到期。沒有排定中（已被 responsive 或 gone 取消）→ defensive no-op。
 *   關閉中 → 記 RELOAD_QUITTING；達上限 → 記 RELOAD_CAPPED；否則 reload 並記 WINDOW_UNRESPONSIVE:RELOAD。
 * - `responsive`：有排定中的延後 reload → 取消並記 WINDOW_RESPONSIVE（恢復記錄）；沒有 → 不記（避免雜訊）。
 * - 上限計數不因 responsive 重置：閃爍型 renderer（恢復後立刻又崩）仍受同一時間窗約束。
 */
export function decideRendererResilience(event: RendererResilienceEvent, state: RendererResilienceState,
  context: RendererResilienceContext): RendererResilienceDecision {
  const unchanged = (action: RendererResilienceAction, code: string | undefined): RendererResilienceDecision =>
    ({ action, code, state });
  switch (event.type) {
    case 'render_process_gone': {
      if (!isRecoverableGone(event)) return unchanged('none', undefined);
      if (context.quitting) return unchanged('none', RENDERER_RESILIENCE_CODES.goneQuitting);
      const recent = reloadsInWindow(state, context);
      if (recent.length >= RENDERER_RESILIENCE_TIMING.maxReloads) return unchanged('none', RENDERER_RESILIENCE_CODES.goneCapped);
      return { action: 'reload', code: RENDERER_RESILIENCE_CODES.gone,
        state: { reloadTimes: [...recent, context.now], unresponsiveReloadPending: false } };
    }
    case 'unresponsive': {
      if (state.unresponsiveReloadPending) return unchanged('none', undefined);
      if (context.quitting) return unchanged('none', RENDERER_RESILIENCE_CODES.unresponsiveQuitting);
      return { action: 'schedule_reload', code: RENDERER_RESILIENCE_CODES.unresponsive,
        state: { ...state, unresponsiveReloadPending: true } };
    }
    case 'unresponsive_reload_due': {
      if (!state.unresponsiveReloadPending) return unchanged('none', undefined);
      const cleared = { ...state, unresponsiveReloadPending: false };
      if (context.quitting) return { action: 'none', code: RENDERER_RESILIENCE_CODES.unresponsiveQuitting, state: cleared };
      const recent = reloadsInWindow(state, context);
      if (recent.length >= RENDERER_RESILIENCE_TIMING.maxReloads) {
        return { action: 'none', code: RENDERER_RESILIENCE_CODES.unresponsiveCapped, state: cleared };
      }
      return { action: 'reload', code: RENDERER_RESILIENCE_CODES.unresponsiveReload,
        state: { reloadTimes: [...recent, context.now], unresponsiveReloadPending: false } };
    }
    case 'responsive': {
      if (!state.unresponsiveReloadPending) return unchanged('none', undefined);
      return { action: 'cancel_reload', code: RENDERER_RESILIENCE_CODES.responsive,
        state: { ...state, unresponsiveReloadPending: false } };
    }
  }
}

/** 固定碼 → SafeDiagnostic。category／recovery／outcome 全部由固定碼推導，不含任何外部文字。 */
export function rendererResilienceDiagnostic(code: string): SafeDiagnostic {
  const detail = `code:${code}`;
  if (code === RENDERER_RESILIENCE_CODES.responsive) {
    return { operation: 'renderer', stage: 'execute', category: 'unknown', recovery: 'none', outcome: 'recovered', detail };
  }
  const category = code.startsWith('RENDERER_GONE') ? 'process_exit' : 'timeout';
  if (code.endsWith(':RELOAD_QUITTING')) {
    return { operation: 'renderer', stage: 'execute', category, recovery: 'none', outcome: 'failed', detail };
  }
  if (code.endsWith(':RELOAD_CAPPED')) {
    return { operation: 'renderer', stage: 'execute', category, recovery: 'reopen_app', outcome: 'failed', detail };
  }
  return { operation: 'renderer', stage: 'execute', category, recovery: 'retry', outcome: 'failed', detail };
}

/** 接線層需要的 webContents 最小表面（結構性型別，不依賴 Electron 型別，便於單測）。listener 簽名比照 Electron 44 d.ts：`(event, details)` 兩參。 */
export interface RendererResilienceContents {
  on(event: 'render-process-gone', listener: (event: unknown, details: { reason?: string }) => void): void;
  removeListener(event: 'render-process-gone', listener: (event: unknown, details: { reason?: string }) => void): void;
  isDestroyed(): boolean;
  reload(): void;
}

/** 接線層需要的 BrowserWindow 最小表面（結構性型別）。 */
export interface RendererResilienceWindow {
  on(event: 'unresponsive' | 'responsive' | 'closed', listener: () => void): void;
  removeListener(event: 'unresponsive' | 'responsive' | 'closed', listener: () => void): void;
  isDestroyed(): boolean;
}

export interface RendererResilienceOptions {
  readonly window: RendererResilienceWindow;
  readonly contents: RendererResilienceContents;
  readonly onDiagnostic: (diagnostic: SafeDiagnostic) => void;
  /** app 關閉中（quitting／closing 旗標）；回傳 true 時一律不 reload。 */
  readonly isQuitting: () => boolean;
  readonly now?: () => number;
  readonly schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly cancel?: (timer: ReturnType<typeof setTimeout>) => void;
}

/**
 * 薄接線：把 Electron 事件與計時器轉發給 decideRendererResilience（純函式，見上）。
 * 每個視窗只安裝一次；`closed` 時自動銷毀（清計時器＋拆 listener），避免重複綁定與殭屍回呼。
 */
export function installRendererResilience(options: RendererResilienceOptions): { dispose(): void } {
  const now = options.now ?? (() => Date.now());
  const schedule = options.schedule ?? ((callback, delayMs) => setTimeout(callback, delayMs));
  const cancelTimer = options.cancel ?? ((timer) => clearTimeout(timer));
  const graceMs = RENDERER_RESILIENCE_TIMING.unresponsiveGraceMs;
  let state = initialRendererResilienceState();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const context = (): RendererResilienceContext => ({ now: now(), quitting: options.isQuitting() });
  const report = (code: string | undefined): void => {
    if (!code) return;
    try { options.onDiagnostic(rendererResilienceDiagnostic(code)); } catch { /* 診斷失敗不能影響視窗行為 */ }
  };
  const clearTimer = (): void => { if (timer) { cancelTimer(timer); timer = undefined; } };
  const reloadRenderer = (): void => {
    if (disposed || options.window.isDestroyed() || options.contents.isDestroyed()) return;
    options.contents.reload();
  };
  const applyDecision = (decision: RendererResilienceDecision): void => {
    state = decision.state;
    report(decision.code);
    if (decision.action === 'schedule_reload') {
      clearTimer();
      timer = schedule(onUnresponsiveReloadDue, graceMs);
      return;
    }
    // 狀態裡沒有排定中的延後 reload（cancel_reload、gone、due 之後）就把計時器拆掉。
    if (!state.unresponsiveReloadPending) clearTimer();
    if (decision.action === 'reload') reloadRenderer();
  };
  function onUnresponsiveReloadDue(): void {
    timer = undefined;
    applyDecision(decideRendererResilience({ type: 'unresponsive_reload_due' }, state, context()));
  }

  const onGone = (_event: unknown, details: { reason?: string }): void => {
    applyDecision(decideRendererResilience({ type: 'render_process_gone', reason: details?.reason ?? '' }, state, context()));
  };
  const onUnresponsive = (): void => {
    applyDecision(decideRendererResilience({ type: 'unresponsive' }, state, context()));
  };
  const onResponsive = (): void => {
    applyDecision(decideRendererResilience({ type: 'responsive' }, state, context()));
  };
  const onClosed = (): void => { dispose(); };

  options.contents.on('render-process-gone', onGone);
  options.window.on('unresponsive', onUnresponsive);
  options.window.on('responsive', onResponsive);
  options.window.on('closed', onClosed);

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    clearTimer();
    options.contents.removeListener('render-process-gone', onGone);
    options.window.removeListener('unresponsive', onUnresponsive);
    options.window.removeListener('responsive', onResponsive);
    options.window.removeListener('closed', onClosed);
  }
  return { dispose };
}