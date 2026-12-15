import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('LineMedia requires Windows x64.');

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const systemRoot = await realpath(process.env.SystemRoot ?? 'C:\\Windows');
const frameworkRoot = path.join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const compiler = await realpath(path.join(frameworkRoot, 'csc.exe'));
if (path.dirname(compiler).toLowerCase() !== frameworkRoot.toLowerCase() || (await readFile(compiler)).subarray(0, 2).toString() !== 'MZ') {
  throw new Error('A trusted Windows .NET Framework x64 compiler is required.');
}
const wpfRoot = path.join(frameworkRoot, 'WPF');
// The Framework64\v4.0.30319 folder has no System.Speech.dll. The only copy is in the GAC (assembly\GAC_MSIL), so the build uses that path.
// (The WPF assemblies above are different: they are in Framework64\v4.0.30319\WPF.)
// The compiler reads the GAC copy as a reference only. The build does not copy it, and the manifest keeps only LineMedia.exe.
const speechAssembly = await realpath(path.join(systemRoot, 'Microsoft.NET', 'assembly', 'GAC_MSIL', 'System.Speech', 'v4.0_4.0.0.0__31bf3856ad364e35', 'System.Speech.dll'));

const sourceRoot = path.join(desktopRoot, 'native', 'line-media');
const outputRoot = path.join(desktopRoot, 'dist', 'line-media', 'v1');
const exeOutput = path.join(outputRoot, 'LineMedia.exe');
const releaseLock = await acquireBuildLock(path.join(desktopRoot, 'dist', '.line-media-build.lock'));
try {
  // The output folder holds only the files of this build: a stale file makes resources.ts refuse each start.
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });
  execFileSync(compiler, [
    '/nologo', '/target:exe', '/platform:x64', '/optimize+',
    `/out:${exeOutput}`,
    `/reference:${path.join(frameworkRoot, 'System.Web.Extensions.dll')}`,
    `/reference:${path.join(frameworkRoot, 'System.Drawing.dll')}`,
    `/reference:${speechAssembly}`,
    `/reference:${path.join(wpfRoot, 'UIAutomationClient.dll')}`,
    `/reference:${path.join(wpfRoot, 'UIAutomationTypes.dll')}`,
    `/reference:${path.join(wpfRoot, 'WindowsBase.dll')}`,
    path.join(sourceRoot, 'LineMedia.cs'),
  ], { shell: false, windowsHide: true, stdio: 'inherit', env: { SystemRoot: systemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP } });

  const files = {};
  for (const filename of [exeOutput]) {
    const bytes = await readFile(filename);
    files[path.basename(filename)] = { bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  await writeFile(path.join(outputRoot, 'manifest.json'), `${JSON.stringify({ schemaVersion: 1, candidateVersion: 'v1', capability: 'official_line_media', files }, null, 2)}\n`, { flag: 'w' });
  process.stdout.write('Built and staged LineMedia.\n');
} finally {
  await releaseLock();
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
  throw new Error('Timed out waiting for the LineMedia build lock.');
}
