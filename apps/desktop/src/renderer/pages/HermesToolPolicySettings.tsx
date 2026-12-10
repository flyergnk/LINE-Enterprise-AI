import React, { useEffect, useState } from 'react';
import {
  HERMES_DEFAULT_TOOLSETS, HERMES_TOOLSET_LIMIT,
  type HermesToolPolicyInvalidReason, type HermesToolPolicyView,
} from '@line-agent/contracts';
import type { DesktopApi } from '../../preload/api.js';
import { useDesktopText, useSafeErrorText } from '../desktop-i18n.js';

/** The stored row is the jsonb `{toolsets:[...]}`; returns the editable text when the row holds a string list, null otherwise. */
function storedText(stored: unknown): string | null {
  if (typeof stored !== 'object' || stored === null) return null;
  const toolsets = (stored as { toolsets?: unknown }).toolsets;
  if (!Array.isArray(toolsets) || !toolsets.every((item) => typeof item === 'string')) return null;
  return toolsets.join(', ');
}

/** The codes of a rejected save map to the fixed fallback reason of the same shape as an unusable stored row. */
function rejectedReason(error: unknown): HermesToolPolicyInvalidReason | null {
  const code = error instanceof Error ? error.name : '';
  if (code === 'HERMES_TOOL_POLICY_INVALID_SHAPE') return 'shape';
  if (code === 'HERMES_TOOL_POLICY_INVALID_EMPTY') return 'empty';
  if (code === 'HERMES_TOOL_POLICY_INVALID_LIMIT') return 'limit';
  if (code === 'HERMES_TOOL_POLICY_INVALID_NAME') return 'name';
  return null;
}

/** Settings > 助理: the Hermes tool whitelist row of app_settings, with the effective list, the stored row and the fallback reason. */
export function HermesToolPolicySettings({ api }: { api: DesktopApi }) {
  const desktopText = useDesktopText();
  const safeErrorText = useSafeErrorText();
  const [view, setView] = useState<HermesToolPolicyView | null>(null);
  const [draft, setDraft] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (typeof api.getHermesToolPolicy !== 'function') return;
    let live = true;
    void api.getHermesToolPolicy().then((policy) => {
      if (!live) return;
      setView(policy);
      setDraft(storedText(policy.stored) ?? '');
      setLoaded(true);
    }).catch((error: unknown) => { if (live) setMessage(safeErrorText(error, desktopText('hermesToolPolicyLoadFailed'))); });
    return () => { live = false; };
  }, [api, desktopText, safeErrorText]);

  if (typeof api.getHermesToolPolicy !== 'function' || typeof api.setHermesToolPolicy !== 'function') return null;

  const reasonLabel = (reason: HermesToolPolicyInvalidReason): string => {
    if (reason === 'shape') return desktopText('hermesToolPolicyReasonShape');
    if (reason === 'empty') return desktopText('hermesToolPolicyReasonEmpty');
    if (reason === 'limit') return desktopText('hermesToolPolicyReasonLimit', { arg0: HERMES_TOOLSET_LIMIT });
    return desktopText('hermesToolPolicyReasonName');
  };

  async function save() {
    if (busy) return;
    const toolsets = draft.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
    setBusy(true); setMessage('');
    try {
      const saved = await api.setHermesToolPolicy(toolsets);
      setView(saved);
      setDraft(toolsets.join(', '));
      setMessage(desktopText('hermesToolPolicySaved'));
    } catch (error) {
      const reason = rejectedReason(error);
      setMessage(reason
        ? desktopText('hermesToolPolicySaveRejected', { arg0: reasonLabel(reason) })
        : safeErrorText(error, desktopText('hermesToolPolicySaveFailed')));
    } finally { setBusy(false); }
  }

  return <section className="panel hermes-tool-policy-settings" aria-labelledby="hermes-tool-policy-title">
    <div className="panel-top"><div><h2 id="hermes-tool-policy-title">{desktopText('hermesToolPolicyTitle')}</h2><p>{desktopText('hermesToolPolicyHint')}</p></div>
      <div className="agent-basics-actions">
        <button disabled={busy || !loaded} onClick={() => { setDraft(HERMES_DEFAULT_TOOLSETS.join(', ')); setMessage(''); }}>{desktopText('hermesToolPolicyRestoreDefaults')}</button>
        <button className="primary" disabled={busy || !loaded} onClick={() => void save()}>{busy ? desktopText('saving') : desktopText('save')}</button>
      </div></div>
    {view && <div className="system-location-rows">
      <div className="system-location-row"><label>{desktopText('hermesToolPolicyEffectiveLabel')}</label><div className="system-location-field">
        <div className="hermes-toolset-chips">{view.effective.map((name) => <code className="hermes-toolset-chip" key={name}>{name}</code>)}</div>
      </div></div>
      <div className="system-location-row"><label>{desktopText('hermesToolPolicyStoredLabel')}</label><div className="system-location-field">
        {view.stored == null
          ? <span className="muted">{desktopText('hermesToolPolicyNoStoredRow')}</span>
          : <code className="hermes-tool-policy-stored">{JSON.stringify(view.stored)}</code>}
        {view.invalid && <small role="alert">{desktopText('hermesToolPolicyInvalidStored', { arg0: reasonLabel(view.invalid) })}</small>}
      </div></div>
    </div>}
    <div className="agent-setting-section hermes-tool-policy-input-row">
      <label htmlFor="hermes-tool-policy-input">{desktopText('hermesToolPolicyInputLabel')}</label>
      <div className="path-picker">
        <input id="hermes-tool-policy-input" value={draft} disabled={busy || !loaded}
          placeholder={desktopText('hermesToolPolicyInputPlaceholder')} onChange={(event) => { setDraft(event.target.value); setMessage(''); }} />
      </div>
    </div>
    {message && <p role="status">{message}</p>}
  </section>;
}