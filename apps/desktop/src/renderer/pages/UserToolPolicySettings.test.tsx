// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserToolPolicyEntry } from '@line-agent/contracts';
import type { DesktopApi } from '../../preload/api.js';
import { LocaleProvider, type LocaleState } from '../locale-context.js';
import { UserToolPolicySettings } from './UserToolPolicySettings.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const value: LocaleState = { status: 'loaded', effectiveLocale: 'zh-TW', preference: 'zh-TW', busy: false, error: null, retry() {}, retryRestart() {}, setPreference() {} };
const makeApi = (rows: UserToolPolicyEntry[]) => ({
  listUserToolPolicies: vi.fn(async () => rows),
  setUserToolPolicyForUser: vi.fn(async (mid: string, toolsets: string[]) => ({ mid, toolsets })),
  deleteUserToolPolicyForUser: vi.fn(async (mid: string) => ({ mid, removed: true })),
}) as unknown as DesktopApi & {
  setUserToolPolicyForUser: ReturnType<typeof vi.fn>;
  deleteUserToolPolicyForUser: ReturnType<typeof vi.fn>;
};
const renderPanel = (api: DesktopApi) => render(<LocaleProvider value={value}><UserToolPolicySettings api={api} /></LocaleProvider>);

const alice: UserToolPolicyEntry = { mid: 'U1001', displayName: '小明', toolsets: ['todo'], firstSeen: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z' };
const bob: UserToolPolicyEntry = { mid: 'U1002', displayName: null, toolsets: ['code_execution', 'todo'], firstSeen: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z' };

describe('UserToolPolicySettings', () => {
  it('renders one row per registered user with the name, the UID, the last activity and the whitelist', async () => {
    const api = makeApi([alice, bob]);
    renderPanel(api);
    await waitFor(() => expect(api.listUserToolPolicies).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('用戶權限')).toBeTruthy();
    expect(screen.getByText('小明')).toBeTruthy();
    expect(screen.getByText('U1001')).toBeTruthy();
    // The null display name falls back to the UID.
    expect(screen.getAllByText('U1002').length).toBeGreaterThan(0);
    // The last-activity label and the formatted timestamp live in one span, so match on the prefix.
    const actives = screen.getAllByText((_, element) => element?.textContent?.startsWith('最後活躍') === true);
    expect(actives).toHaveLength(2);
    expect(screen.getAllByText('目前白名單')).toHaveLength(2);
    const inputs = screen.getAllByLabelText('工具集（逗號分隔）') as HTMLInputElement[];
    expect(inputs).toHaveLength(2);
    expect(inputs[0]!.value).toBe('todo');
    expect(inputs[1]!.value).toBe('code_execution, todo');
  });

  it('edits one row and sends the parsed list for that user only', async () => {
    const api = makeApi([alice, bob]);
    renderPanel(api);
    const inputs = await screen.findAllByLabelText('工具集（逗號分隔）') as HTMLInputElement[];
    await waitFor(() => expect(inputs[0]!.value).toBe('todo'));
    fireEvent.change(inputs[0]!, { target: { value: 'web, search' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存 U1001 的白名單' }));
    await waitFor(() => expect(api.setUserToolPolicyForUser).toHaveBeenCalledWith('U1001', ['web', 'search']));
    expect(await screen.findByText('已儲存 U1001 的白名單。')).toBeTruthy();
  });

  it('removes one row and sends that user MID', async () => {
    const api = makeApi([alice, bob]);
    renderPanel(api);
    await screen.findAllByLabelText('工具集（逗號分隔）');
    fireEvent.click(screen.getByRole('button', { name: '刪除 U1001 的白名單' }));
    await waitFor(() => expect(api.deleteUserToolPolicyForUser).toHaveBeenCalledWith('U1001'));
    expect(await screen.findByText('已刪除 U1001 的白名單。下次派工將以預設清單重新建檔。')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('U1001')).toBeNull());
    expect(screen.queryByText('小明')).toBeNull();
    expect(screen.getAllByText('U1002').length).toBeGreaterThan(0);
  });

  it('shows the empty state when no user is registered yet', async () => {
    const api = makeApi([]);
    renderPanel(api);
    expect(await screen.findByText('尚無用戶建檔。')).toBeTruthy();
    expect(screen.queryAllByLabelText('工具集（逗號分隔）')).toHaveLength(0);
  });

  it('shows the fallback reason of an unusable row and of a rejected save', async () => {
    const unusable: UserToolPolicyEntry = { mid: 'U2001', displayName: null, toolsets: ['Bad Name'], invalid: 'name', firstSeen: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z' };
    const api = makeApi([unusable]);
    api.setUserToolPolicyForUser.mockRejectedValueOnce(Object.assign(new Error('rejected'), { name: 'HERMES_TOOL_POLICY_INVALID_NAME' }));
    renderPanel(api);
    await screen.findByLabelText('工具集（逗號分隔）');
    expect(await screen.findByText('儲存的白名單無法使用（名稱格式無效）。此用戶將套用全域政策。')).toBeTruthy();
    const input = screen.getByLabelText('工具集（逗號分隔）') as HTMLInputElement;
    // The unusable stored list stays visible so the admin can correct it.
    expect(input.value).toBe('Bad Name');
    fireEvent.change(input, { target: { value: 'web' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存 U2001 的白名單' }));
    expect(await screen.findByText('U2001 的白名單未儲存。名稱格式無效')).toBeTruthy();
  });
});