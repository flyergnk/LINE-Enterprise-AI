// Deploy: the only way from the development folder (D:\LINEJS-dev\main) to the installed official app.
//   npm run deploy                 build, stage, wait for idle, quit the old app, swap folders, start, verify
//   npm run deploy -- --dry-run    run every guard and check the build result; quit, copy and start nothing
//   npm run deploy -- --dry-run --build   the same, and also run the build
//   --allow-same-or-lower          allow a package version that is not greater than the installed version
// Rules: the project-layout skill, section 部署規則.
import { spawn, execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { appendFile, cp, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The one setting for the run folder. Override it with the environment variable LINEJS_INSTALL_DIR.
export const DEFAULT_INSTALL_DIR = 'C:\\Program Files\\LINE Agent Assistant';
export const EXECUTABLE_NAME = 'LINE Agent Assistant.exe';
export const UPTIME_MS = 60_000;
export const AUDIT_WINDOW_MS = 180_000;
export const ROLLBACK_QUIT_TIMEOUT_MS = 10 * 60_000;
/** A process list that cannot be read for this long stops the wait for an app exit. */
export const PROCESS_LIST_UNREADABLE_LIMIT_MS = 10 * 60_000;
/** The known startup record that is reported but does not fail the deploy. */
export const KNOWN_AUDIT_ERROR = Object.freeze({ action: 'runtime_error', operation: 'attachment', stage: 'store', detail: 'code:INVALID_ID' });

export function resolveInstallDir(env = process.env) {
  const value = env.LINEJS_INSTALL_DIR;
  return path.resolve(value && value.trim() !== '' ? value.trim() : DEFAULT_INSTALL_DIR);
}

// ---------------------------------------------------------------------------------------------
// Pure guards. Each returns { ok, reason }. They read no file and start no process.
// ---------------------------------------------------------------------------------------------

const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const isInside = (child, parent) => {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};
const pass = () => ({ ok: true, reason: null });
const fail = (reason) => ({ ok: false, reason });

/**
 * The source must be the `main` folder of the main working tree of the development repository.
 * gitTopLevel, gitDir and gitCommonDir come from `git rev-parse` run inside mainDir.
 */
export function checkSourceFolder({ mainDir, gitTopLevel, gitDir, gitCommonDir }) {
  if (!mainDir || !gitTopLevel || !gitDir || !gitCommonDir) return fail('The source folder cannot be confirmed.');
  if (path.basename(path.resolve(mainDir)).toLowerCase() !== 'main') return fail(`The source folder is not a "main" folder: ${mainDir}`);
  if (path.resolve(mainDir).split(path.sep).some((part) => part.toLowerCase() === '.worktrees')) return fail(`The source folder is inside .worktrees: ${mainDir}`);
  if (!same(path.dirname(mainDir), gitTopLevel)) return fail(`The main folder is not directly below the repository root: ${mainDir}`);
  if (!same(gitDir, gitCommonDir)) return fail('The source is a linked worktree, not the main working tree.');
  return pass();
}

export function checkBranch(branch) {
  return branch === 'main' ? pass() : fail(`The branch is "${branch}", not "main".`);
}

/** porcelainText is the output of `git status --porcelain --untracked-files=all -- .` run in main. */
export function checkCleanTree(porcelainText) {
  const lines = String(porcelainText ?? '').split(/\r?\n/).filter((line) => line.trim() !== '');
  return lines.length === 0 ? pass() : fail(`${lines.length} changed or untracked file(s) in main (first: ${lines[0].trim()}).`);
}

/** HEAD and branch must be the same before and after the build. */
export function checkSourceUnchanged(before, after) {
  return before.commit === after.commit && before.branch === after.branch
    ? pass()
    : fail(`HEAD or branch changed during the build (${before.branch}@${before.commit} -> ${after.branch}@${after.commit}).`);
}

/** "1.0.563.0" and "1.0.563" are the same version. */
export function normalizeVersion(version) {
  return String(version ?? '').trim().replace(/^(\d+\.\d+\.\d+)\.0$/, '$1');
}

export function checkVersionMatch(exeVersion, packageVersion) {
  if (!normalizeVersion(exeVersion) || !normalizeVersion(packageVersion)) return fail('A version is missing.');
  return normalizeVersion(exeVersion) === normalizeVersion(packageVersion)
    ? pass()
    : fail(`The exe version "${exeVersion}" is not the package version "${packageVersion}".`);
}

export function compareVersions(a, b) {
  const left = normalizeVersion(a).split('.').map(Number);
  const right = normalizeVersion(b).split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/** The package version must be greater than the installed version, unless allowSameOrLower is set. */
export function checkVersionIncrease(installedVersion, packageVersion, allowSameOrLower = false) {
  if (!installedVersion) return pass();
  if (allowSameOrLower) return pass();
  return compareVersions(packageVersion, installedVersion) > 0
    ? pass()
    : fail(`The package version ${packageVersion} is not greater than the installed version ${normalizeVersion(installedVersion)} (use --allow-same-or-lower to override).`);
}

/**
 * The install folder must be an absolute folder that is not a drive root, not inside the development
 * folder or the app data folders, and either does not exist or is an install of the app.
 */
export function checkInstallDir({ installDir, devRoot, localAppData, appData, programData, exists, hasExe, hasAsar }) {
  if (!installDir || !path.isAbsolute(installDir)) return fail(`The install folder is not an absolute path: ${installDir}`);
  const resolved = path.resolve(installDir);
  if (path.parse(resolved).root.toLowerCase() === resolved.toLowerCase()) return fail(`The install folder is a drive root: ${resolved}`);
  const protectedFolders = [
    devRoot,
    localAppData ? path.join(localAppData, 'LineAgentAssistant') : null,
    appData,
    programData ? path.join(programData, 'LineAgentAssistant') : null,
  ].filter(Boolean);
  for (const folder of protectedFolders) {
    if (same(resolved, folder) || isInside(resolved, folder) || isInside(folder, resolved)) return fail(`The install folder overlaps a protected folder (${folder}): ${resolved}`);
  }
  if (exists && !(hasExe && hasAsar)) return fail(`The install folder exists but is not an install of the app (needs "${EXECUTABLE_NAME}" and resources\\app.asar): ${resolved}`);
  return pass();
}

/** Leftovers of an interrupted run, and an install folder whose version cannot be read, stop the deploy. */
export function checkInstallState({ installDir, installExists, installVersion, previousExists, spareExists, nextExists }) {
  const previous = `${installDir}-previous`;
  if (spareExists) return fail(`"${previous}-old" exists: an earlier swap was interrupted. Check which folder is the live install and rename by hand, then delete the leftover.`);
  if (nextExists) return fail(`"${installDir}-next" exists from an earlier run. Delete it by hand when you are sure it is not needed.`);
  if (!installExists && previousExists) return fail(`"${installDir}" is missing but "${previous}" exists. Restore it by hand: move "${previous}" "${installDir}"`);
  if (installExists && !installVersion) return fail(`The exe version of "${installDir}" cannot be read.`);
  return pass();
}

/**
 * Processes of the app, in any folder: every process named `LINE Agent Assistant.exe`, every electron.exe whose
 * command line contains apps\desktop, every process whose exe is inside the install folder, and all their children.
 * processes: [{ pid, parentPid, name, exePath, commandLine }].
 */
export function findAppProcesses(processes, { installDir, ownPid = -1 }) {
  const matches = (proc) => {
    if (isBridgeProcess(proc)) return false;
    const name = String(proc.name ?? '').toLowerCase();
    if (name === EXECUTABLE_NAME.toLowerCase()) return true;
    if (name === 'electron.exe' && /apps[\\/]desktop/i.test(proc.commandLine ?? '')) return true;
    return Boolean(installDir && proc.exePath && isInside(proc.exePath, installDir));
  };
  const found = new Set(processes.filter((proc) => proc.pid !== ownPid && matches(proc)).map((proc) => proc.pid));
  for (let grew = true; grew;) {
    grew = false;
    for (const proc of processes) {
      if (proc.pid !== ownPid && !found.has(proc.pid) && found.has(proc.parentPid) && !isBridgeProcess(proc)) { found.add(proc.pid); grew = true; }
    }
  }
  return processes.filter((proc) => found.has(proc.pid));
}

/** An MCP stdio bridge started by an MCP client. It is not the app and does not stop on --quit. */
const isBridgeProcess = (proc) => /mcp-stdio-bridge/i.test(proc.commandLine ?? '');

/**
 * Bridge processes that run from the install folder (exe or command line inside it). They lock the folder and stop the swap.
 * processes: [{ pid, parentPid, name, exePath, commandLine }].
 */
export function findInstallBridges(processes, { installDir, ownPid = -1 }) {
  const root = path.resolve(installDir).toLowerCase();
  const inInstall = (text) => String(text ?? '').toLowerCase().replaceAll('/', '\\').includes(`${root}\\`);
  return processes.filter((proc) => proc.pid !== ownPid && isBridgeProcess(proc) && (inInstall(proc.exePath) || inInstall(proc.commandLine)));
}

/** The main process of the installed app (a child of Electron has --type= in its command line). */
export function hasMainProcess(processes, installExe) {
  return processes.some((proc) => proc.exePath && same(proc.exePath, installExe) && !/--type=/.test(proc.commandLine ?? ''));
}

/** rows: audit_logs rows { audit_id, action, error_code, result_code, diagnostic_operation, diagnostic_stage, diagnostic_detail, created_at } whose action matches fail or error. */
export function classifyAuditRows(rows) {
  const known = [];
  const failures = [];
  for (const row of rows) {
    const isKnown = row.action === KNOWN_AUDIT_ERROR.action && row.diagnostic_operation === KNOWN_AUDIT_ERROR.operation
      && row.diagnostic_stage === KNOWN_AUDIT_ERROR.stage && row.diagnostic_detail === KNOWN_AUDIT_ERROR.detail;
    (isKnown ? known : failures).push(row);
  }
  return { known, failures, ok: failures.length === 0 };
}

export function formatDeployLogLine({ time, from, to, commit, result, detail }) {
  const fields = [time, `from=${from ?? 'none'}`, `to=${to ?? 'none'}`, `commit=${commit ?? 'none'}`, `result=${result}`];
  if (detail) fields.push(`detail=${detail}`);
  return fields.join('\t');
}

// ---------------------------------------------------------------------------------------------
// Folder operations with injectable file functions (ops), so tests can make any step throw.
// ---------------------------------------------------------------------------------------------

export const defaultOps = Object.freeze({
  rename, rm, cp, stat, readdir,
  sleep: (ms) => delay(ms),
});

async function pathExists(ops, target) {
  try { await ops.stat(target); return true; } catch { return false; }
}

async function renameWithRetry(ops, from, to, attempts) {
  for (let attempt = 1; ; attempt += 1) {
    try { await ops.rename(from, to); return; }
    catch (error) { if (attempt >= attempts) throw error; await ops.sleep(2_000); }
  }
}

/**
 * Runs renames in order. When one fails, undoes only the completed ones, in reverse order.
 * It never deletes anything. On failure the error has `manualCommands`: the undo renames that failed.
 */
export async function runRenames(steps, ops = defaultOps, { attempts = 5 } = {}) {
  const done = [];
  for (const step of steps) {
    try { await renameWithRetry(ops, step.from, step.to, attempts); done.push(step); }
    catch (error) {
      const manualCommands = [];
      for (const completed of [...done].reverse()) {
        try { await renameWithRetry(ops, completed.to, completed.from, attempts); }
        catch { manualCommands.push(`move "${completed.to}" "${completed.from}"`); }
      }
      error.manualCommands = manualCommands;
      throw error;
    }
  }
  return done;
}

/**
 * Stage 1, while the old app runs: copy the build to <install>-next and check it. Removes only its own -next copy on failure.
 * readVersion(exePath) is optional; when given, the staged exe version must equal packageVersion.
 */
export async function stageBuild({ source, installDir, ops = defaultOps, readVersion, packageVersion }) {
  const next = `${installDir}-next`;
  try {
    await ops.cp(source, next, { recursive: true });
    const copied = await ops.stat(path.join(next, EXECUTABLE_NAME));
    const original = await ops.stat(path.join(source, EXECUTABLE_NAME));
    if (copied.size !== original.size) throw new Error('The staged exe size does not match the build.');
    if (readVersion) {
      const check = checkVersionMatch(await readVersion(path.join(next, EXECUTABLE_NAME)), packageVersion);
      if (!check.ok) throw new Error(`The staged exe is wrong: ${check.reason}`);
    }
    // The NSIS uninstaller is not part of win-unpacked: keep the one of the current install.
    if (await pathExists(ops, installDir)) {
      for (const name of await ops.readdir(installDir)) {
        if (/^Uninstall .*\.exe$/i.test(name) && !(await pathExists(ops, path.join(next, name)))) await ops.cp(path.join(installDir, name), path.join(next, name));
      }
    }
  } catch (error) {
    await ops.rm(next, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return next;
}

/**
 * Stage 2, after the quit: only renames. install -> -previous, -next -> install. The old -previous is kept as -previous-old
 * and removed only after both renames worked. A failure undoes the completed renames; `oldExeRestored` tells if the old exe is back.
 */
export async function swapInstall({ installDir, ops = defaultOps, attempts = 5 }) {
  const previous = `${installDir}-previous`;
  const spare = `${previous}-old`;
  const next = `${installDir}-next`;
  const hadPrevious = await pathExists(ops, previous);
  const hadInstall = await pathExists(ops, installDir);
  const steps = [
    ...(hadPrevious ? [{ from: previous, to: spare }] : []),
    ...(hadInstall ? [{ from: installDir, to: previous }] : []),
    { from: next, to: installDir },
  ];
  try { await runRenames(steps, ops, { attempts }); } catch (error) {
    error.oldExeRestored = !hadInstall || await pathExists(ops, path.join(installDir, EXECUTABLE_NAME));
    if (hadInstall && !error.oldExeRestored) {
      const commands = error.manualCommands.length > 0 ? error.manualCommands : [`move "${previous}" "${installDir}"`];
      error.manualCommands = commands;
      error.message += ` | The old version is NOT at "${installDir}". Run by hand: ${commands.join(' ; ')}`;
    }
    throw error;
  }
  if (hadPrevious) await ops.rm(spare, { recursive: true, force: true }).catch(() => undefined);
  return { hadPrevious, hadInstall };
}

/** Rollback after a failed verify: install -> -failed, -previous -> install. The old -failed copy is ours and is removed first. */
export async function swapBack({ installDir, ops = defaultOps, attempts = 5 }) {
  const previous = `${installDir}-previous`;
  const failed = `${installDir}-failed`;
  if (!(await pathExists(ops, previous))) throw new Error(`"${previous}" does not exist: nothing to roll back to.`);
  await ops.rm(failed, { recursive: true, force: true });
  try { await runRenames([{ from: installDir, to: failed }, { from: previous, to: installDir }], ops, { attempts }); } catch (error) {
    error.oldExeRestored = await pathExists(ops, path.join(installDir, EXECUTABLE_NAME)) && !await pathExists(ops, failed);
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Side effects. Used only by main().
// ---------------------------------------------------------------------------------------------

const mainDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function git(args) {
  return execFileSync('git', args, { cwd: mainDir, encoding: 'utf8', windowsHide: true }).trim();
}

function sourceState() {
  return { commit: git(['rev-parse', 'HEAD']), branch: git(['rev-parse', '--abbrev-ref', 'HEAD']) };
}

// Stdout is UTF-8 without BOM: the console code page can be Big5, where a byte 0x5C inside a character breaks JSON.parse.
const POWERSHELL_UTF8_PREFIX = '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; ';

function powershell(script, env = {}) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(POWERSHELL_UTF8_PREFIX + script, 'utf16le').toString('base64')],
      { windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

/** Reads the process list. A PowerShell or JSON failure is tried again: 3 attempts, 2 seconds apart; then the last error is thrown. */
async function listProcesses() {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const out = await powershell('$p = @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine); ConvertTo-Json -InputObject $p -Compress -Depth 3');
      const parsed = JSON.parse(out.trim() || '[]');
      return (Array.isArray(parsed) ? parsed : [parsed]).map((item) => ({
        pid: item.ProcessId, parentPid: item.ParentProcessId, name: item.Name, exePath: item.ExecutablePath ?? null, commandLine: item.CommandLine ?? '',
      }));
    } catch (error) {
      if (attempt >= 3) throw error;
      await delay(2_000);
    }
  }
}

async function readExeVersion(exePath) {
  if (!existsSync(exePath)) return null;
  const out = await powershell('(Get-Item -LiteralPath $env:DEPLOY_EXE).VersionInfo.ProductVersion', { DEPLOY_EXE: exePath });
  return out.trim() || null;
}

function cleanEnvironment() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^npm_/i.test(key) || ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'LINEJS_RUNTIME_INVENTORY_MODE'].includes(key.toUpperCase())) continue;
    env[key] = value;
  }
  return env;
}

/** Starts the app at normal level in the normal user environment: Explorer opens the exe. */
function startApp(installExe) {
  const child = spawn('explorer.exe', [installExe], { detached: true, stdio: 'ignore' });
  child.once('error', () => undefined);
  child.unref();
}

function sendCommand(installExe, args) {
  const child = spawn(installExe, args, { cwd: path.dirname(installExe), stdio: 'ignore', env: cleanEnvironment() });
  child.once('error', () => undefined);
}

function runBuild() {
  return new Promise((resolve, reject) => {
    const child = spawn('npm run package:dir', { cwd: mainDir, shell: true, stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`npm run package:dir failed with exit code ${code}.`))));
  });
}

async function connectReadOnlyDatabase() {
  const bootstrap = JSON.parse(await readFile(path.join(process.env.LOCALAPPDATA, 'LineAgentAssistant', 'bootstrap.json'), 'utf8'));
  const protectedText = await new Promise((resolve, reject) => {
    const script = '$inputValue=[Console]::In.ReadToEnd(); Add-Type -AssemblyName System.Security; $bytes=[Convert]::FromBase64String($inputValue); [Console]::Out.Write([Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)))';
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true }, (error, stdout) => (error ? reject(new Error('bootstrap_unprotect_failed')) : resolve(stdout)));
    child.stdin.end(bootstrap.databaseUrlProtected);
  });
  const require = createRequire(path.join(mainDir, 'apps', 'desktop', 'package.json'));
  const { Client } = require('pg');
  const client = new Client({ connectionString: Buffer.from(protectedText.trim(), 'base64').toString('utf8'), connectionTimeoutMillis: 10_000, application_name: 'linejs-deploy-verify' });
  await client.connect();
  return client;
}

/** One read-only query with retries (the app starts its database after launch). */
async function queryReadOnly(sql, params, retryMs) {
  const deadline = Date.now() + retryMs;
  let lastError;
  do {
    let client;
    try {
      client = await connectReadOnlyDatabase();
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout = '10s'");
      const result = await client.query(sql, params);
      await client.query('ROLLBACK');
      return result.rows;
    } catch (error) {
      lastError = error;
      try { await client?.query('ROLLBACK'); } catch { /* the connection may be closed */ }
      if (Date.now() < deadline) await delay(5_000);
    } finally { try { await client?.end(); } catch { /* ignore */ } }
  } while (Date.now() < deadline);
  throw new Error(`The database query failed: ${lastError?.message ?? lastError}`);
}

/** The newest applied schema migration (packages/database/src/migrate.ts: table schema_migrations). */
async function readLatestMigration(retryMs) {
  const rows = await queryReadOnly('SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1', [], retryMs);
  return rows[0]?.name ?? null;
}

async function readAuditFailures(sinceIso) {
  return queryReadOnly(
    `SELECT audit_id, action, details->>'error_code' AS error_code, details->>'result_code' AS result_code,
            details->'diagnostic'->>'operation' AS diagnostic_operation, details->'diagnostic'->>'stage' AS diagnostic_stage,
            details->'diagnostic'->>'detail' AS diagnostic_detail, created_at
       FROM audit_logs WHERE created_at >= $1 AND action ~* '(fail|error)' ORDER BY audit_id`, [sinceIso], 60_000);
}

async function writeDeployLog(installDir, entry) {
  try { await appendFile(`${installDir}-deploy.log`, `${formatDeployLogLine({ time: new Date().toISOString(), ...entry })}\n`, 'utf8'); }
  catch (error) { console.error(`WARNING: cannot write the deploy log: ${error.message}`); }
}

/** One-line deploy log detail of an error. The encoded PowerShell script is cut out so that the cause stays inside 300 characters. */
function errorLogDetail(error) {
  return String(error?.message ?? error)
    .replace(/-EncodedCommand \S+/, '-EncodedCommand <script>')
    .replace(/\s+/g, ' ')
    .slice(0, 300);
}

function printGuard(name, result) {
  console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${name}${result.ok ? '' : `: ${result.reason}`}`);
  return result.ok;
}

/** Fails when an MCP bridge runs from the install folder. */
async function checkNoInstallBridges(installDir) {
  const bridges = findInstallBridges(await listProcesses(), { installDir, ownPid: process.pid });
  return bridges.length === 0
    ? pass()
    : fail(`MCP bridge process(es) run from the install folder (pid ${bridges.map((proc) => proc.pid).join(', ')}). MCP clients run a bridge from the install folder. Close those client sessions (or their MCP server), then run the deploy again.`);
}

/**
 * Waits until no app process remains. Prints progress every minute. maxMs is optional.
 * Returns true when no app process remains, false after maxMs. When the process list stays unreadable for
 * PROCESS_LIST_UNREADABLE_LIMIT_MS, it throws the last read error.
 */
async function waitForNoAppProcesses(installDir, label, maxMs) {
  const startedAt = Date.now();
  let lastReport = startedAt;
  let unreadableSince = null;
  for (;;) {
    let processes;
    try {
      processes = await listProcesses();
      unreadableSince = null;
    } catch (error) {
      if (unreadableSince === null) {
        unreadableSince = Date.now();
        console.error(`${label}: the process list cannot be read; the wait tries again for up to 10 minutes (${errorLogDetail(error)})`);
      }
      if (maxMs !== undefined && Date.now() - startedAt > maxMs) return false;
      if (Date.now() - unreadableSince >= PROCESS_LIST_UNREADABLE_LIMIT_MS) throw error;
      await delay(3_000);
      continue;
    }
    const running = findAppProcesses(processes, { installDir, ownPid: process.pid });
    if (running.length === 0) return true;
    if (maxMs !== undefined && Date.now() - startedAt > maxMs) return false;
    if (Date.now() - lastReport >= 60_000) {
      lastReport = Date.now();
      console.log(`${label}: ${running.length} process(es) still run after ${Math.round((Date.now() - startedAt) / 60_000)} min (${[...new Set(running.map((proc) => proc.name))].join(', ')})`);
    }
    await delay(3_000);
  }
}

async function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const buildInDryRun = argv.includes('--build');
  const allowSameOrLower = argv.includes('--allow-same-or-lower');
  const installDir = resolveInstallDir();
  const installExe = path.join(installDir, EXECUTABLE_NAME);
  const devRoot = path.dirname(mainDir);
  const winUnpacked = path.join(mainDir, 'release', 'win-unpacked');
  const packageVersion = JSON.parse(await readFile(path.join(mainDir, 'apps', 'desktop', 'package.json'), 'utf8')).version;

  console.log(`Deploy ${dryRun ? '(dry run) ' : ''}from ${mainDir} to ${installDir}`);

  // 1. Guards.
  const results = [];
  const installExists = existsSync(installDir);
  const installDirCheck = checkInstallDir({
    installDir, devRoot, localAppData: process.env.LOCALAPPDATA, appData: process.env.APPDATA, programData: process.env.ProgramData ?? 'C:\\ProgramData',
    exists: installExists, hasExe: existsSync(installExe), hasAsar: existsSync(path.join(installDir, 'resources', 'app.asar')),
  });
  results.push(printGuard('install folder is a safe install of the app', installDirCheck));
  if (!installDirCheck.ok) { console.error('Deploy stopped: unsafe install folder.'); return 1; }

  let commit = 'unknown';
  let startState;
  try {
    const [gitTopLevel, gitDir, gitCommonDir] = git(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']).split(/\r?\n/);
    results.push(printGuard('source folder is the main working tree', checkSourceFolder({ mainDir, gitTopLevel, gitDir, gitCommonDir })));
    startState = sourceState();
    results.push(printGuard('branch is main', checkBranch(startState.branch)));
    results.push(printGuard('main has no changed or untracked files', checkCleanTree(git(['status', '--porcelain', '--untracked-files=all', '--', '.']))));
    commit = git(['rev-parse', '--short=12', 'HEAD']);
  } catch (error) {
    results.push(printGuard('git state can be read', fail(error.message)));
  }

  const fromVersion = await readExeVersion(installExe);
  results.push(printGuard('no leftover of an interrupted run, install version readable', checkInstallState({
    installDir, installExists, installVersion: fromVersion, previousExists: existsSync(`${installDir}-previous`),
    spareExists: existsSync(`${installDir}-previous-old`), nextExists: existsSync(`${installDir}-next`),
  })));
  results.push(printGuard(`package version ${packageVersion} is greater than installed ${fromVersion ?? 'none'}`, checkVersionIncrease(fromVersion, packageVersion, allowSameOrLower)));
  console.log(`Commit ${commit}, package version ${packageVersion}, installed version ${fromVersion ?? 'none'}`);

  // The newest schema migration is read before the quit: it decides later if a rollback is safe.
  let migrationBefore = null;
  try {
    migrationBefore = await readLatestMigration(10_000);
    console.log(`PASS  newest schema migration before deploy: ${migrationBefore}`);
  } catch (error) {
    results.push(printGuard('newest schema migration can be read (start the app first)', fail(error.message)));
  }

  results.push(printGuard('no MCP bridge runs from the install folder', await checkNoInstallBridges(installDir)));

  if (!results.every(Boolean) && !dryRun) { console.error('Deploy stopped: a guard failed. The old version keeps running.'); return 1; }
  const log = (result, detail) => writeDeployLog(installDir, { from: fromVersion, to: packageVersion, commit, result, detail });

  // 2. Build while the old version runs.
  if (!dryRun || buildInDryRun) {
    console.log('Build: npm run package:dir');
    try { await runBuild(); } catch (error) {
      console.error(`Build failed: ${error.message}\nThe old version keeps running.`);
      if (!dryRun) await log('build_failed');
      return 1;
    }
    if (!dryRun) {
      const after = checkCleanTree(git(['status', '--porcelain', '--untracked-files=all', '--', '.']));
      const unchanged = checkSourceUnchanged(startState, sourceState());
      if (!printGuard('main is still clean after the build', after) || !printGuard('HEAD and branch did not change during the build', unchanged)) { await log('build_changed_source'); return 1; }
    }
  }
  const builtExe = path.join(winUnpacked, EXECUTABLE_NAME);
  const builtVersion = await readExeVersion(builtExe);
  const buildCheck = builtVersion === null
    ? fail(`${builtExe} does not exist${dryRun ? ' (not built yet; use --dry-run --build to build)' : ''}.`)
    : checkVersionMatch(builtVersion, packageVersion);
  const buildOk = printGuard(`built exe version equals package version (${builtVersion ?? 'none'})`, buildCheck);

  if (dryRun) {
    console.log('Dry run: nothing was quit, copied or started.');
    console.log(`Plan: copy ${winUnpacked} to ${installDir}-next and check it; send "${installExe}" --quit --when-idle; wait; move ${installDir} to ${installDir}-previous and ${installDir}-next to ${installDir}; start with explorer.exe; verify; log to ${installDir}-deploy.log; roll back when verify fails and the schema migration is unchanged`);
    return results.every(Boolean) && buildOk ? 0 : 1;
  }
  if (!buildOk) { await log('build_version_mismatch'); return 1; }

  // 3. Stage the copy while the old app runs.
  try { await stageBuild({ source: winUnpacked, installDir, readVersion: readExeVersion, packageVersion }); } catch (error) {
    console.error(`Staging failed: ${error.message}\nThe old version keeps running.`);
    await log('stage_failed');
    return 1;
  }
  console.log(`Staged and checked: ${installDir}-next`);

  // 4. Quit. Send the command only when an app process runs: with no process, the installed exe would start the old version.
  // The command goes to the installed exe; the single-instance lock routes it to the running app, installed or dev.
  let runningApp = [];
  let quitSent = false;
  let exitSeen = false;
  // An unexpected error before the swap must not leave the -next folder on the disk. After the quit command it must also start the app again.
  try {
    runningApp = findAppProcesses(await listProcesses(), { installDir, ownPid: process.pid });
    if (runningApp.length > 0) {
      if (!existsSync(installExe)) {
        console.error(`The app runs but "${installExe}" does not exist: the quit command cannot be sent. The old version keeps running.`);
        await rm(`${installDir}-next`, { recursive: true, force: true }).catch(() => undefined);
        await log('quit_unavailable');
        return 1;
      }
      // A client can start a bridge during the build: check again before the quit. The app keeps running.
      if (!printGuard('no MCP bridge runs from the install folder (before the quit)', await checkNoInstallBridges(installDir))) {
        await rm(`${installDir}-next`, { recursive: true, force: true }).catch(() => undefined);
        await log('install_blocked_by_bridge');
        return 1;
      }
      console.log('Sending: --quit --when-idle (the app waits until no Agent job is queued or running; this wait has no time limit)');
      sendCommand(installExe, ['--quit', '--when-idle']);
      quitSent = true;
      await waitForNoAppProcesses(installDir, 'Waiting for the old app to exit');
      exitSeen = true;
      console.log('The old app has exited.');
    } else {
      console.log('No app process runs: no quit command is sent.');
    }

    // 5. Swap: renames only. A failure undoes the completed renames and starts the old version again.
    // A client can start a bridge during the wait: check again, and do not swap while one runs.
    if (!printGuard('no MCP bridge runs from the install folder (before the swap)', await checkNoInstallBridges(installDir))) {
      if (runningApp.length > 0) startApp(installExe);
      await rm(`${installDir}-next`, { recursive: true, force: true }).catch(() => undefined);
      await log('install_blocked_by_bridge');
      return 1;
    }
  } catch (error) {
    if (!quitSent) {
      // No quit command was sent: the old app was not asked to close, so it is not started here.
      console.error(`Deploy error before the quit command: ${error?.stack ?? error?.message ?? error}`);
      await rm(`${installDir}-next`, { recursive: true, force: true }).catch(() => undefined);
      await log('deploy_error', errorLogDetail(error));
      return 1;
    }
    console.error(`Deploy error after the quit command: ${error?.stack ?? error?.message ?? error}`);
    await rm(`${installDir}-next`, { recursive: true, force: true }).catch(() => undefined);
    // The queued --when-idle quit has no time limit, so this wait has none. It ends when no app process remains,
    // or when the process list stays unreadable. Then the app is started in both cases.
    let exitConfirmed = exitSeen;
    if (!exitSeen) {
      try { exitConfirmed = await waitForNoAppProcesses(installDir, 'Waiting for the old app to exit after the error'); }
      catch { exitConfirmed = false; }
    }
    startApp(installExe);
    if (!exitConfirmed) console.error('The old app was not seen to exit. If it closes later, start it by hand from the install folder.');
    await log('deploy_error', `${errorLogDetail(error)}${exitConfirmed ? '' : ';exit_unconfirmed'}`);
    return 1;
  }
  try { await swapInstall({ installDir }); } catch (error) {
    console.error(`Install failed: ${error.message}`);
    if (error.oldExeRestored === false) console.error(`MANUAL ACTION: ${(error.manualCommands ?? []).join(' ; ')}`);
    else startApp(installExe);
    await rm(`${installDir}-next`, { recursive: true, force: true }).catch(() => undefined);
    await log('install_failed');
    return 1;
  }
  console.log(`Installed ${packageVersion}; previous version is in ${installDir}-previous`);

  // 6. Start and verify.
  const startedAt = new Date();
  startApp(installExe);
  const verifyFailure = await verifyNewVersion({ installExe, installDir, packageVersion, startedAt });
  if (verifyFailure.ok) {
    await log(verifyFailure.knownRows > 0 ? 'ok_with_known_runtime_error' : 'ok');
    console.log(`Deploy complete: ${fromVersion ?? 'none'} -> ${packageVersion} (${commit})`);
    return 0;
  }
  console.error(`Verify failed: ${verifyFailure.reason}`);

  // 7. Roll back only when the schema did not change.
  let migrationAfter = null;
  try { migrationAfter = await readLatestMigration(30_000); } catch { /* unreadable: the rollback stays blocked */ }
  if (fromVersion === null || migrationAfter === null || migrationAfter !== migrationBefore) {
    console.error(`rollback_blocked_by_migration: before=${migrationBefore ?? 'unreadable'} after=${migrationAfter ?? 'unreadable'}${fromVersion === null ? ' (there is no previous version)' : ''}`);
    await log('rollback_blocked_by_migration', `${verifyFailure.code};before=${migrationBefore};after=${migrationAfter}`);
    return 1;
  }
  console.log(`Schema migration is unchanged (${migrationAfter}): rolling back.`);
  if (findAppProcesses(await listProcesses(), { installDir, ownPid: process.pid }).length > 0) {
    sendCommand(installExe, ['--quit']);
    if (!(await waitForNoAppProcesses(installDir, 'Waiting for the new app to exit', ROLLBACK_QUIT_TIMEOUT_MS))) {
      console.error('The new app did not exit in 10 minutes. Close it by hand, then restore the previous folder by hand.');
      await log('rollback_failed', `${verifyFailure.code};quit_timeout`);
      return 1;
    }
  }
  try { await swapBack({ installDir }); } catch (error) {
    console.error(`Rollback failed: ${error.message}${error.oldExeRestored === false ? ` MANUAL ACTION: move "${installDir}-previous" "${installDir}" (after you move away or delete "${installDir}")` : ''}`);
    await log('rollback_failed', `${verifyFailure.code};${error.message}`);
    return 1;
  }
  startApp(installExe);
  console.error(`Rolled back to ${fromVersion}. The failed version is in ${installDir}-failed`);
  await log('rolled_back', verifyFailure.code);
  return 1;
}

/** Returns { ok: true, knownRows } when the new version is verified, or { ok: false, code, reason }. */
async function verifyNewVersion({ installExe, packageVersion, startedAt }) {
  const installedVersion = await readExeVersion(installExe);
  if (!printGuard(`installed exe version equals package version (${installedVersion})`, checkVersionMatch(installedVersion, packageVersion))) {
    return { ok: false, code: 'verify_failed_version', reason: 'the installed exe version is wrong' };
  }
  let uptimeReported = false;
  while (Date.now() - startedAt.getTime() < AUDIT_WINDOW_MS) {
    await delay(5_000);
    if (!hasMainProcess(await listProcesses(), installExe)) {
      return { ok: false, code: 'verify_failed_exited', reason: `the new version stopped after ${Math.round((Date.now() - startedAt.getTime()) / 1000)} s` };
    }
    if (!uptimeReported && Date.now() - startedAt.getTime() >= UPTIME_MS) { uptimeReported = true; console.log(`PASS  the new version stays up for ${UPTIME_MS / 1000} s`); }
  }
  let audit;
  try { audit = classifyAuditRows(await readAuditFailures(startedAt.toISOString())); } catch (error) {
    return { ok: false, code: 'verify_failed_audit_unreadable', reason: `the audit check could not run: ${error.message}` };
  }
  for (const row of audit.known) console.log(`NOTE  known startup record ${row.action} ${row.diagnostic_operation}/${row.diagnostic_stage}/${row.diagnostic_detail} (audit_id ${row.audit_id}), not a failure`);
  if (!audit.ok) {
    for (const row of audit.failures) console.error(`FAIL  audit_id ${row.audit_id} ${row.action} error_code=${row.error_code ?? '-'} result_code=${row.result_code ?? '-'}`);
    return { ok: false, code: 'verify_failed_audit', reason: `${audit.failures.length} new failure or error row(s) in audit_logs` };
  }
  console.log('PASS  no new failure or error rows in audit_logs');
  return { ok: true, knownRows: audit.known.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2)).catch((error) => { console.error(`Deploy failed: ${error.stack ?? error}`); return 1; });
}
