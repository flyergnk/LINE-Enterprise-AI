import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { OFFICIAL_LINE_SYSTEM_DEFAULT_CAPTURE_DEVICE } from '@line-agent/contracts';
import type { IpcResult, OfficialLineCallAnswerListDto, OfficialLineCallAnswerPreviewDto, OfficialLineCaptureDeviceListDto, OfficialLineChatDto,
  OfficialLineChatLevelPreviewDto, OfficialLineControlStateDto, OfficialLineDefaultCallAnswerPreviewDto, OfficialLineDefaultLevelPreviewDto,
  OfficialLineEnvironmentStatusDto, OfficialLineLevelDto, OfficialLinePendingDto, OfficialLineSendLogEntryDto, OfficialLineSendLogFilterDto } from '@line-agent/contracts';
import type { DesktopApi } from '../../preload/api.js';
import { officialLineTextFor, type OfficialLineCopyKey } from '../../desktop-official-line-copy.js';
import { useDesktopLocale } from '../desktop-i18n.js';
import { chatTypeLabel, conversationFallbackTitle } from '../chatTypeLabels.js';
import { useDialog } from './AgentExtensionsSettings.js';
import { VoiceSection } from './OfficialLineVoiceSettings.js';
import {
  CHAT_KIND_FILTERS, EMPTY_SEND_LOG_FILTER_FORM, LEVEL_EFFECT_TEXT, callAnswerChoiceOf, callAnswerSettings, callAnswerValueOf, LEVEL_TEXT, OFFICIAL_LINE_LEVEL_ORDER, PENDING_ERROR_TEXT, SEND_KIND_TEXT, SEND_ORIGIN_TEXT,
  SEND_STATUS_TEXT, chatKey, countdownText, filterChatsByKind, filterChatsByName, remainingSeconds, replaceChat, sendLogFilterOf,
  type CallAnswerChoice, type ChatKindFilter, type SendLogFilterForm,
} from './official-line-control-model.js';

type Text = (key: OfficialLineCopyKey, values?: Record<string, unknown>) => string;
type Failure = { code: string; message: string };
type Typed<K extends IpcResult['type']> = { ok: true; value: Extract<IpcResult, { type: K }> } | ({ ok: false } & Failure);

/** An IPC result of the expected type, or the real code of the failure (`official_line_ui_*`, `official_line_approval_*`). A throw has no code. */
function expectType<K extends IpcResult['type']>(result: IpcResult, type: K): Typed<K> {
  if (result.type === type) return { ok: true, value: result as Extract<IpcResult, { type: K }> };
  if (result.type === 'error') return { ok: false, code: result.code, message: result.message };
  return { ok: false, code: 'unexpected_response', message: 'unexpected_response' };
}

/** The code part of a failure for a message of the page. The message of a failure is `code` or `code:cause`. */
const failureCode = (failure: Failure): string => failure.message || failure.code;

const TEXT_DEBOUNCE_MS = 300;
const CHAT_REFRESH_MS = 30_000;
/** Time in which the Approve and Reject buttons stay disabled after the list of cards changes. */
const CARD_SETTLE_MS = 800;

/**
 * Whether this build has the official LINE module: null until the answer arrives, then true or false. The tab shows only when the answer is
 * `available: true` (a build without the module answers `available: false`, and an old API without the method never shows the tab).
 */
export function useOfficialLineAvailable(api: DesktopApi): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(typeof api.officialLineControlGetState === 'function' ? null : false);
  useEffect(() => {
    if (typeof api.officialLineControlGetState !== 'function') { setAvailable(false); return undefined; }
    let live = true;
    void api.officialLineControlGetState().then((result) => {
      if (live) setAvailable(result.type === 'officialLineControlGetState' && result.available);
    }, () => { if (live) setAvailable(false); });
    return () => { live = false; };
  }, [api]);
  return available;
}

type Confirm =
  | { kind: 'chat'; preview: OfficialLineChatLevelPreviewDto }
  | { kind: 'default'; preview: OfficialLineDefaultLevelPreviewDto }
  | { kind: 'callChat'; preview: OfficialLineCallAnswerPreviewDto };

export function OfficialLineControlSettings({ api }: { api: DesktopApi }) {
  const locale = useDesktopLocale();
  const text: Text = useCallback((key, values) => officialLineTextFor(locale, key, values), [locale]);
  const headingId = useId();
  const mounted = useRef(true);

  const [state, setState] = useState<OfficialLineControlStateDto | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [environment, setEnvironment] = useState<OfficialLineEnvironmentStatusDto | null>(null);
  const [checking, setChecking] = useState(false);
  const [chats, setChats] = useState<OfficialLineChatDto[]>([]);
  const [pending, setPending] = useState<OfficialLinePendingDto[]>([]);
  const [sends, setSends] = useState<OfficialLineSendLogEntryDto[]>([]);
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<ChatKindFilter>('all');
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);
  const [stopBusy, setStopBusy] = useState(false);
  const [form, setForm] = useState<SendLogFilterForm>(EMPTY_SEND_LOG_FILTER_FORM);
  const [filter, setFilter] = useState<OfficialLineSendLogFilterDto>({});
  const [callAnswers, setCallAnswers] = useState<OfficialLineCallAnswerListDto | null>(null);
  /** False when this build has no call settings (the call section and the call column are hidden). */
  const [callAvailable, setCallAvailable] = useState(typeof api.officialLineControlListCallAnswers === 'function');
  const [callLoadError, setCallLoadError] = useState<string | null>(null);
  const callSeq = useRef(0);

  // Each loader has its own sequence counter: an answer that is older than a newer request of the same loader (or than a write of the page)
  // never replaces the newer data. Every list answer is a full snapshot, so the newest answer alone is right.
  const stateSeq = useRef(0);
  const chatsSeq = useRef(0);
  const pendingSeq = useRef(0);
  const sendsSeq = useRef(0);

  const loadState = useCallback(async () => {
    if (typeof api.officialLineControlGetState !== 'function') return;
    const seq = ++stateSeq.current;
    try {
      const result = expectType(await api.officialLineControlGetState(), 'officialLineControlGetState');
      if (!mounted.current || seq !== stateSeq.current) return;
      if (result.ok) { setState(result.value); setLoadFailed(false); } else setLoadFailed(true);
    } catch { if (mounted.current && seq === stateSeq.current) setLoadFailed(true); }
  }, [api]);

  const loadChats = useCallback(async () => {
    if (typeof api.officialLineControlListChats !== 'function') return;
    const seq = ++chatsSeq.current;
    try {
      const result = expectType(await api.officialLineControlListChats(), 'officialLineControlListChats');
      if (mounted.current && seq === chatsSeq.current && result.ok) setChats(result.value.chats);
    } catch { /* the list stays as it is; the next read replaces it */ }
  }, [api]);

  const loadCallAnswers = useCallback(async () => {
    if (typeof api.officialLineControlListCallAnswers !== 'function') return;
    const seq = ++callSeq.current;
    try {
      const result = expectType(await api.officialLineControlListCallAnswers(), 'officialLineControlListCallAnswers');
      if (!mounted.current || seq !== callSeq.current) return;
      if (result.ok) { setCallAnswers({ defaultOn: result.value.defaultOn, items: result.value.items }); setCallAvailable(true); setCallLoadError(null); }
      else if (result.code === 'official_line_ui_call_unavailable') setCallAvailable(false);
      else setCallLoadError(failureCode(result));
    } catch { if (mounted.current && seq === callSeq.current) setCallLoadError('official_line_ui_read_failed'); }
  }, [api]);

  const loadPending = useCallback(async () => {
    if (typeof api.officialLineControlListPending !== 'function') return;
    const seq = ++pendingSeq.current;
    try {
      const result = expectType(await api.officialLineControlListPending(), 'officialLineControlListPending');
      if (mounted.current && seq === pendingSeq.current && result.ok) setPending(result.value.pending);
    } catch { /* the cards stay as they are; the next event reads again */ }
  }, [api]);

  const filterRef = useRef(filter);
  filterRef.current = filter;
  const loadSends = useCallback(async () => {
    if (typeof api.officialLineControlListSends !== 'function') return;
    const requested = filterRef.current;
    const seq = ++sendsSeq.current;
    try {
      const result = expectType(await api.officialLineControlListSends(Object.keys(requested).length > 0 ? requested : undefined), 'officialLineControlListSends');
      if (mounted.current && seq === sendsSeq.current && filterRef.current === requested && result.ok) setSends(result.value.sends);
    } catch { /* the log stays as it is */ }
  }, [api]);

  const checkEnvironment = useCallback(async () => {
    if (typeof api.officialLineControlCheckEnvironment !== 'function') return;
    setChecking(true);
    try {
      const result = expectType(await api.officialLineControlCheckEnvironment(), 'officialLineControlCheckEnvironment');
      if (!mounted.current) return;
      setEnvironment(result.ok ? result.value : { supported: false, version: null, profileVersion: null, measured: null, code: result.code, cause: null });
    } catch { if (mounted.current) setEnvironment({ supported: false, version: null, profileVersion: null, measured: null, code: 'environment_check_failed', cause: null }); }
    if (mounted.current) setChecking(false);
  }, [api]);

  useEffect(() => {
    mounted.current = true;
    void loadState(); void loadChats(); void loadPending(); void checkEnvironment(); void loadCallAnswers();
    const unsubscribe = api.onEvent((event) => {
      if (event.type === 'officialLinePendingCreated' || event.type === 'officialLinePendingDecided') void loadPending();
      if (event.type === 'officialLineSendLogged') void loadSends();
    });
    const timer = setInterval(() => { void loadChats(); void loadState(); void loadCallAnswers(); }, CHAT_REFRESH_MS);
    return () => { mounted.current = false; unsubscribe(); clearInterval(timer); };
  }, [api, loadState, loadChats, loadPending, loadSends, checkEnvironment, loadCallAnswers]);

  useEffect(() => {
    const timer = setTimeout(() => setFilter(sendLogFilterOf(form)), TEXT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [form]);
  useEffect(() => { void loadSends(); }, [loadSends, filter]);

  // ---- level changes (two steps: preview, then apply after the dialog) ----

  const failChange = (failure: Failure): void => {
    setMessage(failure.code === 'official_line_ui_changed' ? text('changedMeanwhile')
      : failure.code === 'official_line_ui_agent_chat' ? text('agentChatRefused') : text('changeFailed', { arg0: failureCode(failure) }));
    void loadState(); void loadChats();
  };

  const requestChat = async (chat: OfficialLineChatDto, level: OfficialLineLevelDto | 'default'): Promise<void> => {
    if (busy || typeof api.officialLineControlPreviewChatLevel !== 'function') return;
    setBusy(true); setMessage('');
    try {
      const result = expectType(await api.officialLineControlPreviewChatLevel({ chatType: chat.chatType, chatId: chat.chatId, level }), 'officialLineControlPreviewChatLevel');
      if (!mounted.current) return;
      if (result.ok) setConfirm({ kind: 'chat', preview: result.value.preview }); else failChange(result);
    } catch { if (mounted.current) setMessage(text('changeFailed', { arg0: 'official_line_ui_read_failed' })); }
    if (mounted.current) setBusy(false);
  };

  const requestDefault = async (level: OfficialLineLevelDto): Promise<void> => {
    if (busy || typeof api.officialLineControlPreviewDefaultLevel !== 'function') return;
    setBusy(true); setMessage('');
    try {
      const result = expectType(await api.officialLineControlPreviewDefaultLevel(level), 'officialLineControlPreviewDefaultLevel');
      if (!mounted.current) return;
      if (result.ok) setConfirm({ kind: 'default', preview: result.value.preview }); else failChange(result);
    } catch { if (mounted.current) setMessage(text('changeFailed', { arg0: 'official_line_ui_read_failed' })); }
    if (mounted.current) setBusy(false);
  };

  // ---- call answer of one chat (two steps as the level: preview, then apply after the dialog; port of LineBridge `CallAnswerSwitch`) ----

  const failCall = (failure: Failure): void => {
    setMessage(failure.code === 'official_line_ui_changed' ? text('changedMeanwhile') : text('callAnswerFailed', { arg0: failureCode(failure) }));
    void loadCallAnswers();
  };

  const requestCallChat = async (chat: OfficialLineChatDto, choice: CallAnswerChoice): Promise<void> => {
    if (busy || callAnswers === null || typeof api.officialLineControlPreviewCallAnswer !== 'function') return;
    const on = callAnswerValueOf(choice);
    if (on === (callAnswerSettings(callAnswers).get(chatKey(chat)) ?? null)) return;
    setBusy(true); setMessage('');
    try {
      const result = expectType(await api.officialLineControlPreviewCallAnswer({ chatType: chat.chatType, chatId: chat.chatId, on }), 'officialLineControlPreviewCallAnswer');
      if (!mounted.current) return;
      if (result.ok) setConfirm({ kind: 'callChat', preview: result.value.preview }); else failCall(result);
    } catch { if (mounted.current) setMessage(text('callAnswerFailed', { arg0: 'official_line_ui_read_failed' })); }
    if (mounted.current) setBusy(false);
  };

  const apply = async (): Promise<void> => {
    if (!confirm || busy) return;
    setBusy(true);
    try {
      if (confirm.kind === 'callChat') {
        const { preview } = confirm;
        const result = expectType(await api.officialLineControlApplyCallAnswer!({ chatType: preview.chatType, chatId: preview.chatId, from: preview.from, to: preview.to }),
          'officialLineControlApplyCallAnswer');
        if (!mounted.current) return;
        if (result.ok) { setMessage(''); ++callSeq.current; setCallAnswers({ defaultOn: result.value.defaultOn, items: result.value.items }); } else failCall(result);
      } else if (confirm.kind === 'chat') {
        const { preview } = confirm;
        const result = expectType(await api.officialLineControlApplyChatLevel!({ chatType: preview.chatType, chatId: preview.chatId, from: preview.from,
          fromDefault: preview.fromDefault, to: preview.to, toDefault: preview.toDefault }), 'officialLineControlApplyChatLevel');
        if (!mounted.current) return;
        if (result.ok) { setMessage(''); ++chatsSeq.current; setChats((current) => replaceChat(current, result.value.chat)); } else failChange(result);
      } else {
        const { preview } = confirm;
        const result = expectType(await api.officialLineControlApplyDefaultLevel!({ from: preview.from, to: preview.to }), 'officialLineControlApplyDefaultLevel');
        if (!mounted.current) return;
        if (result.ok) { setMessage(''); await loadState(); await loadChats(); } else failChange(result);
      }
    } catch { if (mounted.current) setMessage(text(confirm.kind === 'callChat' ? 'callAnswerFailed' : 'changeFailed', { arg0: 'official_line_ui_write_failed' })); }
    if (mounted.current) { setBusy(false); setConfirm(null); }
  };

  // The stop switch is the one change without a dialog: it must work at once.
  const toggleStop = async (stopped: boolean): Promise<void> => {
    if (stopBusy || typeof api.officialLineControlSetSendStopped !== 'function') return;
    setStopBusy(true);
    try {
      const result = expectType(await api.officialLineControlSetSendStopped(stopped), 'officialLineControlSetSendStopped');
      if (!mounted.current) return;
      if (result.ok) { setMessage(''); ++stateSeq.current; setState((current) => (current ? { ...current, sendStopped: result.value.sendStopped } : current)); }
      else setMessage(text('stopSwitchFailed', { arg0: failureCode(result) }));
    } catch { if (mounted.current) setMessage(text('stopSwitchFailed', { arg0: 'official_line_ui_write_failed' })); }
    if (mounted.current) setStopBusy(false);
  };

  const visibleChats = useMemo(() => filterChatsByKind(filterChatsByName(chats, query), kind), [chats, query, kind]);
  const filtered = query.trim().length > 0 || kind !== 'all';
  const levelLabel = (level: OfficialLineLevelDto): string => text(LEVEL_TEXT[level]);

  return <section className="panel olc-settings" aria-labelledby={headingId}>
    <div className="panel-top"><div><h2 id={headingId}>{text('heading')}</h2><p className="muted">{text('note')}</p></div></div>

    <div className="olc-sticky">
      {loadFailed && <div className="error-banner" role="alert">{text('loadFailed')}<button type="button" onClick={() => { void loadState(); void loadChats(); void loadPending(); }}>{text('retry')}</button></div>}
      {message && <div className="error-banner" role="alert">{message}<button type="button" onClick={() => setMessage('')}>{text('close')}</button></div>}
      <div className="olc-top-row">
        <label className="field olc-field">{text('defaultLevel')}
          <select value={state?.defaultLevel ?? ''} disabled={busy || state === null || state.defaultLevel === null}
            onChange={(event) => { void requestDefault(event.target.value as OfficialLineLevelDto); }}>
            {state?.defaultLevel === null || state === null ? <option value="" /> : null}
            {OFFICIAL_LINE_LEVEL_ORDER.map((level) => <option key={level} value={level}>{levelLabel(level)}</option>)}
          </select>
        </label>
        <label className="field olc-field olc-filter">{text('chatFilter')}
          <input type="search" value={query} maxLength={200} placeholder={text('chatFilterPlaceholder')} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <div className="segmented olc-kind-filter" role="group" aria-label={text('kindFilter')}>
          {CHAT_KIND_FILTERS.map((value) => <button key={value} type="button" className={value === kind ? 'active' : undefined} aria-pressed={value === kind}
            onClick={() => setKind(value)}>{text(value === 'all' ? 'kindAll' : value === 'direct' ? 'kindDirect' : 'kindOthers')}</button>)}
        </div>
        <div className={`olc-stop${state?.sendStopped ? ' olc-stop-on' : ''}`}>
          <label className="olc-check"><input type="checkbox" checked={state?.sendStopped ?? false} disabled={state === null || stopBusy}
            onChange={(event) => { void toggleStop(event.target.checked); }} /><span>{text('stopSwitchLabel')}</span></label>
          {state !== null && <small role="status">{text(state.sendStopped ? 'stopSwitchOn' : 'stopSwitchOff')}</small>}
        </div>
      </div>
      <div className="olc-status-row">
        <span className="olc-env"><strong>{text('envLabel')}</strong>{' '}
          <span role="status">{checking ? text('envChecking') : environment === null ? text('envUnchecked')
            : environment.supported
              ? (environment.measured === false
                ? text('envUnmeasured', { arg0: environment.version ?? '', arg1: environment.profileVersion ?? '' })
                : text('envMeasured', { arg0: environment.version ?? '' }))
              : text('envUnsupported', { arg0: environment.cause ? `${environment.code}:${environment.cause}` : environment.code ?? '' })}</span>
        </span>
        <button type="button" disabled={checking} onClick={() => { void checkEnvironment(); }}>{text('envRecheck')}</button>
        {state !== null && <small className="olc-account" role="status">{text(!state.hasPrimaryAdmin ? 'accountNone' : state.accountVerified ? 'accountVerified' : 'accountUnverified')}</small>}
      </div>
    </div>

    <PendingCards api={api} text={text} pending={pending} onDecided={() => { void loadPending(); }} locale={locale} />

    {callAvailable && <CallSection api={api} text={text} answers={callAnswers} loadError={callLoadError} onAnswers={(list) => { ++callSeq.current; setCallAnswers(list); }} onReloadAnswers={() => { void loadCallAnswers(); }} />}

    <div className="olc-chats" aria-label={text('chatsHeading')}>
      <h3>{text('chatsHeading')}</h3>
      {visibleChats.length === 0 ? <p className="muted">{text(filtered ? 'noMatch' : 'noChats')}</p> : <table className="olc-table">
        <thead><tr>
          {kind === 'all' && <th scope="col">{text('colType')}</th>}
          <th scope="col">{text('colChat')}</th>
          <th scope="col" className="olc-number">{text('colUnread')}</th>
          <th scope="col">{text('colLatest')}</th>
          <th scope="col">{text('colLevel')}</th>
          {callAvailable && callAnswers !== null && <th scope="col">{text('callColAnswer')}</th>}
        </tr></thead>
        <tbody>{visibleChats.map((chat) => {
          const title = chat.title || conversationFallbackTitle(locale, chat.chatType);
          const current: OfficialLineLevelDto | 'default' = chat.levelIsDefault ? 'default' : chat.level;
          return <tr key={chatKey(chat)}>
            {kind === 'all' && <td>{chatTypeLabel(locale, chat.chatType)}</td>}
            <td className="olc-title">{title}</td>
            <td className="olc-number">{chat.unreadCount > 0 ? <span className="unread">{chat.unreadCount}</span> : 0}</td>
            <td>{chat.latestMessageAt ? <time dateTime={chat.latestMessageAt}>{new Date(chat.latestMessageAt).toLocaleString(locale)}</time> : '—'}</td>
            <td>{chat.isAgentChat ? <span className="olc-agent-chat">
              <select aria-label={text('levelOf', { arg0: title })} disabled value={current}><option value={current}>{chat.levelIsDefault ? text('levelDefaultOption', { arg0: levelLabel(chat.level) }) : levelLabel(chat.level)}</option></select>
              <small>{text('agentChatNote')}</small></span>
              : <select aria-label={text('levelOf', { arg0: title })} value={current} disabled={busy}
                onChange={(event) => { void requestChat(chat, event.target.value as OfficialLineLevelDto | 'default'); }}>
                <option value="default">{text('levelDefaultOption', { arg0: levelLabel(state?.defaultLevel ?? chat.level) })}</option>
                {OFFICIAL_LINE_LEVEL_ORDER.map((level) => <option key={level} value={level}>{levelLabel(level)}</option>)}
              </select>}</td>
            {callAvailable && callAnswers !== null && <td>{(() => {
              const answerLabel = (on: boolean): string => text(on ? 'callAnswerAllow' : 'callAnswerDeny');
              return <select aria-label={text('callAnswerOf', { arg0: title })} value={callAnswerChoiceOf(callAnswerSettings(callAnswers).get(chatKey(chat)) ?? null)} disabled={busy}
                onChange={(event) => { void requestCallChat(chat, event.target.value as CallAnswerChoice); }}>
                <option value="default">{text('levelDefaultOption', { arg0: answerLabel(callAnswers.defaultOn) })}</option>
                <option value="on">{answerLabel(true)}</option>
                <option value="off">{answerLabel(false)}</option>
              </select>;
            })()}</td>}
          </tr>;
        })}</tbody>
      </table>}
    </div>

    <SendLog text={text} locale={locale} sends={sends} filtered={Object.keys(filter).length > 0} form={form} onForm={setForm} />

    {confirm && <ConfirmDialog text={text} busy={busy} {...confirmView(text, confirm)} onCancel={() => { if (!busy) setConfirm(null); }} onConfirm={() => { void apply(); }} />}
  </section>;
}

// ---------------------------------------------------------------- change confirmation

/** The title, the body and the effect line of the dialog of one change. */
function confirmView(text: Text, confirm: Confirm): { title: string; body: string; effect: string } {
  const level = (value: OfficialLineLevelDto): string => text(LEVEL_TEXT[value]);
  const state = (value: OfficialLineLevelDto, isDefault: boolean): string => (isDefault ? text('levelDefaultOption', { arg0: level(value) }) : level(value));
  if (confirm.kind === 'callChat') {
    const { preview } = confirm;
    const answer = (on: boolean): string => text(on ? 'callAnswerAllow' : 'callAnswerDeny');
    const answerState = (value: boolean | null): string => (value === null ? text('levelDefaultOption', { arg0: answer(preview.defaultOn) }) : answer(value));
    return { title: text('callAnswerConfirmTitle'), body: text('callAnswerConfirmBody', { arg0: preview.title, arg1: answerState(preview.from), arg2: answerState(preview.to) }),
      effect: text((preview.to ?? preview.defaultOn) ? 'callAnswerOnEffect' : 'callAnswerOffEffect') };
  }
  if (confirm.kind === 'chat') {
    return { title: text('confirmChatTitle'), body: text('confirmChatBody', { arg0: confirm.preview.title, arg1: state(confirm.preview.from, confirm.preview.fromDefault),
      arg2: state(confirm.preview.to, confirm.preview.toDefault) }), effect: text(LEVEL_EFFECT_TEXT[confirm.preview.to]) };
  }
  return { title: text('confirmDefaultTitle'), body: text('confirmDefaultBody', { arg0: level(confirm.preview.from), arg1: level(confirm.preview.to), arg2: String(confirm.preview.affected) }),
    effect: text(LEVEL_EFFECT_TEXT[confirm.preview.to]) };
}

function ConfirmDialog({ text, busy, title, body, effect, onCancel, onConfirm }: { text: Text; busy: boolean; title: string; body: string; effect: string | null;
  onCancel: () => void; onConfirm: () => void }) {
  const dialog = useDialog(onCancel, busy);
  const titleId = useId();
  return <div className="modal-scrim" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onCancel(); }}>
    <section ref={dialog.ref} className="modal olc-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={dialog.onKeyDown}>
      <h3 id={titleId}>{title}</h3>
      <p>{body}</p>
      {effect !== null && <p className="olc-effect">{effect}</p>}
      <div className="modal-actions">
        <button type="button" data-autofocus disabled={busy} onClick={onCancel}>{text('cancel')}</button>
        <button type="button" className="primary" disabled={busy} onClick={onConfirm}>{busy ? text('working') : text('confirm')}</button>
      </div>
    </section>
  </div>;
}

// ---------------------------------------------------------------- calls

/**
 * The call section: the enable switch (new in the target; LineBridge has no switch), the capture device (port of LineBridge `CaptureDevice`) and the
 * default call answer (port of LineBridge `DefaultCallAnswer`). The call answer of each chat is in the chat table.
 */
function CallSection({ api, text, answers, loadError, onAnswers, onReloadAnswers }: { api: DesktopApi; text: Text; answers: OfficialLineCallAnswerListDto | null;
  /** The code of the last failed read of the call answers; null when the last read worked. */
  loadError: string | null; onAnswers: (list: OfficialLineCallAnswerListDto) => void; onReloadAnswers: () => void }) {
  const headingId = useId();
  const mounted = useRef(true);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [enabledBusy, setEnabledBusy] = useState(false);
  const [devices, setDevices] = useState<OfficialLineCaptureDeviceListDto | null>(null);
  const [pendingDevice, setPendingDevice] = useState<string | null>(null);
  const [pendingDefault, setPendingDefault] = useState<OfficialLineDefaultCallAnswerPreviewDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const fail = (key: 'callFailed' | 'callTestFailed' | 'callEnabledFailed', failure: Failure): void => setMessage({ error: true, text: text(key, { arg0: failureCode(failure) }) });

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const [settingsError, setSettingsError] = useState<string | null>(null);
  const loadSettings = useCallback(async () => {
    if (typeof api.officialLineControlGetCallSettings !== 'function') return;
    try {
      const result = expectType(await api.officialLineControlGetCallSettings(), 'officialLineControlGetCallSettings');
      if (!mounted.current) return;
      if (result.ok) { setEnabled(result.value.enabled); setSettingsError(null); } else setSettingsError(failureCode(result));
    } catch { if (mounted.current) setSettingsError('official_line_ui_read_failed'); }
  }, [api]);
  useEffect(() => { void loadSettings(); }, [loadSettings]);
  const readError = settingsError ?? loadError;

  const loadDevices = useCallback(async () => {
    if (typeof api.officialLineControlListCaptureDevices !== 'function') return;
    try {
      const result = expectType(await api.officialLineControlListCaptureDevices(), 'officialLineControlListCaptureDevices');
      if (!mounted.current) return;
      if (result.ok) setDevices({ selected: result.value.selected, devices: result.value.devices });
      else setMessage({ error: true, text: text('callFailed', { arg0: failureCode(result) }) });
    } catch { if (mounted.current) setMessage({ error: true, text: text('callFailed', { arg0: 'official_line_ui_read_failed' }) }); }
  }, [api, text]);
  useEffect(() => { void loadDevices(); }, [loadDevices]);

  /** The enable switch: one step, no dialog. The page shows the stored value that the answer holds. */
  const toggleEnabled = async (next: boolean): Promise<void> => {
    if (enabledBusy || typeof api.officialLineControlSetCallEnabled !== 'function') return;
    setEnabledBusy(true); setMessage(null);
    try {
      const result = expectType(await api.officialLineControlSetCallEnabled(next), 'officialLineControlSetCallEnabled');
      if (!mounted.current) return;
      if (result.ok) setEnabled(result.value.enabled); else fail('callEnabledFailed', result);
    } catch { if (mounted.current) setMessage({ error: true, text: text('callEnabledFailed', { arg0: 'official_line_ui_write_failed' }) }); }
    if (mounted.current) setEnabledBusy(false);
  };

  const nameOf = (id: string | null): string => {
    if (id === null) return text('mediaNone');
    if (id === OFFICIAL_LINE_SYSTEM_DEFAULT_CAPTURE_DEVICE) return text('mediaSystemDefault');
    const device = devices?.devices.find((item) => item.id === id);
    return device ? device.name : text('mediaMissing');
  };

  const applyDevice = async (): Promise<void> => {
    if (!devices || pendingDevice === null || busy || typeof api.officialLineControlApplyCaptureDevice !== 'function') return;
    setBusy(true); setMessage(null);
    try {
      const result = expectType(await api.officialLineControlApplyCaptureDevice({ from: devices.selected, to: pendingDevice }), 'officialLineControlApplyCaptureDevice');
      if (!mounted.current) return;
      if (result.ok) setDevices({ selected: result.value.selected, devices: result.value.devices });
      else if (result.code === 'official_line_ui_capture_equals_voice_output') setMessage({ error: true, text: text('callCaptureEqualsVoiceOutput') });
      else fail('callFailed', result);
    } catch { if (mounted.current) setMessage({ error: true, text: text('callFailed', { arg0: 'official_line_ui_write_failed' }) }); }
    if (mounted.current) { setBusy(false); setPendingDevice(null); }
  };

  const testDevice = async (): Promise<void> => {
    if (!devices?.selected || busy || typeof api.officialLineControlTestCaptureDevice !== 'function') return;
    setBusy(true);
    setMessage({ error: false, text: text('mediaTesting') });
    try {
      const result = expectType(await api.officialLineControlTestCaptureDevice(devices.selected), 'officialLineControlTestCaptureDevice');
      if (!mounted.current) return;
      if (!result.ok) fail('callTestFailed', result);
      else if (!result.value.test.ok) setMessage({ error: true, text: text('callTestFailed', { arg0: result.value.test.code }) });
      else if (result.value.test.peak === 0) setMessage({ error: true, text: text('mediaTestSilent') });
      else setMessage({ error: false, text: text('mediaTestOk', { arg0: String(Math.round(result.value.test.peak * 100)) }) });
    } catch { if (mounted.current) setMessage({ error: true, text: text('callTestFailed', { arg0: 'media_failed' }) }); }
    if (mounted.current) setBusy(false);
  };

  const requestDefault = async (next: boolean): Promise<void> => {
    if (busy || answers === null || next === answers.defaultOn || typeof api.officialLineControlPreviewDefaultCallAnswer !== 'function') return;
    setBusy(true); setMessage(null);
    try {
      const result = expectType(await api.officialLineControlPreviewDefaultCallAnswer(next), 'officialLineControlPreviewDefaultCallAnswer');
      if (!mounted.current) return;
      if (result.ok) setPendingDefault(result.value.preview);
      else { setMessage({ error: true, text: result.code === 'official_line_ui_changed' ? text('changedMeanwhile') : text('callAnswerFailed', { arg0: failureCode(result) }) }); onReloadAnswers(); }
    } catch { if (mounted.current) setMessage({ error: true, text: text('callAnswerFailed', { arg0: 'official_line_ui_read_failed' }) }); }
    if (mounted.current) setBusy(false);
  };

  const applyDefault = async (): Promise<void> => {
    if (!pendingDefault || busy || typeof api.officialLineControlApplyDefaultCallAnswer !== 'function') return;
    setBusy(true);
    try {
      const result = expectType(await api.officialLineControlApplyDefaultCallAnswer({ from: pendingDefault.from, to: pendingDefault.to }), 'officialLineControlApplyDefaultCallAnswer');
      if (!mounted.current) return;
      if (result.ok) { setMessage(null); onAnswers({ defaultOn: result.value.defaultOn, items: result.value.items }); }
      else { setMessage({ error: true, text: result.code === 'official_line_ui_changed' ? text('changedMeanwhile') : text('callAnswerFailed', { arg0: failureCode(result) }) }); onReloadAnswers(); }
    } catch { if (mounted.current) setMessage({ error: true, text: text('callAnswerFailed', { arg0: 'official_line_ui_write_failed' }) }); }
    if (mounted.current) { setBusy(false); setPendingDefault(null); }
  };

  const selected = devices?.selected ?? null;
  const selectedMissing = selected !== null && selected !== OFFICIAL_LINE_SYSTEM_DEFAULT_CAPTURE_DEVICE && !devices?.devices.some((device) => device.id === selected);
  const answerLabel = (on: boolean): string => text(on ? 'callAnswerAllow' : 'callAnswerDeny');
  return <section className="olc-call" aria-labelledby={headingId}>
    <h3 id={headingId}>{text('callHeading')}</h3>
    {readError !== null && <div className="error-banner" role="alert">{text('callFailed', { arg0: readError })}
      <button type="button" onClick={() => { void loadSettings(); onReloadAnswers(); }}>{text('retry')}</button></div>}
    {message && <div className={message.error ? 'error-banner' : 'muted'} role={message.error ? 'alert' : 'status'}>{message.text}</div>}
    <div className="olc-stop">
      <label className="olc-check"><input type="checkbox" checked={enabled === true} disabled={enabled === null || enabledBusy}
        onChange={(event) => { void toggleEnabled(event.target.checked); }} /><span>{text('callEnabledLabel')}</span></label>
      <small>{text('callEnabledHelp')}</small>
    </div>
    <p className="muted">{text('mediaHint')}</p>
    <div className="olc-top-row">
      <label className="field olc-field">{text('mediaDevice')}
        <select value={selected ?? ''} disabled={devices === null || busy} onChange={(event) => {
          if (event.target.value !== '' && event.target.value !== selected) setPendingDevice(event.target.value);
        }}>
          {(selected === null || selectedMissing) && <option value={selected ?? ''}>{nameOf(selected)}</option>}
          {devices !== null && <option value={OFFICIAL_LINE_SYSTEM_DEFAULT_CAPTURE_DEVICE}>{text('mediaSystemDefault')}</option>}
          {devices?.devices.map((device) => <option key={device.id} value={device.id}>{device.name}{device.isDefault ? ` ${text('mediaIsDefault')}` : ''}</option>)}
        </select>
      </label>
      <button type="button" disabled={!selected || busy} onClick={() => { void testDevice(); }}>{text('mediaTest')}</button>
      <label className="field olc-field">{text('callDefaultAnswer')}
        <select value={answers === null ? '' : answers.defaultOn ? 'on' : 'off'} disabled={busy || answers === null}
          onChange={(event) => { void requestDefault(event.target.value === 'on'); }}>
          {answers === null && <option value="" />}
          <option value="on">{answerLabel(true)}</option>
          <option value="off">{answerLabel(false)}</option>
        </select>
      </label>
    </div>
    {pendingDevice !== null && devices !== null && <ConfirmDialog text={text} busy={busy} title={text('mediaConfirmTitle')}
      body={text('mediaConfirmBody', { arg0: nameOf(devices.selected), arg1: nameOf(pendingDevice) })}
      effect={pendingDevice === OFFICIAL_LINE_SYSTEM_DEFAULT_CAPTURE_DEVICE ? text('mediaSystemDefaultEffect') : null}
      onCancel={() => { if (!busy) setPendingDevice(null); }} onConfirm={() => { void applyDevice(); }} />}
    {pendingDefault !== null && <ConfirmDialog text={text} busy={busy} title={text('callDefaultConfirmTitle')}
      body={text('callDefaultConfirmBody', { arg0: answerLabel(pendingDefault.from), arg1: answerLabel(pendingDefault.to), arg2: String(pendingDefault.affected) })}
      effect={text(pendingDefault.to ? 'callAnswerOnEffect' : 'callAnswerOffEffect')}
      onCancel={() => { if (!busy) setPendingDefault(null); }} onConfirm={() => { void applyDefault(); }} />}
    <VoiceSection api={api} text={text} />
  </section>;
}

// ---------------------------------------------------------------- pending approval cards

/** One tick each second while a card shows (the countdown); no timer without a card. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function PendingCards({ api, text, pending, onDecided, locale }: { api: DesktopApi; text: Text; pending: readonly OfficialLinePendingDto[]; onDecided: () => void;
  locale: ReturnType<typeof useDesktopLocale> }) {
  const now = useNow(pending.length > 0);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  // When a card is added or removed, the next card moves under the pointer. A click meant for the old card must not decide another one:
  // every button is disabled for a short time after the list changes.
  const [settling, setSettling] = useState(false);
  const listKey = pending.map((item) => item.pendingId).join(',');
  useEffect(() => {
    setSettling(true);
    const timer = setTimeout(() => setSettling(false), CARD_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [listKey]);
  const decide = async (item: OfficialLinePendingDto, decision: 'approve' | 'reject'): Promise<void> => {
    if (busyId !== null || settling || typeof api.officialLineControlDecidePending !== 'function') return;
    setBusyId(item.pendingId); setError('');
    try {
      const result = expectType(await api.officialLineControlDecidePending(item.pendingId, decision), 'officialLineControlDecidePending');
      if (!result.ok) {
        const fixed = PENDING_ERROR_TEXT[result.code];
        setError(fixed ? text(fixed) : text('pendingFailed', { arg0: failureCode(result) }));
      }
    } catch { setError(text('pendingFailed', { arg0: 'official_line_ui_write_failed' })); }
    setBusyId(null);
    onDecided();
  };
  return <section className="olc-pending" aria-label={text('pendingHeading')}>
    <h3>{text('pendingHeading')}</h3>
    {error && <div className="error-banner" role="alert">{error}<button type="button" onClick={() => setError('')}>{text('close')}</button></div>}
    {pending.length === 0 ? <p className="muted">{text('pendingNone')}</p> : <ul className="olc-pending-list" aria-live="polite">{pending.map((item) => {
      const title = item.title || conversationFallbackTitle(locale, item.chatType);
      const seconds = remainingSeconds(item.expiresAt, now);
      return <li key={item.pendingId} className="olc-pending-card">
        <article aria-label={title}>
          <header>
            <strong className="olc-title">{title}</strong>
            <span className="badge">{text(item.action === 'send' ? 'pendingActionSend' : 'pendingActionDelete')}</span>
            <span className="olc-countdown" role="timer">{seconds > 0 ? text('pendingCountdown', { arg0: countdownText(seconds) }) : text('pendingCountdownEnded')}</span>
          </header>
          <ul className="olc-pending-items">{item.items.map((entry, index) => <li key={index}>
            {entry.kind === 'text' ? <span className="olc-text">{entry.text}</span>
              : entry.kind === 'file' ? <code>{text('pendingItemFile', { arg0: entry.path })}</code>
                : entry.kind === 'delete' ? <span><strong>{entry.senderName === null ? text('pendingItemDeleteOwn') : text('pendingItemDelete', { arg0: entry.senderName })}</strong>{' '}<span className="olc-text">{entry.text}</span></span>
                  : <span>{text('pendingItemUnknown')}</span>}
          </li>)}</ul>
          <div className="olc-pending-actions">
            <button type="button" className="primary" disabled={busyId !== null || settling} onClick={() => { void decide(item, 'approve'); }}>{text('approve')}</button>
            <button type="button" className="danger" disabled={busyId !== null || settling} onClick={() => { void decide(item, 'reject'); }}>{text('reject')}</button>
          </div>
        </article>
      </li>;
    })}</ul>}
  </section>;
}

// ---------------------------------------------------------------- send log

function SendLog({ text, locale, sends, filtered, form, onForm }: { text: Text; locale: ReturnType<typeof useDesktopLocale>; sends: readonly OfficialLineSendLogEntryDto[];
  filtered: boolean; form: SendLogFilterForm; onForm: (form: SendLogFilterForm) => void }) {
  const update = (key: keyof SendLogFilterForm) => (event: { target: { value: string } }) => onForm({ ...form, [key]: event.target.value });
  const empty = form.fromDate === '' && form.toDate === '' && form.chat === '';
  return <section className="olc-log" aria-label={text('logHeading')}>
    <h3>{text('logHeading')}</h3>
    <div className="olc-log-filter">
      <label className="field olc-field">{text('logFilterFrom')}<input type="date" value={form.fromDate} onChange={update('fromDate')} /></label>
      <label className="field olc-field">{text('logFilterTo')}<input type="date" value={form.toDate} onChange={update('toDate')} /></label>
      <label className="field olc-field">{text('logFilterChat')}<input type="search" value={form.chat} maxLength={200} onChange={update('chat')} /></label>
      <button type="button" disabled={empty} onClick={() => onForm(EMPTY_SEND_LOG_FILTER_FORM)}>{text('logFilterClear')}</button>
    </div>
    {filtered && <p className="muted">{text('logFilterNote')}</p>}
    {sends.length === 0 ? <p className="muted">{text('logNone')}</p> : <div className="olc-table-scroll"><table className="olc-table">
      <thead><tr>
        <th scope="col">{text('colTime')}</th><th scope="col">{text('colChat')}</th><th scope="col">{text('colAction')}</th><th scope="col">{text('colKind')}</th>
        <th scope="col">{text('colStatus')}</th><th scope="col">{text('colError')}</th><th scope="col">{text('colOrigin')}</th><th scope="col">{text('colTarget')}</th>
      </tr></thead>
      <tbody>{sends.map((entry) => {
        const statusKey = SEND_STATUS_TEXT[entry.status];
        const kindKey = SEND_KIND_TEXT[entry.itemKind];
        const originKey = SEND_ORIGIN_TEXT[entry.origin];
        return <tr key={entry.sendId}>
          <td><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString(locale)}</time></td>
          <td className="olc-title">{entry.title || conversationFallbackTitle(locale, entry.chatType)}</td>
          <td>{text(entry.action === 'send' ? 'actionSend' : 'actionDelete')}</td>
          <td>{kindKey ? text(kindKey) : entry.itemKind}</td>
          <td>{statusKey ? text(statusKey) : entry.status}</td>
          <td><code>{entry.errorCode ?? '—'}</code></td>
          <td>{originKey ? text(originKey) : entry.origin}</td>
          <td><code>{entry.targetMessageId ?? '—'}</code></td>
        </tr>;
      })}</tbody>
    </table></div>}
  </section>;
}
