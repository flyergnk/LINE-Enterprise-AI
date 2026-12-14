import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_INSTALL_DIR, EXECUTABLE_NAME, checkBranch, checkCleanTree, checkSourceFolder, checkVersionMatch,
  classifyAuditRows, findAppProcesses, findInstallBridges, formatDeployLogLine, hasMainProcess, normalizeVersion, resolveInstallDir,
  stageBuild, swapBack, swapInstall,
} from './deploy.mjs';

const mainWorkingTree = { mainDir: 'D:\\LINEJS-dev\\main', gitTopLevel: 'D:/LINEJS-dev', gitDir: 'D:/LINEJS-dev/.git', gitCommonDir: 'D:/LINEJS-dev/.git' };

test('source folder: only main of the main working tree passes', () => {
  assert.equal(checkSourceFolder(mainWorkingTree).ok, true);
  assert.equal(checkSourceFolder({ ...mainWorkingTree, mainDir: 'D:\\LINEJS-dev\\.worktrees\\ui\\main', gitTopLevel: 'D:/LINEJS-dev/.worktrees/ui',
    gitDir: 'D:/LINEJS-dev/.git/worktrees/ui', gitCommonDir: 'D:/LINEJS-dev/.git' }).ok, false);
  assert.equal(checkSourceFolder({ ...mainWorkingTree, gitDir: 'D:/LINEJS-dev/.git/worktrees/ui' }).ok, false);
  assert.equal(checkSourceFolder({ ...mainWorkingTree, mainDir: 'D:\\LINEJS-dev\\other' }).ok, false);
  assert.equal(checkSourceFolder({ ...mainWorkingTree, mainDir: 'D:\\elsewhere\\main' }).ok, false);
  assert.equal(checkSourceFolder({ ...mainWorkingTree, gitTopLevel: undefined }).ok, false);
});

test('branch: only main passes', () => {
  assert.equal(checkBranch('main').ok, true);
  assert.equal(checkBranch('Saxo/feature').ok, false);
  assert.equal(checkBranch('HEAD').ok, false);
});

test('clean tree: any tracked change fails', () => {
  assert.equal(checkCleanTree('').ok, true);
  assert.equal(checkCleanTree('\n').ok, true);
  assert.equal(checkCleanTree(' M main/package.json\n').ok, false);
  assert.match(checkCleanTree(' M a\n?? b\n').reason, /^2 changed or untracked/);
});

test('version match: 4-part exe version equals 3-part package version', () => {
  assert.equal(normalizeVersion('1.0.563.0'), '1.0.563');
  assert.equal(checkVersionMatch('1.0.563.0', '1.0.563').ok, true);
  assert.equal(checkVersionMatch('1.0.563', '1.0.563').ok, true);
  assert.equal(checkVersionMatch('1.0.561.0', '1.0.563').ok, false);
  assert.equal(checkVersionMatch('1.0.563.1', '1.0.563').ok, false);
  assert.equal(checkVersionMatch(null, '1.0.563').ok, false);
});

test('install folder: one default, environment override', () => {
  assert.equal(resolveInstallDir({}), DEFAULT_INSTALL_DIR);
  assert.equal(resolveInstallDir({ LINEJS_INSTALL_DIR: ' ' }), DEFAULT_INSTALL_DIR);
  assert.equal(resolveInstallDir({ LINEJS_INSTALL_DIR: 'C:\\Temp\\app' }), 'C:\\Temp\\app');
});

test('app processes: the app exe in any folder, dev Electron by command line, and their children', () => {
  const installDir = 'C:\\Program Files\\LINE Agent Assistant';
  const processes = [
    { pid: 1, parentPid: 100, name: 'LINE Agent Assistant.exe', exePath: `${installDir}\\LINE Agent Assistant.exe`, commandLine: '' },
    { pid: 2, parentPid: 1, name: 'ExternalReaderBridge.exe', exePath: `${installDir}\\resources\\app.asar.unpacked\\ExternalReaderBridge.exe`, commandLine: '' },
    { pid: 3, parentPid: 100, name: 'electron.exe', exePath: 'D:\\LINEJS-dev\\main\\node_modules\\electron\\dist\\electron.exe', commandLine: 'electron.exe D:\\LINEJS-dev\\main\\apps\\desktop' },
    { pid: 4, parentPid: 100, name: 'LINE Agent Assistant.exe', exePath: 'E:\\other\\LINE Agent Assistant.exe', commandLine: '' },
    { pid: 5, parentPid: 100, name: 'node.exe', exePath: 'C:\\Program Files\\nodejs\\node.exe', commandLine: 'node' },
    { pid: 6, parentPid: 100, name: 'electron.exe', exePath: 'C:\\x\\node_modules\\electron\\dist\\electron.exe', commandLine: 'electron.exe other-app' },
    { pid: 7, parentPid: 3, name: 'electron.exe', exePath: null, commandLine: '--type=renderer' },
    { pid: 8, parentPid: 100, name: 'LINE Agent Assistant.exe', exePath: null, commandLine: '' },
  ];
  assert.deepEqual(findAppProcesses(processes, { installDir, ownPid: 8 }).map((proc) => proc.pid), [1, 2, 3, 4, 7]);
});

test('app processes: an MCP bridge is never an app process, also with apps\\desktop in its command line', () => {
  const installDir = 'C:\\Program Files\\LINE Agent Assistant';
  const processes = [
    { pid: 1, parentPid: 100, name: 'electron.exe', exePath: 'D:\\LINEJS-dev\\main\\node_modules\\electron\\dist\\electron.exe', commandLine: 'electron.exe D:\\LINEJS-dev\\main\\apps\\desktop\\dist\\mcp-stdio-bridge.js' },
    { pid: 2, parentPid: 1, name: 'node.exe', exePath: null, commandLine: 'node mcp-stdio-bridge.js' },
    { pid: 3, parentPid: 100, name: 'LINE Agent Assistant.exe', exePath: `${installDir}\\LINE Agent Assistant.exe`, commandLine: `"${installDir}\\LINE Agent Assistant.exe" ${installDir}\\resources\\app.asar.unpacked\\dist\\mcp-stdio-bridge.js` },
  ];
  assert.deepEqual(findAppProcesses(processes, { installDir }), []);
});

test('install bridges: a bridge from the install folder is found, a bridge from another folder is not', () => {
  const installDir = 'C:\\Program Files\\LINE Agent Assistant';
  const processes = [
    { pid: 1, parentPid: 100, name: 'LINE Agent Assistant.exe', exePath: `${installDir}\\LINE Agent Assistant.exe`, commandLine: `"${installDir}\\LINE Agent Assistant.exe" "${installDir}\\resources\\app.asar.unpacked\\dist\\mcp-stdio-bridge.js"` },
    { pid: 2, parentPid: 100, name: 'electron.exe', exePath: 'D:\\LINEJS-dev\\main\\node_modules\\electron\\dist\\electron.exe', commandLine: 'electron.exe D:\\LINEJS-dev\\main\\apps\\desktop\\dist\\mcp-stdio-bridge.js' },
    { pid: 3, parentPid: 100, name: 'LINE Agent Assistant.exe', exePath: `${installDir}\\LINE Agent Assistant.exe`, commandLine: `"${installDir}\\LINE Agent Assistant.exe"` },
    { pid: 4, parentPid: 100, name: 'LINE Agent Assistant.exe', exePath: `${installDir}\\LINE Agent Assistant.exe`, commandLine: `"${installDir}\\LINE Agent Assistant.exe" mcp-stdio-bridge.js` },
  ];
  assert.deepEqual(findInstallBridges(processes, { installDir, ownPid: 4 }).map((proc) => proc.pid), [1]);
});

test('main process: child Electron processes do not count', () => {
  const exe = 'C:\\Program Files\\LINE Agent Assistant\\LINE Agent Assistant.exe';
  assert.equal(hasMainProcess([{ exePath: exe, commandLine: `"${exe}" --type=renderer` }], exe), false);
  assert.equal(hasMainProcess([{ exePath: exe, commandLine: `"${exe}"` }], exe), true);
  assert.equal(hasMainProcess([], exe), false);
});

test('audit rows: the known INVALID_ID startup record is reported, every other row fails', () => {
  const known = { audit_id: 1, action: 'runtime_error', error_code: 'UNKNOWN', diagnostic_operation: 'attachment', diagnostic_stage: 'store', diagnostic_detail: 'code:INVALID_ID' };
  const other = { ...known, audit_id: 2, diagnostic_detail: 'code:OTHER' };
  const otherAction = { ...known, audit_id: 3, action: 'worker_operation_error' };
  assert.deepEqual(classifyAuditRows([]), { known: [], failures: [], ok: true });
  assert.deepEqual(classifyAuditRows([known]), { known: [known], failures: [], ok: true });
  assert.equal(classifyAuditRows([known, other]).ok, false);
  assert.deepEqual(classifyAuditRows([known, other, otherAction]).failures, [other, otherAction]);
});

test('deploy log line: one tab-separated line with time, versions, commit and result', () => {
  const line = formatDeployLogLine({ time: '2026-12-15T00:00:00.000Z', from: '1.0.561', to: '1.0.563', commit: 'abc123', result: 'ok' });
  assert.equal(line, '2026-12-15T00:00:00.000Z\tfrom=1.0.561\tto=1.0.563\tcommit=abc123\tresult=ok');
  assert.equal(formatDeployLogLine({ time: 't', from: null, to: '1', commit: 'c', result: 'build_failed' }), 't\tfrom=none\tto=1\tcommit=c\tresult=build_failed');
});

// Folder swap: every step can throw; the old exe must be back at installDir after the undo.
async function makeFolders({ withPrevious = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'deploy-test-'));
  const installDir = path.join(root, 'app');
  const put = async (dir, text) => { await mkdir(dir, { recursive: true }); await writeFile(path.join(dir, EXECUTABLE_NAME), text); };
  await put(installDir, 'old');
  await put(`${installDir}-next`, 'new');
  if (withPrevious) await put(`${installDir}-previous`, 'prev');
  return { root, installDir, read: (dir) => readFile(path.join(dir, EXECUTABLE_NAME), 'utf8').catch(() => null) };
}

/** Real file functions; the named function throws on the listed call numbers (1-based). */
function opsFailing(name, calls) {
  const real = { rename, rm, cp, stat, readdir };
  let count = 0;
  const ops = { ...real, sleep: async () => undefined };
  ops[name] = async (...args) => {
    count += 1;
    if (calls.includes(count)) throw Object.assign(new Error(`injected ${name} failure ${count}`), { code: 'EPERM' });
    return real[name](...args);
  };
  return ops;
}

test('swap: success moves install to -previous and -next to install, and removes the old -previous', async (t) => {
  const { root, installDir, read } = await makeFolders({ withPrevious: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  await swapInstall({ installDir, ops: opsFailing('rm', []), attempts: 1 });
  assert.equal(await read(installDir), 'new');
  assert.equal(await read(`${installDir}-previous`), 'old');
  assert.equal(await read(`${installDir}-previous-old`), null);
  assert.equal(await read(`${installDir}-next`), null);
});

for (const withPrevious of [false, true]) {
  const steps = withPrevious ? 3 : 2;
  for (let failAt = 1; failAt <= steps; failAt += 1) {
    test(`swap: rename ${failAt} of ${steps} throws (previous ${withPrevious ? 'exists' : 'missing'}): the old exe is at installDir after the undo`, async (t) => {
      const { root, installDir, read } = await makeFolders({ withPrevious });
      t.after(() => rm(root, { recursive: true, force: true }));
      await assert.rejects(swapInstall({ installDir, ops: opsFailing('rename', [failAt]), attempts: 1 }), /injected rename failure/);
      assert.equal(await read(installDir), 'old');
      assert.equal(await read(`${installDir}-next`), 'new');
      assert.equal(await read(`${installDir}-previous`), withPrevious ? 'prev' : null);
      assert.equal(await read(`${installDir}-previous-old`), null);
    });
  }
}

test('swap: when the undo rename also throws, nothing is deleted and the manual command is given', async (t) => {
  const { root, installDir, read } = await makeFolders();
  t.after(() => rm(root, { recursive: true, force: true }));
  // Call 1 install -> previous works; call 2 next -> install throws; call 3 the undo throws.
  const error = await swapInstall({ installDir, ops: opsFailing('rename', [2, 3]), attempts: 1 }).catch((caught) => caught);
  assert.equal(error.oldExeRestored, false);
  assert.deepEqual(error.manualCommands, [`move "${installDir}-previous" "${installDir}"`]);
  assert.match(error.message, /Run by hand/);
  assert.equal(await read(`${installDir}-previous`), 'old');
  assert.equal(await read(`${installDir}-next`), 'new');
});

test('swap: an rm failure after the renames does not undo the install', async (t) => {
  const { root, installDir, read } = await makeFolders({ withPrevious: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  await swapInstall({ installDir, ops: opsFailing('rm', [1]), attempts: 1 });
  assert.equal(await read(installDir), 'new');
});

test('stage: a cp, stat or version failure removes only the -next copy and leaves the install', async (t) => {
  for (const [name, calls, readVersion] of [['cp', [1], undefined], ['stat', [1], undefined], ['stat', [2], undefined], ['rm', [], async () => '0.0.1']]) {
    const { root, installDir, read } = await makeFolders();
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = path.join(root, 'build');
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, EXECUTABLE_NAME), 'newer');
    await rm(`${installDir}-next`, { recursive: true, force: true });
    await assert.rejects(stageBuild({ source, installDir, ops: opsFailing(name, calls), readVersion, packageVersion: '1.0.9' }));
    assert.equal(await read(installDir), 'old');
    assert.equal(await read(`${installDir}-next`), null);
  }
});

test('swap back: a failing second rename returns the failed version to installDir', async (t) => {
  const { root, installDir, read } = await makeFolders({ withPrevious: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(swapBack({ installDir, ops: opsFailing('rename', [2]), attempts: 1 }), /injected rename failure/);
  assert.equal(await read(installDir), 'old');
  assert.equal(await read(`${installDir}-previous`), 'prev');
  await swapBack({ installDir, ops: opsFailing('rename', []), attempts: 1 });
  assert.equal(await read(installDir), 'prev');
  assert.equal(await read(`${installDir}-failed`), 'old');
});
