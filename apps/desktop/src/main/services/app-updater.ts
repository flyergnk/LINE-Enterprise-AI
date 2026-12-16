import electronUpdater from 'electron-updater';
import { UPDATE_BASE_URL, UPDATE_USER_AGENT } from '../../update-check-protocol.js';
import type { AppUpdaterLike } from './update-check-service.js';

type ConfigurableUpdater = AppUpdaterLike & {
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  requestHeaders: Record<string, string> | null;
  setFeedURL(options: { provider: 'generic'; url: string }): void;
};

/**
 * electron-updater configured for manual download and install. The official site feed is set explicitly (the update service sets the version folder before each check),
 * so the updater does not depend on a packaged `app-update.yml`.
 */
export function configureAppUpdater(updater: ConfigurableUpdater): AppUpdaterLike {
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  // The site closes requests without a User-Agent. No token or credential goes into a header.
  updater.requestHeaders = { 'User-Agent': UPDATE_USER_AGENT };
  updater.setFeedURL({ provider: 'generic', url: UPDATE_BASE_URL });
  return updater;
}

export function loadAppUpdater(): AppUpdaterLike {
  return configureAppUpdater(electronUpdater.autoUpdater as unknown as ConfigurableUpdater);
}
