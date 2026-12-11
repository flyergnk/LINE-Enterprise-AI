import { describe, expect, it } from 'vitest';
import { DIAGNOSTIC_DETAIL_PATTERN, parseSafeDiagnostic } from '@line-agent/contracts';
import {
  RENDERER_GONE_RECOVERABLE_REASONS,
  RENDERER_RESILIENCE_CODES,
  RENDERER_RESILIENCE_TIMING,
  decideRendererResilience,
  initialRendererResilienceState,
  installRendererResilience,
  rendererResilienceDiagnostic,
  type RendererResilienceContents,
  type RendererResilienceEvent,
  type RendererResilienceState,
  type RendererResilienceWindow,
} from './renderer-resilience.js';

// 階段⑨：renderer 白屏／無回應的自動偵測與恢復。純決策函式（防重載風暴、關閉中不 reload、恢復記錄）
// 與薄接線（事件→純函式→reload／診斷）的完整單測。診斷一律固定碼，這裡同時驗證固定碼可通過 contracts
// 的 SafeDiagnostic schema（audit trigger 詞彙由 migration 鎖住，不能新增 stage）。

const gone = (reason: string): RendererResilienceEvent => ({ type: 'render_process_gone', reason });
const UNRESPONSIVE: RendererResilienceEvent = { type: 'unresponsive' };
const RESPONSIVE: RendererResilienceEvent = { type: 'responsive' };
const DUE: RendererResilienceEvent = { type: 'unresponsive_reload_due' };

function state(reloadTimes: readonly number[] = [], pending = false): RendererResilienceState {
  return { reloadTimes, unresponsiveReloadPending: pending };
}

describe('decideRendererResilience（純決策）', () => {
  it('可恢復的 render_process_gone → reload＋RENDERER_GONE，並把時間塞進計數窗', () => {
    const decision = decideRendererResilience(gone('crashed'), state(), { now: 1_000, quitting: false });
    expect(decision.action).toBe('reload');
    expect(decision.code).toBe(RENDERER_RESILIENCE_CODES.gone);
    expect(decision.state.reloadTimes).toEqual([1_000]);
    expect(decision.state.unresponsiveReloadPending).toBe(false);
  });

  it('每個可恢復原因都走 reload（crashed／killed／oom／abnormal-exit）', () => {
    expect(RENDERER_GONE_RECOVERABLE_REASONS).toEqual(['crashed', 'killed', 'oom', 'abnormal-exit']);
    for (const reason of RENDERER_GONE_RECOVERABLE_REASONS) {
      const decision = decideRendererResilience(gone(reason), state(), { now: 0, quitting: false });
      expect(decision.action).toBe('reload');
      expect(decision.code).toBe(RENDERER_RESILIENCE_CODES.gone);
    }
  });

  it('不可恢復原因（clean-exit／launch-failed／integrity-failure／memory-eviction／未知）→ 忽略，不記不 reload', () => {
    for (const reason of ['clean-exit', 'launch-failed', 'integrity-failure', 'memory-eviction', '', 'weird-reason']) {
      const before = state([5]);
      const decision = decideRendererResilience(gone(reason), before, { now: 1_000, quitting: false });
      expect(decision.action).toBe('none');
      expect(decision.code).toBeUndefined();
      expect(decision.state).toBe(before); // 狀態原本保留（同一參照）
    }
  });

  it('關閉中（quitting）→ 記 RELOAD_QUITTING，不 reload', () => {
    const decision = decideRendererResilience(gone('crashed'), state(), { now: 1_000, quitting: true });
    expect(decision.action).toBe('none');
    expect(decision.code).toBe(RENDERER_RESILIENCE_CODES.goneQuitting);
    expect(decision.state.reloadTimes).toEqual([]);
  });

  it('時間窗內第 4 次 gone → 上限碼 RENDERER_GONE:RELOAD_CAPPED，不再 reload', () => {
    let current = state();
    for (const at of [0, 1_000, 2_000]) {
      const decision = decideRendererResilience(gone('crashed'), current, { now: at, quitting: false });
      expect(decision.action).toBe('reload');
      current = decision.state;
    }
    expect(current.reloadTimes).toEqual([0, 1_000, 2_000]);
    const capped = decideRendererResilience(gone('crashed'), current, { now: 3_000, quitting: false });
    expect(capped.action).toBe('none');
    expect(capped.code).toBe(RENDERER_RESILIENCE_CODES.goneCapped);
    expect(capped.state.reloadTimes).toEqual([0, 1_000, 2_000]); // 上限時不塞新時間
  });

  it('上限是時間窗滑動：窗邊界 59_999ms 仍 capped，60_000ms 後舊計數滑出可再 reload', () => {
    const full = state([0, 0, 0]);
    const atEdge = decideRendererResilience(gone('crashed'), full, { now: RENDERER_RESILIENCE_TIMING.windowMs - 1, quitting: false });
    expect(atEdge.code).toBe(RENDERER_RESILIENCE_CODES.goneCapped);
    const afterWindow = decideRendererResilience(gone('crashed'), full, { now: RENDERER_RESILIENCE_TIMING.windowMs, quitting: false });
    expect(afterWindow.action).toBe('reload');
    expect(afterWindow.code).toBe(RENDERER_RESILIENCE_CODES.gone);
    expect(afterWindow.state.reloadTimes).toEqual([RENDERER_RESILIENCE_TIMING.windowMs]);
  });

  it('gone 會同時清掉排定中的延後 reload（程序死了，延後重載沒意義）', () => {
    const pending = state([0], true);
    const decision = decideRendererResilience(gone('oom'), pending, { now: 1_000, quitting: false });
    expect(decision.action).toBe('reload');
    expect(decision.state.unresponsiveReloadPending).toBe(false);
    expect(decision.state.reloadTimes).toEqual([0, 1_000]);
  });

  it('unresponsive → schedule_reload＋WINDOW_UNRESPONSIVE，標記排定中', () => {
    const decision = decideRendererResilience(UNRESPONSIVE, state(), { now: 5_000, quitting: false });
    expect(decision.action).toBe('schedule_reload');
    expect(decision.code).toBe(RENDERER_RESILIENCE_CODES.unresponsive);
    expect(decision.state.unresponsiveReloadPending).toBe(true);
    expect(decision.state.reloadTimes).toEqual([]);
  });

  it('已有排定中再收 unresponsive → 不重複記、不重複排', () => {
    const pending = state([], true);
    const decision = decideRendererResilience(UNRESPONSIVE, pending, { now: 1_000, quitting: false });
    expect(decision.action).toBe('none');
    expect(decision.code).toBeUndefined();
    expect(decision.state).toBe(pending);
  });

  it('關閉中收 unresponsive → 記 RELOAD_QUITTING，不排定', () => {
    const decision = decideRendererResilience(UNRESPONSIVE, state(), { now: 1_000, quitting: true });
    expect(decision.action).toBe('none');
    expect(decision.code).toBe(RENDERER_RESILIENCE_CODES.unresponsiveQuitting);
    expect(decision.state.unresponsiveReloadPending).toBe(false);
  });

  it('計時器到期且排定中 → reload＋WINDOW_UNRESPONSIVE:RELOAD，清掉排定並塞計數', () => {
    const decision = decideRendererResilience(DUE, state([], true), { now: 10_000, quitting: false });
    expect(decision.action).toBe('reload');
    expect(decision.code).toBe(RENDERER_RESILIENCE_CODES.unresponsiveReload);
    expect(decision.state.unresponsiveReloadPending).toBe(false);
    expect(decision.state.reloadTimes).toEqual([10_000]);
  });

  it('計時器到期但沒有排定中（已被取消）→ defensive no-op', () => {
    const decision = decideRendererResilience(DUE, state(), { now: 1_000, quitting: false });
    expect(decision.action).toBe('none');
    expect(decision.code).toBeUndefined();
  });

  it('計時器到期但關閉中 → 記 RELOAD_QUITTING 並清排定', () => {
    const decision = decideRendererResilience(DUE, state([], true), { now: 1_000, quitting: true });
    expect(decision.action).toBe('none');
    expect(decision.code).toBe(RENDERER_RESILIENCE_CODES.unresponsiveQuitting);
    expect(decision.state.unresponsiveReloadPending).toBe(false);
  });

  it('計時器到期但已達上限 → 記上限碼並清排定', () => {
    const decision = decideRendererResilience(DUE, state([0, 500, 900], true), { now: 1_000, quitting: false });
    expect(decision.action).toBe('none');
    expect(decision.code).toBe(RENDERER_RESILIENCE_CODES.unresponsiveCapped);
    expect(decision.state.unresponsiveReloadPending).toBe(false);
    expect(decision.state.reloadTimes).toEqual([0, 500, 900]);
  });

  it('responsive 取消排定中的延後 reload → 記 WINDOW_RESPONSIVE（恢復記錄）', () => {
    const decision = decideRendererResilience(RESPONSIVE, state([], true), { now: 2_000, quitting: false });
    expect(decision.action).toBe('cancel_reload');
    expect(decision.code).toBe(RENDERER_RESILIENCE_CODES.responsive);
    expect(decision.state.unresponsiveReloadPending).toBe(false);
  });

  it('沒有排定中收 responsive → 不記（避免雜訊）', () => {
    const decision = decideRendererResilience(RESPONSIVE, state(), { now: 1_000, quitting: false });
    expect(decision.action).toBe('none');
    expect(decision.code).toBeUndefined();
  });

  it('閃爍型 renderer：responsive 不重置上限計數，短時間內的反復崩潰仍會被上限擋下', () => {
    let current = decideRendererResilience(gone('crashed'), state(), { now: 0, quitting: false }).state;
    current = decideRendererResilience(RESPONSIVE, current, { now: 100, quitting: false }).state;
    current = decideRendererResilience(gone('crashed'), current, { now: 200, quitting: false }).state;
    current = decideRendererResilience(gone('crashed'), current, { now: 300, quitting: false }).state;
    const blocked = decideRendererResilience(gone('crashed'), current, { now: 400, quitting: false });
    expect(blocked.code).toBe(RENDERER_RESILIENCE_CODES.goneCapped);
    expect(blocked.action).toBe('none');
  });

  it('決策回傳新狀態，不改動傳入狀態（呼叫端不可變假設）', () => {
    const before = state();
    const decision = decideRendererResilience(gone('crashed'), before, { now: 1_000, quitting: false });
    expect(decision.state).not.toBe(before);
    expect(before.reloadTimes).toEqual([]);
    expect(initialRendererResilienceState()).toEqual({ reloadTimes: [], unresponsiveReloadPending: false });
  });
});

describe('rendererResilienceDiagnostic（固定碼 → SafeDiagnostic）', () => {
  const expectations: ReadonlyArray<[string, string, string, string]> = [
    [RENDERER_RESILIENCE_CODES.gone, 'process_exit', 'retry', 'failed'],
    [RENDERER_RESILIENCE_CODES.goneCapped, 'process_exit', 'reopen_app', 'failed'],
    [RENDERER_RESILIENCE_CODES.goneQuitting, 'process_exit', 'none', 'failed'],
    [RENDERER_RESILIENCE_CODES.unresponsive, 'timeout', 'retry', 'failed'],
    [RENDERER_RESILIENCE_CODES.unresponsiveReload, 'timeout', 'retry', 'failed'],
    [RENDERER_RESILIENCE_CODES.unresponsiveCapped, 'timeout', 'reopen_app', 'failed'],
    [RENDERER_RESILIENCE_CODES.unresponsiveQuitting, 'timeout', 'none', 'failed'],
    [RENDERER_RESILIENCE_CODES.responsive, 'unknown', 'none', 'recovered'],
  ];

  it.each(expectations)('%s → renderer/execute＋固定 detail＋固定 category/recovery/outcome', (code, category, recovery, outcome) => {
    const diagnostic = rendererResilienceDiagnostic(code);
    expect(diagnostic).toEqual({
      operation: 'renderer', stage: 'execute', category, recovery, outcome, detail: `code:${code}`,
    });
  });

  it('每個固定碼都通過 contracts 的 SafeDiagnostic schema 與 detail 樣式（不觸碰 migration 鎖住的 trigger 詞彙）', () => {
    for (const [code] of expectations) {
      const diagnostic = rendererResilienceDiagnostic(code);
      expect(DIAGNOSTIC_DETAIL_PATTERN.test(diagnostic.detail!)).toBe(true);
      expect(parseSafeDiagnostic(diagnostic)).toEqual(diagnostic);
    }
  });
});

// ---- 薄接線（installRendererResilience）：樁件＋注入時鐘／排程器 ----

type GoneListener = (event: unknown, details: { reason?: string }) => void;
type WindowListener = () => void;

class FakeContents implements RendererResilienceContents {
  readonly goneListeners: GoneListener[] = [];
  reloadCount = 0;
  destroyed = false;
  on(event: 'render-process-gone', listener: GoneListener): void { this.goneListeners.push(listener); }
  removeListener(event: 'render-process-gone', listener: GoneListener): void {
    const index = this.goneListeners.indexOf(listener);
    if (index >= 0) this.goneListeners.splice(index, 1);
  }
  isDestroyed(): boolean { return this.destroyed; }
  reload(): void { this.reloadCount += 1; }
  emitGone(reason: string): void { for (const listener of [...this.goneListeners]) listener({}, { reason }); }
}

class FakeWindow implements RendererResilienceWindow {
  readonly listeners: Record<'unresponsive' | 'responsive' | 'closed', WindowListener[]> = {
    unresponsive: [], responsive: [], closed: [],
  };
  destroyed = false;
  on(event: 'unresponsive' | 'responsive' | 'closed', listener: WindowListener): void { this.listeners[event].push(listener); }
  removeListener(event: 'unresponsive' | 'responsive' | 'closed', listener: WindowListener): void {
    const list = this.listeners[event];
    const index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  }
  isDestroyed(): boolean { return this.destroyed; }
  emit(event: 'unresponsive' | 'responsive' | 'closed'): void { for (const listener of [...this.listeners[event]]) listener(); }
}

interface Harness {
  readonly window: FakeWindow;
  readonly contents: FakeContents;
  readonly diagnostics: string[];
  readonly scheduled: Array<{ callback: () => void; delayMs: number }>;
  readonly cancelled: unknown[];
  now: number;
  quitting: boolean;
  fireDue(): void;
  install(): { dispose(): void };
}

function createHarness(): Harness {
  const window = new FakeWindow();
  const contents = new FakeContents();
  const diagnostics: string[] = [];
  const scheduled: Array<{ callback: () => void; delayMs: number }> = [];
  const cancelled: unknown[] = [];
  let nextTimer = 1;
  const harness: Harness = {
    window, contents, diagnostics, scheduled, cancelled,
    now: 0,
    quitting: false,
    fireDue() {
      const entry = scheduled.shift();
      expect(entry).toBeDefined();
      entry?.callback();
    },
    install() {
      return installRendererResilience({
        window, contents,
        onDiagnostic: (diagnostic) => { diagnostics.push(diagnostic.detail ?? ''); },
        isQuitting: () => harness.quitting,
        now: () => harness.now,
        schedule: (callback, delayMs) => { scheduled.push({ callback, delayMs }); return nextTimer++ as unknown as ReturnType<typeof setTimeout>; },
        cancel: (timer) => { cancelled.push(timer); },
      });
    },
  };
  return harness;
}

describe('installRendererResilience（薄接線）', () => {
  it('gone(crashed) → reload 一次＋記 RENDERER_GONE；gone(clean-exit) → 什麼都不做', () => {
    const harness = createHarness();
    harness.install();
    harness.contents.emitGone('crashed');
    expect(harness.contents.reloadCount).toBe(1);
    expect(harness.diagnostics).toEqual(['code:RENDERER_GONE']);
    harness.contents.emitGone('clean-exit');
    expect(harness.contents.reloadCount).toBe(1);
    expect(harness.diagnostics).toHaveLength(1);
  });

  it('時間窗內第 4 次 gone → 只 reload 3 次，第 4 次記上限碼；時鐘走過時間窗後恢復', () => {
    const harness = createHarness();
    harness.install();
    for (let index = 0; index < 3; index += 1) { harness.now += 1_000; harness.contents.emitGone('crashed'); }
    expect(harness.contents.reloadCount).toBe(3);
    harness.now += 1_000;
    harness.contents.emitGone('crashed');
    expect(harness.contents.reloadCount).toBe(3);
    expect(harness.diagnostics.at(-1)).toBe('code:RENDERER_GONE:RELOAD_CAPPED');
    harness.now = 3_000 + RENDERER_RESILIENCE_TIMING.windowMs + 1; // 最後一次 reload（3_000）滑出時間窗
    harness.contents.emitGone('crashed');
    expect(harness.contents.reloadCount).toBe(4);
  });

  it('unresponsive → 排定寬限期後的 reload；responsive 在期限內 → 取消排程並記恢復', () => {
    const harness = createHarness();
    harness.install();
    harness.window.emit('unresponsive');
    expect(harness.diagnostics).toEqual(['code:WINDOW_UNRESPONSIVE']);
    expect(harness.scheduled).toHaveLength(1);
    expect(harness.scheduled[0]?.delayMs).toBe(RENDERER_RESILIENCE_TIMING.unresponsiveGraceMs);
    harness.window.emit('responsive');
    expect(harness.cancelled).toEqual([1]); // 排程被取消
    expect(harness.diagnostics).toEqual(['code:WINDOW_UNRESPONSIVE', 'code:WINDOW_RESPONSIVE']);
    harness.fireDue(); // 即使殘留回呼被打到，純函式判斷沒有排定中 → no-op
    expect(harness.contents.reloadCount).toBe(0);
  });

  it('unresponsive → 寬限期到仍無回應 → reload＋WINDOW_UNRESPONSIVE:RELOAD', () => {
    const harness = createHarness();
    harness.install();
    harness.window.emit('unresponsive');
    harness.now += RENDERER_RESILIENCE_TIMING.unresponsiveGraceMs;
    harness.fireDue();
    expect(harness.contents.reloadCount).toBe(1);
    expect(harness.diagnostics).toEqual(['code:WINDOW_UNRESPONSIVE', 'code:WINDOW_UNRESPONSIVE:RELOAD']);
  });

  it('重複 unresponsive（無回應期間 Electron 可能重發）→ 只排一次、只記一次', () => {
    const harness = createHarness();
    harness.install();
    harness.window.emit('unresponsive');
    harness.window.emit('unresponsive');
    harness.window.emit('unresponsive');
    expect(harness.scheduled).toHaveLength(1);
    expect(harness.diagnostics).toEqual(['code:WINDOW_UNRESPONSIVE']);
  });

  it('關閉中（isQuitting）→ gone 與 unresponsive 都只記 QUITTING 碼，不 reload 不排程', () => {
    const harness = createHarness();
    harness.install();
    harness.quitting = true;
    harness.contents.emitGone('crashed');
    harness.window.emit('unresponsive');
    expect(harness.contents.reloadCount).toBe(0);
    expect(harness.scheduled).toHaveLength(0);
    expect(harness.diagnostics).toEqual(['code:RENDERER_GONE:RELOAD_QUITTING', 'code:WINDOW_UNRESPONSIVE:RELOAD_QUITTING']);
  });

  it('gone 清掉排定中的延後 reload：之後 firing 已無效', () => {
    const harness = createHarness();
    harness.install();
    harness.window.emit('unresponsive');
    expect(harness.scheduled).toHaveLength(1);
    harness.contents.emitGone('crashed'); // reload＋清排定
    expect(harness.contents.reloadCount).toBe(1);
    expect(harness.cancelled).toEqual([1]);
    expect(harness.diagnostics).toEqual(['code:WINDOW_UNRESPONSIVE', 'code:RENDERER_GONE']);
  });

  it('視窗已銷毀 → 記診斷但不 reload（不對死視窗下手）', () => {
    const harness = createHarness();
    harness.install();
    harness.window.destroyed = true;
    harness.contents.emitGone('crashed');
    expect(harness.contents.reloadCount).toBe(0);
    expect(harness.diagnostics).toEqual(['code:RENDERER_GONE']);
  });

  it('closed → 自動 dispose：拆光 listener、清掉排程，之後事件不再有效果', () => {
    const harness = createHarness();
    const resilience = harness.install();
    harness.window.emit('unresponsive');
    expect(harness.scheduled).toHaveLength(1);
    harness.window.emit('closed');
    expect(harness.cancelled).toEqual([1]);
    expect(harness.window.listeners.unresponsive).toHaveLength(0);
    expect(harness.window.listeners.responsive).toHaveLength(0);
    expect(harness.window.listeners.closed).toHaveLength(0);
    expect(harness.contents.goneListeners).toHaveLength(0);
    harness.contents.emitGone('crashed');
    harness.window.emit('unresponsive');
    expect(harness.contents.reloadCount).toBe(0);
    expect(harness.scheduled).toHaveLength(1); // 沒有新增排程
    resilience.dispose(); // 雙重 dispose 安全
    resilience.dispose();
  });

  it('每次 install 只綁一次 listener；dispose 後重新 install 不殘留舊回呼', () => {
    const harness = createHarness();
    const first = harness.install();
    expect(harness.contents.goneListeners).toHaveLength(1);
    expect(harness.window.listeners.unresponsive).toHaveLength(1);
    first.dispose();
    const second = harness.install();
    expect(harness.contents.goneListeners).toHaveLength(1);
    harness.contents.emitGone('crashed');
    expect(harness.contents.reloadCount).toBe(1);
    expect(harness.diagnostics).toEqual(['code:RENDERER_GONE']);
    second.dispose();
  });

  it('診斷回報拋錯 → 吞掉，不影響 reload 行為（韌性線路自身不能成為新的故障點）', () => {
    const harness = createHarness();
    installRendererResilience({
      window: harness.window, contents: harness.contents,
      onDiagnostic: () => { throw new Error('audit down'); },
      isQuitting: () => false,
      now: () => harness.now,
    });
    expect(() => harness.contents.emitGone('crashed')).not.toThrow();
    expect(harness.contents.reloadCount).toBe(1);
  });

  it('reason 遺失（undefined）→ 視為不可恢復原因，忽略', () => {
    const harness = createHarness();
    harness.install();
    for (const listener of harness.contents.goneListeners) listener({}, {});
    expect(harness.contents.reloadCount).toBe(0);
    expect(harness.diagnostics).toEqual([]);
  });
});