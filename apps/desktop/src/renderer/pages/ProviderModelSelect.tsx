import React, { useEffect, useState } from 'react';
import type { AgentProvider, ProviderDefaultModels } from '@line-agent/contracts';
import type { DesktopApi } from '../../preload/api.js';
import { useDesktopText } from '../desktop-i18n.js';
import { useProviderModels } from '../useProviderModels.js';

/**
 * The default model of one provider (Settings > Agent). The options are 「預設」 and the model list of the provider.
 * A choice is saved at once to the app setting `provider_default_models`. `refreshSignal` (a counter of the recheck button) reads the list again.
 * A saved model that the list does not have stays in the select with a note.
 */
export function ProviderModelSelect({ api, provider, refreshSignal = 0, onStatus }: {
  api: DesktopApi;
  provider: AgentProvider;
  refreshSignal?: number;
  onStatus?: (message: string) => void;
}) {
  const desktopText = useDesktopText();
  const list = useProviderModels(api, provider, refreshSignal);
  const [saved, setSaved] = useState<string>('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    if (typeof api.getProviderDefaultModels !== 'function') return undefined;
    void api.getProviderDefaultModels().then((models) => { if (live) setSaved(models[provider] ?? ''); }, () => undefined);
    return () => { live = false; };
  }, [api, provider]);
  if (typeof api.getProviderDefaultModels !== 'function' || typeof api.setProviderDefaultModels !== 'function') return null;

  async function change(value: string) {
    if (busy) return;
    setBusy(true);
    try {
      // The other providers keep the values that are stored now: read before the write.
      const current = await api.getProviderDefaultModels!();
      const next: ProviderDefaultModels = { ...current, [provider]: value === '' ? null : value };
      const stored = await api.setProviderDefaultModels!(next);
      setSaved(stored[provider] ?? '');
    } catch {
      onStatus?.(desktopText('providerModelSaveFailed'));
    } finally { setBusy(false); }
  }

  const models = list.models ?? [];
  const label = desktopText('providerModelLabel');
  return <span className="provider-model-select">
    <label>{label}<select aria-label={`${providerName(provider)} ${label}`} value={saved} disabled={busy} onChange={(event) => void change(event.target.value)}>
      <option value="">{desktopText('providerModelDefault')}</option>
      {models.map((option) => <option key={option.id} value={option.id}>{option.name === option.id ? option.id : `${option.name} (${option.id})`}</option>)}
      {saved !== '' && !models.some((option) => option.id === saved) && <option value={saved}>{saved}{desktopText('providerModelNotInList')}</option>}
    </select></label>
    {list.error && <span className="muted" role="status">{desktopText('providerModelListFailed', { arg0: list.error })}</span>}
  </span>;
}

const providerName = (provider: AgentProvider): string => provider === 'agy' ? 'AGY' : provider === 'claude' ? 'Claude' : 'Codex';
