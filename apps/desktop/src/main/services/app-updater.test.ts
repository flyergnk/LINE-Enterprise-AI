import { describe, expect, it, vi } from 'vitest';
import { configureAppUpdater } from './app-updater.js';

describe('configureAppUpdater', () => {
  it('sets the official site feed explicitly and disables automatic download and install', () => {
    const updater = { autoDownload: true, autoInstallOnAppQuit: true, allowPrerelease: true, allowDowngrade: true, setFeedURL: vi.fn(),
      checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn(), on: vi.fn() };
    configureAppUpdater(updater as never);
    expect(updater.setFeedURL).toHaveBeenCalledWith({ provider: 'generic', url: 'https://chat.arch-people.com/update/' });
    expect(updater).toMatchObject({ requestHeaders: { 'User-Agent': 'LINE-Agent-Assistant-UpdateCheck' }, autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false, allowDowngrade: false });
  });
});
