import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentProvider, ProviderModelOption } from '@line-agent/contracts';
import type { DesktopApi } from '../preload/api.js';

export interface ProviderModelsState {
  /** The model list of the provider; null until the first read ends or after a failure. */
  models: ProviderModelOption[] | null;
  /** The error code of the last read (`model_list_unavailable`, `model_list_timeout`, `model_list_bad_output`), else null. */
  error: string | null;
  loading: boolean;
  /** Reads the list again (the main process reads the source again). */
  reload: () => void;
}

/**
 * The models of one provider through the `agentProviderModels` request. The first read uses the cache of the main process.
 * A change of `refreshSignal` (any number that differs from the last one) reads the list again. A failed read gives only the code.
 */
export function useProviderModels(api: DesktopApi, provider: AgentProvider, refreshSignal = 0): ProviderModelsState {
  const [state, setState] = useState<{ models: ProviderModelOption[] | null; error: string | null; loading: boolean }>({ models: null, error: null, loading: true });
  const sequence = useRef(0);
  const firstSignal = useRef(refreshSignal);
  const load = useCallback((refresh: boolean) => {
    const own = ++sequence.current;
    if (typeof api.agentProviderModels !== 'function') { setState({ models: null, error: 'model_list_unavailable', loading: false }); return; }
    setState((current) => ({ ...current, error: null, loading: true }));
    api.agentProviderModels(provider, refresh).then((result) => {
      if (own !== sequence.current) return;
      if (result.ok && result.type === 'agentProviderModels') setState({ models: result.models, error: null, loading: false });
      else setState({ models: null, error: !result.ok ? result.code : 'model_list_unavailable', loading: false });
    }, () => { if (own === sequence.current) setState({ models: null, error: 'model_list_unavailable', loading: false }); });
  }, [api, provider]);
  useEffect(() => { load(refreshSignal !== firstSignal.current); }, [load, refreshSignal]);
  return { ...state, reload: () => load(true) };
}
