// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

/** The localized aria-label every picker button and listbox carries. */
const PICKER = '工具集（下拉點選）';

const alice: UserToolPolicyEntry = { mid: 'U1001', displayName: '小明', toolsets: ['todo'], firstSeen: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z' };
const bob: UserToolPolicyEntry = { mid: 'U1002', displayName: null, toolsets: ['code_execution', 'todo'], firstSeen: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z' };

describe('UserToolPolicySettings', () => {
  it('renders one row per registered user with the name, the UID, the last activity and the picker chips', async () => {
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
    const pickers = await screen.findAllByRole('button', { name: PICKER });
    expect(pickers).toHaveLength(2);
    expect(pickers[0]!.textContent).toBe('已選 1 項');
    expect(pickers[1]!.textContent).toBe('已選 2 項');
    // Selected names are visible as removable chips.
    expect(screen.getAllByText('todo')).toHaveLength(2);
    expect(screen.getByText('code_execution')).toBeTruthy();
    expect(screen.getByRole('button', { name: '移除 code_execution' })).toBeTruthy();
  });

  it('edits one row through the dropdown and sends that list for that user only', async () => {
    const api = makeApi([alice, bob]);
    renderPanel(api);
    const pickers = await screen.findAllByRole('button', { name: PICKER });
    await waitFor(() => expect(pickers[0]!.textContent).toBe('已選 1 項'));
    fireEvent.click(pickers[0]!);
    const listbox = screen.getByRole('listbox');
    fireEvent.click(within(listbox).getByRole('option', { name: 'web' }));
    expect(pickers[0]!.textContent).toBe('已選 2 項');
    fireEvent.click(screen.getByRole('button', { name: '儲存 U1001 的白名單' }));
    await waitFor(() => expect(api.setUserToolPolicyForUser).toHaveBeenCalledWith('U1001', ['todo', 'web']));
    expect(api.setUserToolPolicyForUser).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('已儲存 U1001 的白名單。')).toBeTruthy();
  });

  it('removes one row and sends that user MID', async () => {
    const api = makeApi([alice, bob]);
    renderPanel(api);
    await screen.findAllByRole('button', { name: PICKER });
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
    expect(screen.queryAllByRole('button', { name: PICKER })).toHaveLength(0);
  });

  it('shows the fallback reason with the stored invalid name still editable, and rejects saving it back', async () => {
    const unusable: UserToolPolicyEntry = { mid: 'U2001', displayName: null, toolsets: ['Bad Name'], invalid: 'name', firstSeen: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z' };
    const api = makeApi([unusable]);
    api.setUserToolPolicyForUser.mockRejectedValueOnce(Object.assign(new Error('rejected'), { name: 'HERMES_TOOL_POLICY_INVALID_NAME' }));
    renderPanel(api);
    const picker = await screen.findByRole('button', { name: PICKER });
    expect(await screen.findByText('儲存的白名單無法使用（名稱格式無效）。此用戶將套用全域政策。')).toBeTruthy();
    // The unusable stored name stays visible as a chip and as a selected extra option so the admin can correct it.
    expect(screen.getByText('Bad Name')).toBeTruthy();
    expect(screen.getByRole('button', { name: '移除 Bad Name' })).toBeTruthy();
    fireEvent.click(picker);
    const badOption = screen.getByRole('option', { name: 'Bad Name' });
    expect(badOption.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '儲存 U2001 的白名單' }));
    await waitFor(() => expect(api.setUserToolPolicyForUser).toHaveBeenCalledWith('U2001', ['Bad Name']));
    expect(await screen.findByText('U2001 的白名單未儲存。名稱格式無效')).toBeTruthy();
    // Unticking the extra option drops the invalid name from the draft.
    fireEvent.click(badOption);
    expect(picker.textContent).toBe('尚未選擇工具');
    expect(screen.queryByRole('button', { name: '移除 Bad Name' })).toBeNull();
  });
});
