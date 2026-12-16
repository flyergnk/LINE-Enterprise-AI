import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { OFFICIAL_LINE_VOICE_CALL_AGENT_MODELS, OFFICIAL_LINE_VOICE_LOCAL_MODELS, OFFICIAL_LINE_VOICE_OPENAI_MODELS, OFFICIAL_LINE_VOICE_ROUTES, OFFICIAL_LINE_VOICE_WHISPER_BACKENDS } from '@line-agent/contracts';
import type { IpcResult, OfficialLineVoiceDownloadDto, OfficialLineVoiceItem, OfficialLineVoiceSettingName, OfficialLineVoiceSettingsViewDto } from '@line-agent/contracts';
import type { DesktopApi } from '../../preload/api.js';
import type { OfficialLineCopyKey } from '../../desktop-official-line-copy.js';

type Text = (key: OfficialLineCopyKey, values?: Record<string, unknown>) => string;
type Failure = { code: string; message: string };
type Typed<K extends IpcResult['type']> = { ok: true; value: Extract<IpcResult, { type: K }> } | ({ ok: false } & Failure);

/** An IPC result of the expected type, or the real code of the failure. */
function expectType<K extends IpcResult['type']>(result: IpcResult, type: K): Typed<K> {
  if (result.type === type) return { ok: true, value: result as Extract<IpcResult, { type: K }> };
  if (result.type === 'error') return { ok: false, code: result.code, message: result.message };
  return { ok: false, code: 'unexpected_response', message: 'unexpected_response' };
}
const failureCode = (failure: Failure): string => failure.message || failure.code;

/** The page asks for the download state each second while a download runs. */
const DOWNLOAD_POLL_MS = 1000;
const POLL_FAILURE_LIMIT = 3;
const BYTES_PER_MB = 1024 * 1024;
const CANCELLED_CODE = 'voice_download_cancelled';
/** A playback device name of a virtual audio cable (VB-CABLE). The playback side is named "CABLE Input". */
const CABLE_DEVICE_PATTERN = /CABLE Input|VB-Audio/i;
const CABLE_INPUT_PATTERN = /CABLE Input/i;
const ITEM_TEXT: Record<OfficialLineVoiceItem, OfficialLineCopyKey> = {
  program: 'voiceItemProgram', 'program-cuda': 'voiceItemProgramCuda', small: 'voiceItemSmall', medium: 'voiceItemMedium', 'large-v3-turbo': 'voiceItemLargeV3Turbo',
};
const ROUTE_TEXT = { off: 'voiceRouteOff', openai: 'voiceRouteOpenai', local: 'voiceRouteLocal' } as const satisfies Record<typeof OFFICIAL_LINE_VOICE_ROUTES[number], OfficialLineCopyKey>;

type View = OfficialLineVoiceSettingsViewDto;
type Message = { error: boolean; text: string };

/**
 * The voice service block of the call section (docs/architecture/official-line-call-voice.md, 設定): the route, the answer delay, the output device
 * with its test, the OpenAI key and model, and the local route (downloads, model, synthesis voice). It shows nothing when the build has no voice service.
 * The key goes to the main process only: the input is cleared after each save and the page never holds a key that was saved.
 */
export function VoiceSection({ api, text }: { api: DesktopApi; text: Text }) {
  const headingId = useId();
  const mounted = useRef(true);
  const [view, setView] = useState<View | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [delayInput, setDelayInput] = useState('');
  /** Counts the loads that worked: a new count restarts a poll that stopped after failed reads. */
  const [pollRun, setPollRun] = useState(0);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    if (typeof api.officialLineControlGetVoiceSettings !== 'function') { setUnavailable(true); return; }
    try {
      const result = expectType(await api.officialLineControlGetVoiceSettings(), 'officialLineControlGetVoiceSettings');
      if (!mounted.current) return;
      if (result.ok) {
        const { type: _type, requestId: _requestId, ok: _ok, ...rest } = result.value;
        setView(rest); setDelayInput(String(Math.round(rest.answerDelayMs / 1000))); setReadError(null); setPollRun((count) => count + 1);
      } else if (result.code === 'official_line_ui_voice_unavailable') setUnavailable(true);
      else setReadError(failureCode(result));
    } catch { if (mounted.current) setReadError('official_line_ui_read_failed'); }
  }, [api]);
  useEffect(() => { void load(); }, [load]);

  // Poll the download state while an item downloads or checks. One request at a time (the next one starts after the answer), and after
  // 3 failed reads in a row the poll stops and the error banner (with the retry button) shows. A successful load starts the poll again.
  const polling = view?.downloads.some((item) => item.status === 'downloading' || item.status === 'checking') === true;
  useEffect(() => {
    if (!polling || typeof api.officialLineControlGetVoiceDownloads !== 'function') return undefined;
    let cancelled = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async (): Promise<void> => {
      let lastCode = 'official_line_ui_read_failed';
      try {
        const result = expectType(await api.officialLineControlGetVoiceDownloads!(), 'officialLineControlGetVoiceDownloads');
        if (cancelled || !mounted.current) return;
        if (result.ok) { failures = 0; setView((current) => (current ? { ...current, downloads: result.value.downloads } : current)); } else { failures += 1; lastCode = failureCode(result); }
      } catch { failures += 1; }
      if (cancelled || !mounted.current) return;
      if (failures >= POLL_FAILURE_LIMIT) { setReadError(lastCode); return; }
      timer = setTimeout(() => { void tick(); }, DOWNLOAD_POLL_MS);
    };
    timer = setTimeout(() => { void tick(); }, DOWNLOAD_POLL_MS);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [api, polling, pollRun]);

  const fail = (failure: Failure): void => setMessage({ error: true, text: text('callFailed', { arg0: failureCode(failure) }) });
  const failCode = (code: string): void => setMessage({ error: true, text: text('callFailed', { arg0: code }) });

  const setSetting = async (name: OfficialLineVoiceSettingName, value: string | number): Promise<void> => {
    if (busy || typeof api.officialLineControlSetVoiceSetting !== 'function') return;
    setBusy(true); setMessage(null);
    try {
      const result = expectType(await api.officialLineControlSetVoiceSetting({ name, value }), 'officialLineControlSetVoiceSetting');
      if (!mounted.current) return;
      if (result.ok) {
        const { route, answerDelayMs, outputDevice, openaiModel, localModel, ttsVoice, whisperBackend, callAgentModel } = result.value;
        setView((current) => (current ? { ...current, route, answerDelayMs, outputDevice, openaiModel, localModel, ttsVoice, whisperBackend, callAgentModel } : current));
        setDelayInput(String(Math.round(answerDelayMs / 1000)));
      } else {
        if (result.code === 'official_line_ui_voice_output_is_capture') setMessage({ error: true, text: text('voiceOutputIsCapture') }); else fail(result);
        void load();
      }
    } catch { if (mounted.current) failCode('official_line_ui_write_failed'); }
    if (mounted.current) setBusy(false);
  };

  const commitDelay = (): void => {
    if (!view) return;
    const seconds = Number(delayInput);
    if (delayInput.trim() === '' || !Number.isInteger(seconds) || seconds < 0 || seconds > 30) { setDelayInput(String(Math.round(view.answerDelayMs / 1000))); return; }
    if (seconds * 1000 !== view.answerDelayMs) void setSetting('answerDelayMs', seconds * 1000);
  };

  const saveKey = async (): Promise<void> => {
    if (busy || keyInput === '' || typeof api.officialLineControlSaveVoiceKey !== 'function') return;
    const key = keyInput;
    setKeyInput('');
    setBusy(true); setMessage(null);
    try {
      const result = expectType(await api.officialLineControlSaveVoiceKey(key), 'officialLineControlSaveVoiceKey');
      if (!mounted.current) return;
      if (result.ok) setView((current) => (current ? { ...current, hasKey: result.value.hasKey } : current));
      else if (result.code === 'official_line_ui_invalid_input') setMessage({ error: true, text: text('voiceKeyInvalid') });
      else fail(result);
    } catch { if (mounted.current) failCode('official_line_ui_write_failed'); }
    if (mounted.current) setBusy(false);
  };

  const clearKey = async (): Promise<void> => {
    if (busy || typeof api.officialLineControlClearVoiceKey !== 'function') return;
    setBusy(true); setMessage(null);
    try {
      const result = expectType(await api.officialLineControlClearVoiceKey(), 'officialLineControlClearVoiceKey');
      if (!mounted.current) return;
      if (result.ok) setView((current) => (current ? { ...current, hasKey: result.value.hasKey } : current)); else fail(result);
    } catch { if (mounted.current) failCode('official_line_ui_write_failed'); }
    if (mounted.current) setBusy(false);
  };

  const downloadAction = async (item: OfficialLineVoiceItem, action: 'start' | 'cancel' | 'remove'): Promise<void> => {
    if (busy) return;
    setBusy(true); setMessage(null);
    try {
      const result = action === 'start' && typeof api.officialLineControlStartVoiceDownload === 'function'
        ? expectType(await api.officialLineControlStartVoiceDownload(item), 'officialLineControlStartVoiceDownload')
        : action === 'cancel' && typeof api.officialLineControlCancelVoiceDownload === 'function'
          ? expectType(await api.officialLineControlCancelVoiceDownload(item), 'officialLineControlCancelVoiceDownload')
          : action === 'remove' && typeof api.officialLineControlRemoveVoiceDownload === 'function'
            ? expectType(await api.officialLineControlRemoveVoiceDownload(item), 'officialLineControlRemoveVoiceDownload')
            : null;
      if (!mounted.current) return;
      if (result === null) failCode('official_line_ui_voice_unavailable');
      else if (result.ok) setView((current) => (current ? { ...current, downloads: result.value.downloads } : current));
      else fail(result);
    } catch { if (mounted.current) failCode('official_line_ui_write_failed'); }
    if (mounted.current) setBusy(false);
  };

  const play = async (kind: 'test' | 'listen'): Promise<void> => {
    if (playing) return;
    const call = kind === 'test' ? api.officialLineControlPlayVoiceTest : api.officialLineControlListenVoice;
    if (typeof call !== 'function') return;
    setPlaying(true);
    setMessage({ error: false, text: text('voicePlaying') });
    try {
      const result = kind === 'test' ? expectType(await api.officialLineControlPlayVoiceTest!(), 'officialLineControlPlayVoiceTest')
        : expectType(await api.officialLineControlListenVoice!(), 'officialLineControlListenVoice');
      if (!mounted.current) return;
      if (!result.ok) setMessage({ error: true, text: text('voicePlayFailed', { arg0: failureCode(result) }) });
      else if (!result.value.play.ok) setMessage({ error: true, text: text('voicePlayFailed', { arg0: result.value.play.code }) });
      else setMessage({ error: false, text: text('voicePlayOk') });
    } catch { if (mounted.current) setMessage({ error: true, text: text('voicePlayFailed', { arg0: 'media_failed' }) }); }
    if (mounted.current) setPlaying(false);
  };

  // Virtual cable help. It runs only when the list is read, the setting is empty, and a CABLE Input device exists. It runs once per page.
  const autoCableDone = useRef(false);
  const autoCableId = view !== null && view.outputDevice === null ? view.devices?.find((device) => CABLE_INPUT_PATTERN.test(device.name))?.id ?? null : null;
  useEffect(() => {
    if (autoCableId === null || autoCableDone.current || busy) return;
    autoCableDone.current = true;
    void setSetting('outputDevice', autoCableId);
    // setSetting is a new function at each render; the ref guards the single run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCableId, busy]);

  if (unavailable) return null;
  if (view === null) {
    return <section className="olc-voice" aria-labelledby={headingId}>
      <h4 id={headingId}>{text('voiceHeading')}</h4>
      {readError === null ? <p className="muted" role="status">{text('voiceLoading')}</p>
        : <div className="error-banner" role="alert">{text('callFailed', { arg0: readError })}<button type="button" onClick={() => { void load(); }}>{text('retry')}</button></div>}
    </section>;
  }

  const outputMissing = view.outputDevice !== null && view.devices !== null && !view.devices.some((device) => device.id === view.outputDevice);
  // The stored output device that the select cannot list: not in the list (no device list), the capture device, or gone.
  const outputUnlisted = view.outputDevice !== null && (view.devices === null || outputMissing);
  const unlistedText = view.devices === null ? text('voiceOutputNotListed') : view.outputIsCapture ? text('voiceOutputSameAsCapture') : text('voiceOutputMissing');
  const stateOf = (item: OfficialLineVoiceDownloadDto): string => {
    if (item.status === 'present') return text('voiceStatePresent');
    if (item.status === 'checking') return text('voiceStateChecking');
    if (item.status === 'downloading') return text('voiceStateDownloading', { arg0: String(item.totalBytes > 0 ? Math.min(100, Math.floor(item.receivedBytes * 100 / item.totalBytes)) : 0) });
    if (item.status === 'failed' && item.code !== CANCELLED_CODE) return text('voiceStateFailed', { arg0: item.code ?? 'voice_download_failed' });
    return text('voiceStateAbsent');
  };
  const selectedModel = view.downloads.find((item) => item.item === view.localModel);
  const gpuUsable = view.gpu.nvidia && view.gpu.driverOk;
  const cuda = view.downloads.find((item) => item.item === 'program-cuda');
  const cpuProgramPresent = view.downloads.find((item) => item.item === 'program')?.status === 'present';
  const programReady = cpuProgramPresent || (gpuUsable && view.whisperBackend === 'gpu' && cuda?.status === 'present');
  // The GPU program row shows only on a computer with an NVIDIA GPU and a driver for CUDA 12.4.
  const listedDownloads = view.downloads.filter((item) => item.item !== 'program-cuda' || gpuUsable);
  const voiceNames = view.voices?.map((voice) => voice.name) ?? [];
  const ttsMissing = view.ttsVoice !== 'default' && !voiceNames.includes(view.ttsVoice);
  const controls = busy || playing;
  // Devices with the same name get " (2)", " (3)" in list order. Only the shown text changes; the option value stays the device id.
  const nameSeen = new Map<string, number>();
  const deviceLabels = new Map<string, string>();
  for (const device of view.devices ?? []) {
    const count = (nameSeen.get(device.name) ?? 0) + 1;
    nameSeen.set(device.name, count);
    deviceLabels.set(device.id, count > 1 ? `${device.name} (${count})` : device.name);
  }
  const cableMissing = view.devices !== null && !view.devices.some((device) => CABLE_DEVICE_PATTERN.test(device.name));

  return <section className="olc-voice" aria-labelledby={headingId}>
    <h4 id={headingId}>{text('voiceHeading')}</h4>
    {readError !== null && <div className="error-banner" role="alert">{text('callFailed', { arg0: readError })}
      <button type="button" onClick={() => { void load(); }}>{text('retry')}</button></div>}
    {view.notReady !== null && <p className="muted" role="status">{view.notReady === 'voice_output_device_invalid' ? text('voiceNotReadyOutput')
      : view.notReady === 'media_device_unavailable' ? text('voiceNotReadyMedia') : text('voiceNotReadyOther', { arg0: view.notReady })}</p>}
    {message && <div className={message.error ? 'error-banner' : 'muted'} role={message.error ? 'alert' : 'status'}>{message.text}</div>}
    <div role="radiogroup" aria-label={text('voiceRouteLabel')} className="olc-radio-row">
      {OFFICIAL_LINE_VOICE_ROUTES.map((route) => <label key={route} className="olc-check">
        <input type="radio" name="olc-voice-route" value={route} checked={view.route === route} disabled={busy}
          onChange={() => { if (view.route !== route) void setSetting('route', route); }} /><span>{text(ROUTE_TEXT[route])}</span>
      </label>)}
    </div>
    <div className="olc-top-row">
      <label className="field olc-field">{text('voiceAnswerDelay')}
        <input type="number" min={0} max={30} step={1} value={delayInput} disabled={busy}
          onChange={(event) => { setDelayInput(event.target.value); }} onBlur={commitDelay}
          onKeyDown={(event) => { if (event.key === 'Enter') commitDelay(); }} />
      </label>
      <label className="field olc-field">{text('voiceOutputDevice')}
        <select value={view.outputDevice ?? ''} disabled={view.devices === null || controls}
          onChange={(event) => { if (event.target.value !== '' && event.target.value !== view.outputDevice) void setSetting('outputDevice', event.target.value); }}>
          {(view.outputDevice === null || outputUnlisted) && <option value={view.outputDevice ?? ''}>{view.outputDevice === null ? text('voiceOutputNone') : unlistedText}</option>}
          {view.devices?.map((device) => <option key={device.id} value={device.id}>{deviceLabels.get(device.id) ?? device.name}{device.isDefault ? ` ${text('mediaIsDefault')}` : ''}</option>)}
        </select>
      </label>
      <button type="button" disabled={view.outputDevice === null || outputMissing || view.outputIsCapture || controls} onClick={() => { void play('test'); }}>{text('voicePlayTest')}</button>
    </div>
    {view.devices === null && <small className="muted">{text('voiceDeviceListFailed')}</small>}
    <p className="muted">{text('voiceOutputWarning')}</p>
    {cableMissing && <p className="muted">{text('voiceCableMissing')}</p>}

    {view.route === 'openai' && <div className="olc-voice-part">
      <div className="olc-top-row olc-key-row">
        <span>{text('voiceKeyLabel')}: <strong>{text(view.hasKey ? 'voiceKeySet' : 'voiceKeyUnset')}</strong></span>
        <input className="olc-key-input" type="password" autoComplete="off" spellCheck={false} value={keyInput} disabled={busy}
          placeholder={text('voiceKeyInput')} aria-label={text('voiceKeyInput')}
          onChange={(event) => { setKeyInput(event.target.value); }} onKeyDown={(event) => { if (event.key === 'Enter') void saveKey(); }} />
        <button type="button" disabled={keyInput === '' || controls} onClick={() => { void saveKey(); }}>{text('voiceKeySave')}</button>
        <button type="button" disabled={!view.hasKey || controls} onClick={() => { void clearKey(); }}>{text('voiceKeyClear')}</button>
      </div>
      <label className="field olc-field">{text('voiceOpenaiModel')}
        <select value={view.openaiModel} disabled={controls} onChange={(event) => { void setSetting('openaiModel', event.target.value); }}>
          {OFFICIAL_LINE_VOICE_OPENAI_MODELS.map((model) => <option key={model} value={model}>{model}</option>)}
        </select>
      </label>
    </div>}

    {view.route === 'local' && <div className="olc-voice-part">
      <h5>{text('voiceLocalHeading')}</h5>
      <div className="olc-table-scroll">
        <table className="olc-table">
          <tbody>
            {listedDownloads.map((item) => <tr key={item.item}>
              <td>{text(ITEM_TEXT[item.item])}</td>
              <td className="olc-number">{text('voiceSizeMb', { arg0: String(Math.round(item.totalBytes / BYTES_PER_MB)) })}</td>
              <td>{stateOf(item)}</td>
              <td className="olc-pending-actions">
                {(item.status === 'absent' || item.status === 'failed') && <button type="button" disabled={busy} onClick={() => { void downloadAction(item.item, 'start'); }}>{text('voiceDownload')}</button>}
                {item.status === 'downloading' && <button type="button" disabled={busy} onClick={() => { void downloadAction(item.item, 'cancel'); }}>{text('voiceCancel')}</button>}
                {(item.status === 'present' || (item.status === 'failed' && item.code !== CANCELLED_CODE)) && <button type="button" disabled={busy} onClick={() => { void downloadAction(item.item, 'remove'); }}>{text('voiceRemove')}</button>}
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>
      {view.gpu.nvidia && <div className="olc-voice-part">
        <p className="muted">{text('voiceGpuFound', { arg0: view.gpu.name ?? 'NVIDIA', arg1: view.gpu.driver ?? '' })}</p>
        {!view.gpu.driverOk && <p className="muted">{text('voiceGpuDriverOld')}</p>}
        {gpuUsable && <>
          <div role="radiogroup" aria-label={text('voiceWhisperBackend')} className="olc-radio-row">
            <span>{text('voiceWhisperBackend')}</span>
            {OFFICIAL_LINE_VOICE_WHISPER_BACKENDS.map((backend) => <label key={backend} className="olc-check">
              <input type="radio" name="olc-voice-backend" value={backend} checked={view.whisperBackend === backend} disabled={controls}
                onChange={() => { if (view.whisperBackend !== backend) void setSetting('whisperBackend', backend); }} />
              <span>{text(backend === 'gpu' ? 'voiceBackendGpu' : 'voiceBackendCpu')}</span>
            </label>)}
          </div>
          {cuda?.status !== 'present' && <p className="muted">{text('voiceGpuDownloadHint', { arg0: String(Math.round((cuda?.totalBytes ?? 0) / BYTES_PER_MB)) })}</p>}
        </>}
      </div>}
      <label className="field olc-field">{text('voiceLocalModel')}
        <select value={view.localModel} disabled={controls} onChange={(event) => { void setSetting('localModel', event.target.value); }}>
          {OFFICIAL_LINE_VOICE_LOCAL_MODELS.map((model) => <option key={model} value={model}>{model}</option>)}
        </select>
      </label>
      {(selectedModel?.status !== 'present' || !programReady)
        && <div className="error-banner" role="alert">{text('voiceLocalModelMissing')}</div>}
      <div className="olc-top-row">
        <label className="field olc-field">{text('voiceTtsVoice')}
          <select value={view.ttsVoice} disabled={controls} onChange={(event) => { void setSetting('ttsVoice', event.target.value); }}>
            <option value="default">{text('voiceTtsDefault')}</option>
            {ttsMissing && <option value={view.ttsVoice}>{view.ttsVoice}</option>}
            {view.voices?.map((voice) => <option key={voice.name} value={voice.name}>{voice.name}{voice.culture ? ` (${voice.culture})` : ''}</option>)}
          </select>
        </label>
        <button type="button" disabled={controls} onClick={() => { void play('listen'); }}>{text('voiceListen')}</button>
      </div>
      {view.voices === null && <small className="muted">{text('voiceVoiceListFailed')}</small>}
      <label className="field olc-field olc-model-select">{text('voiceCallModel')}
        <select value={view.callAgentModel} disabled={controls} onChange={(event) => { void setSetting('callAgentModel', event.target.value); }}>
          {OFFICIAL_LINE_VOICE_CALL_AGENT_MODELS.map((model) => <option key={model} value={model}>{model === 'default' ? text('voiceCallModelDefault') : model}</option>)}
        </select>
        <small className="muted">{text('voiceCallModelHelp')}</small>
      </label>
    </div>}
  </section>;
}
