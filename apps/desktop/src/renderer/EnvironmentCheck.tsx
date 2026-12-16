import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../preload/api.js';
import type { EnvironmentCheckResult, EnvironmentItemId } from '../environment-check-protocol.js';
import { environmentTextFor, type EnvironmentCopyKey } from '../desktop-environment-copy.js';
import { useDesktopLocale } from './desktop-i18n.js';
import { AttentionDot, HeaderDialog } from './HeaderDialog.js';

const NAME_KEY: Record<EnvironmentItemId, EnvironmentCopyKey> = {
  chrome: 'chromeName', lineExtension: 'lineExtensionName', lineDesktop: 'lineDesktopName', virtualCable: 'virtualCableName', nodejs: 'nodejsName', git: 'gitName', claude: 'claudeName', codex: 'codexName', agy: 'agyName',
};
const PURPOSE_KEY: Record<EnvironmentItemId, EnvironmentCopyKey> = {
  chrome: 'chromePurpose', lineExtension: 'lineExtensionPurpose', lineDesktop: 'lineDesktopPurpose', virtualCable: 'virtualCablePurpose', nodejs: 'nodejsPurpose', git: 'gitPurpose', claude: 'claudePurpose', codex: 'codexPurpose', agy: 'agyPurpose',
};
const STATUS_KEY = { ok: 'statusOk', missing: 'statusMissing', unknown: 'statusUnknown' } as const satisfies Record<string, EnvironmentCopyKey>;

/** Check state from Main. The check runs once on mount, on 重新檢查, and when an install window closes. Stays inactive when the bridge is missing (older test doubles). */
export function useEnvironmentCheck(api: DesktopApi) {
  const [result, setResult] = useState<EnvironmentCheckResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [installRunning, setInstallRunning] = useState(false);
  /** The item whose install call has not returned yet (the VB-CABLE package download runs before the call returns). */
  const [installPending, setInstallPending] = useState<EnvironmentItemId | null>(null);
  const live = useRef(true);
  const refresh = useCallback(async () => {
    if (!api.getEnvironmentCheck) return;
    setInstallRunning(false);
    setBusy(true);
    try {
      const next = await api.getEnvironmentCheck();
      if (live.current) { setResult(next); setFailed(false); }
    } catch { if (live.current) setFailed(true); }
    finally { if (live.current) setBusy(false); }
  }, [api]);
  useEffect(() => {
    live.current = true;
    void refresh();
    const unsubscribe = api.onEnvironmentCheckChanged?.(() => { void refresh(); });
    return () => { live.current = false; unsubscribe?.(); };
  }, [api, refresh]);
  const install = useCallback((id: EnvironmentItemId) => {
    setInstallRunning(false);
    setInstallPending(id);
    void api.installEnvironmentItem?.(id).then((started) => { if (live.current && !started.started) setInstallRunning(true); }).catch(() => undefined)
      .finally(() => { if (live.current) setInstallPending(null); });
  }, [api]);
  return { result, busy, failed, installRunning, installPending, refresh, install, available: api.getEnvironmentCheck !== undefined, needsAttention: result?.items.some((item) => item.status === 'missing' && result.inactiveItems?.includes(item.id) !== true) === true };
}

export type EnvironmentCheckState = ReturnType<typeof useEnvironmentCheck>;

type EnvironmentTabId = 'line' | 'agent' | 'tools' | 'voice';
/** Tabs in display order. An item that is in no list goes to the last tab. */
const TABS: ReadonlyArray<{ id: EnvironmentTabId; label: EnvironmentCopyKey; items: readonly EnvironmentItemId[] }> = [
  { id: 'line', label: 'tabLine', items: ['chrome', 'lineExtension', 'lineDesktop'] },
  { id: 'agent', label: 'tabAgent', items: ['claude', 'codex', 'agy'] },
  { id: 'tools', label: 'tabTools', items: ['nodejs', 'git'] },
  { id: 'voice', label: 'tabVoice', items: ['virtualCable'] },
];
function tabOf(id: EnvironmentItemId): EnvironmentTabId {
  return TABS.find((tab) => tab.items.includes(id))?.id ?? TABS[TABS.length - 1]!.id;
}

/** Dialog opened from the Settings header. It checks again when it opens. */
export function EnvironmentCheckDialog({ check, onClose }: { check: EnvironmentCheckState; onClose: () => void }) {
  const locale = useDesktopLocale();
  const text = (key: EnvironmentCopyKey) => environmentTextFor(locale, key);
  const { refresh } = check;
  useEffect(() => { void refresh(); }, [refresh]);
  const nodeMissing = check.result?.items.find((item) => item.id === 'nodejs')?.status === 'missing';
  const result = check.result;
  const attentionTabs = new Set<EnvironmentTabId>(result?.items.filter((item) => item.status === 'missing' && result.inactiveItems?.includes(item.id) !== true).map((item) => tabOf(item.id)));
  // The tab is chosen once: from the first result, then only by the user.
  const [tab, setTab] = useState<EnvironmentTabId | null>(null);
  useEffect(() => {
    if (tab === null && result) setTab(TABS.find((entry) => attentionTabs.has(entry.id))?.id ?? TABS[0]!.id);
  }, [tab, result]);
  const activeTab = tab ?? TABS[0]!.id;
  return <HeaderDialog id="environment-check" title={text('title')} closeLabel={text('close')} className="environment-check-dialog" onClose={onClose}>
    <p className="muted header-dialog-intro">{text('intro')}</p>
    <div className="settings-tabs" role="tablist" aria-label={text('title')}>
      {TABS.map((entry) => <button key={entry.id} type="button" role="tab" aria-selected={activeTab === entry.id} className={`header-dialog-button${activeTab === entry.id ? ' active' : ''}`} onClick={() => setTab(entry.id)}>
        {text(entry.label)}{attentionTabs.has(entry.id) && <AttentionDot label={text('attention')} />}
      </button>)}
    </div>
    <div className="environment-check-body">
    <table className="environment-check-table">
      <thead><tr><th scope="col">{text('colItem')}</th><th scope="col">{text('colStatus')}</th><th scope="col">{text('colAction')}</th></tr></thead>
      <tbody>
        {check.result?.items.filter((item) => tabOf(item.id) === activeTab).map((item) => {
          const blocked = item.id === 'codex' && nodeMissing;
          return <tr key={item.id}>
            <td><div className="environment-check-name"><strong>{text(NAME_KEY[item.id])}</strong><span className="muted">{text(PURPOSE_KEY[item.id])}</span></div></td>
            <td><span className={`badge environment-check-status ${item.status}`}>{text(STATUS_KEY[item.status])}{item.status === 'ok' && item.version ? ` ${item.version}` : ''}</span></td>
            <td>{item.status === 'missing' && <div className="environment-check-action">
              <button type="button" disabled={blocked || check.installPending === item.id} onClick={() => check.install(item.id)}>{text('install')}</button>
              {blocked && <span className="muted">{text('needNode')}</span>}
            </div>}</td>
          </tr>;
        })}
      </tbody>
    </table>
    </div>
    {check.failed && <p role="alert">{text('checkFailed')}</p>}
    {check.installPending !== null && <p role="status">{text('installPreparing')}</p>}
    {check.installRunning && <p role="status">{text('installRunning')}</p>}
    <div className="modal-actions">
      <button type="button" disabled={check.busy} onClick={() => void check.refresh()}>{check.busy ? text('checking') : text('recheck')}</button>
    </div>
  </HeaderDialog>;
}
