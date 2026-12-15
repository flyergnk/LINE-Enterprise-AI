import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { AgentLineCallSettingsDto, IpcResult } from '@line-agent/contracts';
import type { DesktopApi } from '../../preload/api.js';
import { useDesktopText } from '../desktop-i18n.js';

type SettingsType = 'agentLineCallGetSettings' | 'agentLineCallSetEnabled' | 'agentLineCallSetGreeting';

/** The settings of a result of its own type, or the real failure code. */
function settingsOf(result: IpcResult, type: SettingsType): { ok: true; value: AgentLineCallSettingsDto } | { ok: false; code: string } {
  if (result.type === 'error') return { ok: false, code: result.message || result.code };
  if (result.type !== type) return { ok: false, code: 'unexpected_result' };
  const { enabled, greeting, running, starting, applyError } = result as unknown as AgentLineCallSettingsDto;
  return { ok: true, value: { enabled, greeting, running, starting, applyError } };
}

/**
 * The call section of the Agent account permission page: the switch and the greeting. Who may call is not set here: the call is answered by the
 * permission 「接聽語音通話」 (call.answer) of the Agent permission whitelist on the same page, and the call has the same tools as a text chat.
 * Every write shows the settings that Main read again after the write. A failed write shows the failure and reads the settings again.
 */
export function AgentCallSettings({ api, accountId }: { api: DesktopApi; accountId: string }) {
  const text = useDesktopText();
  const headingId = useId();
  const mounted = useRef(true);
  const seq = useRef(0);
  const [settings, setSettings] = useState<AgentLineCallSettingsDto | null>(null);
  const [busy, setBusy] = useState(false);
  /** The text in the greeting field; null while the field shows the stored greeting. */
  const [greetingDraft, setGreetingDraft] = useState<string | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const available = typeof api.agentLineCallGetSettings === 'function';
  /** The account that the page shows now. A result of another account is dropped. */
  const accountRef = useRef(accountId);
  accountRef.current = accountId;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(async (): Promise<void> => {
    if (!accountId || typeof api.agentLineCallGetSettings !== 'function') return;
    const mine = ++seq.current;
    try {
      const result = settingsOf(await api.agentLineCallGetSettings(accountId), 'agentLineCallGetSettings');
      if (!mounted.current || mine !== seq.current || accountRef.current !== accountId) return;
      if (result.ok) { setSettings(result.value); setMessage(null); } else setMessage({ error: true, text: text('agentCallLoadFailed', { arg0: result.code }) });
    } catch { if (mounted.current && mine === seq.current && accountRef.current === accountId) setMessage({ error: true, text: text('agentCallLoadFailed', { arg0: 'read_failed' }) }); }
  }, [api, accountId, text]);
  useEffect(() => { setSettings(null); setBusy(false); setGreetingDraft(null); setMessage(null); void load(); }, [load]);
  // While the call service starts, read again after a short time until the start ends.
  const starting = settings?.starting === true;
  useEffect(() => {
    if (!starting) return undefined;
    const timer = setTimeout(() => { void load(); }, 1000);
    return () => { clearTimeout(timer); };
  }, [starting, settings, load]);

  const write = async (type: Exclude<SettingsType, 'agentLineCallGetSettings'>, send: () => Promise<IpcResult>): Promise<void> => {
    if (busy) return;
    const requested = accountId;
    setBusy(true); setMessage(null);
    let failed: string | null = null;
    try {
      const result = settingsOf(await send(), type);
      // The account changed while the request ran: the result belongs to another account. Drop it and keep the sequence.
      if (!mounted.current || accountRef.current !== requested) return;
      if (result.ok) { ++seq.current; setSettings(result.value); if (type === 'agentLineCallSetGreeting') setGreetingDraft(null); } else failed = result.code;
    } catch { failed = 'write_failed'; }
    if (!mounted.current || accountRef.current !== requested) return;
    setBusy(false);
    if (failed !== null) { setMessage({ error: true, text: text('agentCallWriteFailed', { arg0: failed }) }); await load(); }
  };

  if (!available) return null;
  const greetingValue = greetingDraft ?? settings?.greeting ?? '';
  const greetingChanged = settings !== null && greetingValue.trim() !== settings.greeting;
  return <section className="panel perm-settings olc-call" aria-labelledby={headingId} aria-busy={busy}>
    <h2 className="perm-card-title" id={headingId}>{text('agentCallHeading')}</h2>
    {message && <div className={message.error ? 'error-banner' : 'inline-notice'} role={message.error ? 'alert' : 'status'}>{message.text}
      {message.error && settings === null && <button type="button" onClick={() => { void load(); }}>{text('retry')}</button>}</div>}
    {!accountId ? <p className="muted">{text('agentCallNoAccount')}</p> : <>
      <div className="olc-call-head">
        <div className="olc-call-switch">
        <label className="olc-check"><input type="checkbox" checked={settings?.enabled === true} disabled={settings === null || busy}
          onChange={(event) => { const next = event.target.checked; void write('agentLineCallSetEnabled', () => api.agentLineCallSetEnabled!(accountId, next)); }} />
          <span>{text('agentCallEnabledLabel')}</span></label>
        <small>{text('agentCallEnabledHelp')}</small>
        </div>
      {settings !== null && settings.enabled && !settings.running && settings.starting && <div className="inline-notice" role="status">{text('agentCallStarting')}</div>}
      {settings !== null && settings.enabled && !settings.running && !settings.starting && <div className="error-banner" role="alert">
        {text('agentCallNotRunning', { arg0: settings.applyError ?? 'agent_line_call_unavailable' })}
        <button type="button" disabled={busy} onClick={() => { void write('agentLineCallSetEnabled', () => api.agentLineCallSetEnabled!(accountId, true)); }}>{text('retry')}</button></div>}
      <p className="muted">{text('agentCallAnswerFollowsWhitelist')}</p>
      <label className="field olc-field">{text('agentCallGreetingLabel')}
        <input type="text" maxLength={200} value={greetingValue} disabled={settings === null || busy}
          onChange={(event) => { setGreetingDraft(event.target.value); }} />
        <small>{text('agentCallGreetingHelp')}</small>
      </label>
      <div><button type="button" disabled={settings === null || busy || !greetingChanged}
        onClick={() => { const next = greetingValue.trim(); void write('agentLineCallSetGreeting', () => api.agentLineCallSetGreeting!(accountId, next)); }}>{text('agentCallGreetingSave')}</button></div>
      </div>
    </>}
  </section>;
}
