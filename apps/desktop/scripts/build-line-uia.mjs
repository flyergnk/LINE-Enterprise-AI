import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { access, copyFile, mkdir, open, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('LineUia requires Windows x64.');

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const systemRoot = await realpath(process.env.SystemRoot ?? 'C:\\Windows');
const frameworkRoot = path.join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const compiler = await realpath(path.join(frameworkRoot, 'csc.exe'));
if (path.dirname(compiler).toLowerCase() !== frameworkRoot.toLowerCase() || (await readFile(compiler)).subarray(0, 2).toString() !== 'MZ') {
  throw new Error('A trusted Windows .NET Framework x64 compiler is required.');
}
const wpfRoot = path.join(frameworkRoot, 'WPF');
// LineUia.Call.cs uses Windows.Media.Ocr (WinRT). Build time needs the Windows SDK union metadata and the .NET Framework System.Runtime facade.
const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
const winmd = await newestFile(path.join(programFilesX86, 'Windows Kits', '10', 'UnionMetadata'), /^\d+(\.\d+){3}$/, 'Windows.winmd', 'Windows SDK Windows.winmd');
const facade = await newestFile(path.join(programFilesX86, 'Reference Assemblies', 'Microsoft', 'Framework', '.NETFramework'), /^v4(\.\d+)+$/, path.join('Facades', 'System.Runtime.dll'), '.NET Framework Developer Pack System.Runtime facade');

const sourceRoot = path.join(desktopRoot, 'native', 'line-uia');
const outputRoot = path.join(desktopRoot, 'dist', 'line-uia', 'v1');
const exeOutput = path.join(outputRoot, 'LineUia.exe');
const whitelistOutput = path.join(outputRoot, 'uia-whitelist.json');
const releaseLock = await acquireBuildLock(path.join(desktopRoot, 'dist', '.line-uia-build.lock'));
try {
  // The output folder holds only the files of this build: a stale file makes resources.ts refuse each request.
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });
  execFileSync(compiler, [
    '/nologo', '/target:exe', '/platform:x64', '/optimize+', '/nowarn:1701',
    `/out:${exeOutput}`,
    `/reference:${path.join(frameworkRoot, 'System.Web.Extensions.dll')}`,
    `/reference:${path.join(wpfRoot, 'UIAutomationClient.dll')}`,
    `/reference:${path.join(wpfRoot, 'UIAutomationTypes.dll')}`,
    `/reference:${path.join(wpfRoot, 'WindowsBase.dll')}`,
    `/reference:${path.join(frameworkRoot, 'System.Drawing.dll')}`,
    `/reference:${path.join(frameworkRoot, 'System.Runtime.WindowsRuntime.dll')}`,
    `/reference:${facade}`,
    `/reference:${winmd}`,
    ...['LineUia.cs', 'LineUia.Locate.cs', 'LineUia.Act.cs', 'LineUia.Check.cs', 'LineUia.Call.cs', 'LineUia.Delete.cs', 'LineUia.Mention.cs']
      .map((name) => path.join(sourceRoot, name)),
  ], { shell: false, windowsHide: true, stdio: 'inherit', env: { SystemRoot: systemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP } });

  await copyFile(path.join(sourceRoot, 'uia-whitelist.json'), whitelistOutput);

  const files = {};
  for (const filename of [exeOutput, whitelistOutput]) {
    const bytes = await readFile(filename);
    files[path.basename(filename)] = { bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  await writeFile(path.join(outputRoot, 'manifest.json'), `${JSON.stringify({ schemaVersion: 1, candidateVersion: 'v1', capability: 'official_line_uia', files }, null, 2)}\n`, { flag: 'w' });
  process.stdout.write('Built and staged LineUia.\n');
} finally {
  await releaseLock();
}

async function newestFile(root, folderPattern, relativeFile, prerequisite) {
  let folders;
  try {
    folders = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && folderPattern.test(entry.name)).map((entry) => entry.name);
  } catch (error) {
    throw new Error(`${prerequisite} not found under ${root} (${error.code ?? 'read failed'})`);
  }
  const version = (name) => name.replace(/^v/, '').split('.').map(Number);
  folders.sort((a, b) => {
    const left = version(a);
    const right = version(b);
    for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
      const delta = (right[i] ?? 0) - (left[i] ?? 0);
      if (delta !== 0) return delta;
    }
    return 0;
  });
  for (const folder of folders) {
    const candidate = path.join(root, folder, relativeFile);
    try {
      await access(candidate);
      return candidate;
    } catch { /* try the next folder */ }
  }
  throw new Error(`${prerequisite} not found under ${root}`);
}

async function acquireBuildLock(lockPath) {
  await mkdir(path.dirname(lockPath), { recursive: true });
  const token = `${process.pid}:${randomUUID()}`;
  const timeoutAt = Date.now() + 30_000;
  while (Date.now() < timeoutAt) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.writeFile(token);
      await handle.close();
      return async () => {
        if (await readFile(lockPath, 'utf8').then((value) => value === token, () => false)) await rm(lockPath, { force: true });
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const holder = await readFile(lockPath, 'utf8').catch(() => '');
      const processId = Number(holder.split(':', 1)[0]);
      let alive = Number.isSafeInteger(processId) && processId > 0;
      if (alive) {
        try { process.kill(processId, 0); }
        catch (probeError) { if (probeError?.code === 'ESRCH') alive = false; }
      }
      if (!alive) await rm(lockPath, { force: true });
      else await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('Timed out waiting for the LineUia build lock.');
}
