import React, { useEffect, useState } from 'react';
import {
  HERMES_TOOLSET_LIMIT,
  type HermesToolPolicyInvalidReason, type UserToolPolicyEntry,
} from '@line-agent/contracts';
import type { DesktopApi } from '../../preload/api.js';
import { ToolsetPicker } from '../components/ToolsetPicker.js';
import { useDesktopText, useLocaleFormatters, useSafeErrorText } from '../desktop-i18n.js';

/** The editable draft of a row: the stored list verbatim when it is a string array (names outside the catalog stay visible), [] otherwise. */
function rowDraft(entry: UserToolPolicyEntry): string[] {
  const toolsets = entry.toolsets;
  if (!Array.isArray(toolsets) || !toolsets.every((item) => typeof item === 'string')) return [];
  return [...toolsets];
}

/** The codes of a rejected save map to the fixed fallback reason of the same shape as an unusable stored row (the Hermes card uses the same mapping). */
function rejectedReason(error: unknown): HermesToolPolicyInvalidReason | null {
  const code = error instanceof Error ? error.name : '';
  if (code === 'HERMES_TOOL_POLICY_INVALID_SHAPE') return 'shape';
  if (code === 'HERMES_TOOL_POLICY_INVALID_EMPTY') return 'empty';
  if (code === 'HERMES_TOOL_POLICY_INVALID_LIMIT') return 'limit';
  if (code === 'HERMES_TOOL_POLICY_INVALID_NAME') return 'name';
  return null;
}

/** Settings > 助理 > 用戶權限: the per-user Hermes tool whitelist registry (stage 7b). Each row edits one user's list; removing a row drops it and the next dispatch recreates the default profile. */
export function UserToolPolicySettings({ api }: { api: DesktopApi }) {
  const desktopText = useDesktopText();
  const safeErrorText = useSafeErrorText();
  const { formatDate } = useLocaleFormatters();
  const [entries, setEntries] = useState<UserToolPolicyEntry[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string[]>>({});
  const [loaded, setLoaded] = useState(false);
  const [busyMid, setBusyMid] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (typeof api.listUserToolPolicies !== 'function') return;
    let live = true;
    void api.listUserToolPolicies().then((rows) => {
      if (!live) return;
      setEntries(rows);
      setDrafts(Object.fromEntries(rows.map((row) => [row.mid, rowDraft(row)])));
      setLoaded(true);
    }).catch((error: unknown) => { if (live) setMessage(safeErrorText(error, desktopText('userToolPolicyLoadFailed'))); });
    return () => { live = false; };
  }, [api, desktopText, safeErrorText]);

  if (typeof api.listUserToolPolicies !== 'function' || typeof api.setUserToolPolicyForUser !== 'function' || typeof api.deleteUserToolPolicyForUser !== 'function') return null;

  const reasonLabel = (reason: HermesToolPolicyInvalidReason): string => {
    if (reason === 'shape') return desktopText('hermesToolPolicyReasonShape');
    if (reason === 'empty') return desktopText('hermesToolPolicyReasonEmpty');
    if (reason === 'limit') return desktopText('hermesToolPolicyReasonLimit', { arg0: HERMES_TOOLSET_LIMIT });
    return desktopText('hermesToolPolicyReasonName');
  };

  async function save(mid: string) {
    if (busyMid) return;
    const toolsets = [...(drafts[mid] ?? [])];
    setBusyMid(mid); setMessage('');
    try {
      await api.setUserToolPolicyForUser(mid, toolsets);
      setEntries((current) => current?.map((entry) => entry.mid === mid ? { ...entry, toolsets: [...toolsets], invalid: undefined } : entry) ?? null);
      setDrafts((current) => ({ ...current, [mid]: [...toolsets] }));
      setMessage(desktopText('userToolPolicySaved', { arg0: mid }));
    } catch (error) {
      const reason = rejectedReason(error);
      setMessage(reason
        ? desktopText('userToolPolicySaveRejected', { arg0: mid, arg1: reasonLabel(reason) })
        : safeErrorText(error, desktopText('userToolPolicySaveFailed')));
    } finally { setBusyMid(null); }
  }

  async function remove(mid: string) {
    if (busyMid) return;
    setBusyMid(mid); setMessage('');
    try {
      await api.deleteUserToolPolicyForUser(mid);
      setEntries((current) => current?.filter((entry) => entry.mid !== mid) ?? null);
      setDrafts((current) => { const next = { ...current }; delete next[mid]; return next; });
      setMessage(desktopText('userToolPolicyDeleted', { arg0: mid }));
    } catch (error) {
      setMessage(safeErrorText(error, desktopText('userToolPolicySaveFailed')));
    } finally { setBusyMid(null); }
  }

  return <section className="panel user-tool-policy-settings" aria-labelledby="user-tool-policy-title">
    <div className="panel-top"><div><h2 id="user-tool-policy-title">{desktopText('userToolPolicyTitle')}</h2><p>{desktopText('userToolPolicyHint')}</p></div></div>
    {loaded && entries && entries.length === 0 && <p role="status">{desktopText('userToolPolicyEmpty')}</p>}
    {entries?.map((entry) => <div className="user-tool-policy-row" key={entry.mid}>
      <div className="user-tool-policy-row-head">
        <strong>{entry.displayName ?? entry.mid}</strong>
        <code className="user-tool-policy-mid">{entry.mid}</code>
        <span className="muted">{desktopText('userToolPolicyLastActive')}: <time dateTime={entry.updatedAt}>{formatDate(new Date(entry.updatedAt))}</time></span>
      </div>
      <div className="user-tool-policy-row-body">
        <span className="muted">{desktopText('userToolPolicyWhitelist')}</span>
        <ToolsetPicker value={drafts[entry.mid] ?? []} disabled={busyMid !== null || !loaded}
          ariaLabel={desktopText('userToolPolicyInputAria')}
          noneLabel={desktopText('userToolPolicyPickerNone')}
          countLabel={(count) => desktopText('userToolPolicyPickerCount', { arg0: count })}
          removeLabel={(name) => desktopText('userToolPolicyChipRemove', { arg0: name })}
          onChange={(next) => { setDrafts((current) => ({ ...current, [entry.mid]: next })); setMessage(''); }} />
        <button aria-label={desktopText('userToolPolicySaveForUser', { arg0: entry.mid })} disabled={busyMid !== null || !loaded} onClick={() => void save(entry.mid)}>{desktopText('save')}</button>
        <button aria-label={desktopText('userToolPolicyDeleteForUser', { arg0: entry.mid })} disabled={busyMid !== null || !loaded} onClick={() => void remove(entry.mid)}>{desktopText('delete')}</button>
      </div>
      {entry.invalid && <small role="alert">{desktopText('userToolPolicyInvalidStored', { arg0: reasonLabel(entry.invalid) })}</small>}
    </div>)}
    {message && <p role="status">{message}</p>}
  </section>;
}