import { z } from 'zod';

/** Dedicated Main/renderer channels for the update check; it carries no LINE data and needs no database. */
export const UPDATE_CHECK_CHANNEL = 'line-agent:update-check';
export const UPDATE_CHECK_STATE_CHANNEL = 'line-agent:update-check-state';
/** The one static folder that both the update check and electron-updater read from. No page links to it. */
export const UPDATE_BASE_URL = 'https://chat.arch-people.com/update/';
/** The update info JSON at the top level of the base folder. */
export const UPDATE_INFO_URL = `${UPDATE_BASE_URL}update.json`;
/** The tools manifest (Node.js, Git, VB-CABLE install values) in the same folder. The environment check reads it when the user clicks an install button. */
export const TOOLS_MANIFEST_URL = `${UPDATE_BASE_URL}tools.json`;
/** The folder of one version (`x.y.z`); it holds latest.yml, the installer and the blockmap. */
export const updateVersionFolderUrl = (version: string) => `${UPDATE_BASE_URL}${version}/`;
/** The direct download URL of the installer of one version. */
export const updateInstallerUrl = (version: string, fileName: string) => `${updateVersionFolderUrl(version)}${encodeURIComponent(fileName)}`;
/** The User-Agent of every update request (the check and electron-updater); the site closes requests without one. No token or credential. */
export const UPDATE_USER_AGENT = 'LINE-Agent-Assistant-UpdateCheck';
/** The site home page. It is the target of the "installed" details. */
export const UPDATE_SITE_HOME_URL = 'https://chat.arch-people.com/';

export const UpdateCheckStateSchema = z.strictObject({
  enabled: z.boolean(),
  checking: z.boolean(),
  /** ISO time of the last attempt, or null when no check has run yet. */
  lastCheckedAt: z.string().nullable(),
  lastCheckFailed: z.boolean(),
  latestVersion: z.string().nullable(),
  releaseUrl: z.string().nullable(),
  available: z.boolean(),
  installedNotice: z.strictObject({ version: z.string(), releaseUrl: z.string() }).nullable(),
  /** Version dismissed from the floating update prompt; a newer version prompts again. */
  ignoredVersion: z.string().nullable(),
  download: z.strictObject({ status: z.enum(['idle', 'downloading', 'ready', 'error']), percent: z.number().min(0).max(100) }),
  /** False when running unpackaged; 「更新」 then opens the release page. */
  canAutoInstall: z.boolean(),
  /** Download a new version in the background and install it when the app is idle. */
  autoInstall: z.boolean(),
  /** Automatic install only: `waiting` = downloaded, waits for an idle app; `installing` = the installer is starting. */
  autoInstallStage: z.enum(['none', 'waiting', 'installing']),
  /** Only while `autoInstallStage` is `waiting`: why the last idle check failed; null when idle or not waiting. */
  autoInstallBlockedBy: z.enum(['agent_jobs', 'deliveries', 'line_send']).nullable(),
});
export type UpdateCheckState = z.infer<typeof UpdateCheckStateSchema>;

export const UpdateCheckRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('getState') }),
  z.strictObject({ type: z.literal('setEnabled'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('setAutoInstall'), autoInstall: z.boolean() }),
  z.strictObject({ type: z.literal('checkNow') }),
  z.strictObject({ type: z.literal('openReleasePage') }),
  z.strictObject({ type: z.literal('openInstalledDetails') }),
  z.strictObject({ type: z.literal('ignore'), version: z.string().min(1).max(32) }),
  z.strictObject({ type: z.literal('install') }),
]);
export type UpdateCheckRequest = z.infer<typeof UpdateCheckRequestSchema>;

export function isTrustedReleaseUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  if (value === UPDATE_SITE_HOME_URL) return true;
  if (!value.startsWith(UPDATE_BASE_URL)) return false;
  // Only `<x.y.z>/<plain file name>` under the base is trusted.
  return /^\d{1,6}\.\d{1,6}\.\d{1,6}\/[A-Za-z0-9](?:[A-Za-z0-9._+-]|%20)*$/.test(value.slice(UPDATE_BASE_URL.length)) && !value.includes('..');
}

/** True when the URL is a trusted version-folder file URL (not the site home). */
export function isUpdateFileUrl(value: unknown): value is string {
  return isTrustedReleaseUrl(value) && value !== UPDATE_SITE_HOME_URL;
}

/** True for a plain installer file name: no slash, no backslash, no `..`, no URL scheme. */
export function isInstallerFileName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 255 && /^[A-Za-z0-9][A-Za-z0-9._ -]*Setup-x64\.exe$/.test(value) && !value.includes('..');
}
