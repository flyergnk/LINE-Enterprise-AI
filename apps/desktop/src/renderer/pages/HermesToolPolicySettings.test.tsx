// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HermesToolPolicyView } from '@line-agent/contracts';
import type { DesktopApi } from '../../preload/api.js';
import { LocaleProvider, type LocaleState } from '../locale-context.js';
import { HermesToolPolicySettings } from './HermesToolPolicySettings.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const value: LocaleState = { status: 'loaded', effectiveLocale: 'zh-TW', preference: 'zh-TW', busy: false, error: null, retry() {}, retryRestart() {}, setPreference() {} };
const makeApi = (view: HermesToolPolicyView) => ({
  getHermesToolPolicy: vi.fn(async () => view),
  setHermesToolPolicy: vi.fn(async (toolsets: string[]) => ({ stored: { toolsets }, effective: toolsets })),
}) as unknown as DesktopApi & { setHermesToolPolicy: ReturnType<typeof vi.fn> };
const renderPanel = (api: DesktopApi) => render(<LocaleProvider value={value}><HermesToolPolicySettings api={api} /></LocaleProvider>);

describe('HermesToolPolicySettings', () => {
  it('shows the effective chips and the stored row, then saves the edited list', async () => {
    const api = makeApi({ stored: { toolsets: ['terminal', 'file'] }, effective: ['terminal', 'file'] });
    renderPanel(api);
    const input = await screen.findByLabelText('工具集（逗號分隔）') as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('terminal, file'));
    expect(screen.getByText('目前生效')).toBeTruthy();
    expect(screen.getByText('terminal')).toBeTruthy();
    expect(screen.getByText('file')).toBeTruthy();
    expect(screen.getByText('{"toolsets":["terminal","file"]}')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'web, search' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存' }));
    await waitFor(() => expect(api.setHermesToolPolicy).toHaveBeenCalledWith(['web', 'search']));
    expect(await screen.findByText('工具白名單已儲存。')).toBeTruthy();
  });

  it('restores the built-in defaults into the input when no policy is stored', async () => {
    const api = makeApi({ stored: null, effective: ['code_execution', 'todo', 'clarify'] });
    renderPanel(api);
    const input = await screen.findByLabelText('工具集（逗號分隔）') as HTMLInputElement;
    await waitFor(() => expect(screen.getByText('尚未儲存政策。Hermes 會以內建清單執行。')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '回復內建預設' }));
    expect(input.value).toBe('code_execution, todo, clarify');
  });

  it('shows the fallback reason of an unusable stored row', async () => {
    const api = makeApi({ stored: { toolsets: ['Bad Name'] }, effective: ['code_execution', 'todo', 'clarify'], invalid: 'name' });
    renderPanel(api);
    await screen.findByLabelText('工具集（逗號分隔）');
    expect(await screen.findByText('儲存的列無法使用（名稱格式無效）。Hermes 會以內建清單執行。')).toBeTruthy();
  });

  it('shows the reason of a rejected save', async () => {
    const api = makeApi({ stored: null, effective: ['code_execution', 'todo', 'clarify'] });
    api.setHermesToolPolicy.mockRejectedValueOnce(Object.assign(new Error('rejected'), { name: 'HERMES_TOOL_POLICY_INVALID_LIMIT' }));
    renderPanel(api);
    const input = await screen.findByLabelText('工具集（逗號分隔）') as HTMLInputElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: 'web' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存' }));
    expect(await screen.findByText('白名單未儲存。清單超過 24 個名稱')).toBeTruthy();
  });
});