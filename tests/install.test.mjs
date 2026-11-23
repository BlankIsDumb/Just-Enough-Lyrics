import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, copyFile, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { wrapBundle } from '../scripts/bundle-wrapper.mjs';
const exec = promisify(execFile);
const canonicalName = 'just-enough-lyrics.mjs';
const localBuild = wrapBundle(`globalThis.JustEnoughLyrics = { version: '6.1.0' };`, '');
const installedJelBuild = wrapBundle(`globalThis.JustEnoughLyrics = { version: '6.0.0' };`, '');
const oldBuild = '// BeautifulLyricsLocal version 5.1.0-local.5 previous fixture';

// Execute the real installer against an isolated fake CLI, never the user's
// Spicetify installation. Child PowerShell owns all fake commands and paths.
const fakeCLI = `
function global:spicetify {
  $global:LASTEXITCODE=0
  $state=Get-Content -LiteralPath $env:JEL_TEST_CONFIG -Raw | ConvertFrom-Json
  $command=$args -join ' '
  Add-Content -LiteralPath $env:JEL_TEST_LOG -Value $command
  if ($command -eq '-c') { return $env:JEL_TEST_CONFIG }
  if ($command -eq 'path userdata') { return $env:JEL_TEST_USERDATA }
  if ($command -eq 'path -e root') { return $env:JEL_TEST_ROOT }
  if ($args[0] -eq 'path' -and $args[1] -eq '-e') {
    $userCopy=Join-Path (Join-Path $env:JEL_TEST_USERDATA 'Extensions') $args[2]
    $rootCopy=Join-Path $env:JEL_TEST_ROOT $args[2]
    if ($env:JEL_TEST_FAIL -eq 'resolution' -and $args[2] -eq 'just-enough-lyrics.mjs') { return $rootCopy }
    if (Test-Path -LiteralPath $userCopy -PathType Leaf) { return $userCopy }
    if (Test-Path -LiteralPath $rootCopy -PathType Leaf) { return $rootCopy }
    $global:LASTEXITCODE=1
    return
  }
  if ($args[0] -eq 'config') {
    $field=$args[1]
    if ($args.Count -eq 2) { return $state.$field }
    if ($env:JEL_TEST_FAIL -eq 'config') { Add-Content -LiteralPath $env:JEL_TEST_LOG -Value 'INJECTED config'; $global:LASTEXITCODE=1; return }
    $list=@($state.extensions -split '\\|' | Where-Object { $_ })
    $value=$args[2]
    if ($value.EndsWith('-')) { $list=@($list | Where-Object { $_ -ne $value.Substring(0,$value.Length-1) }) }
    elseif ($value -notin $list) { $list+= $value }
    $state.extensions=$list -join '|'
    if ($env:JEL_TEST_FAIL -eq 'preservation') { Add-Content -LiteralPath $env:JEL_TEST_LOG -Value 'INJECTED preservation'; $state.current_theme='wrong-theme' }
    $state | ConvertTo-Json | Set-Content -LiteralPath $env:JEL_TEST_CONFIG
    return
  }
  if ($env:JEL_TEST_FAIL -eq 'apply' -and -not (Test-Path -LiteralPath ($env:JEL_TEST_LOG+'.failed'))) {
    Set-Content -LiteralPath ($env:JEL_TEST_LOG+'.failed') -Value 'once'
    Add-Content -LiteralPath $env:JEL_TEST_LOG -Value 'INJECTED apply'
    $global:LASTEXITCODE=1
  }
}
& $env:JEL_TEST_INSTALLER
`;

async function fixture(t, { names = ['other.js', 'beautiful-lyrics-local.mjs'], fail = '', old = oldBuild, canonical, scheme = 'tuyu',
  createExtensions = true, retiredInRoot = false, rootFiles = {} } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'jel-install-'));
  // Resolve/verify before recursive cleanup; the target is this one test's
  // freshly created directory, never a user-supplied or broad computed path.
  const resolved = path.resolve(directory);
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('jel-install-'));
  t.after(() => rm(resolved, { recursive: true, force: true }));
  for (const name of ['scripts', 'dist', 'userdata', 'root-extensions']) await mkdir(path.join(directory, name));
  const userdata = path.join(directory, 'userdata');
  const extensions = path.join(userdata, 'Extensions'), root = path.join(directory, 'root-extensions');
  if (createExtensions) await mkdir(extensions);
  await copyFile('scripts/install.ps1', path.join(directory, 'scripts/install.ps1'));
  await writeFile(path.join(directory, 'dist', canonicalName), localBuild);
  for (const name of names) {
    if (name === canonicalName) continue;
    const retired = name.startsWith('beautiful-lyrics');
    await writeFile(path.join(retired && retiredInRoot ? root : extensions, name), retired ? old : '// unrelated');
  }
  if (canonical !== undefined) await writeFile(path.join(extensions, canonicalName), canonical);
  for (const [name, value] of Object.entries(rootFiles)) await writeFile(path.join(root, name), value);
  const config = path.join(userdata, 'config-xpui.ini');
  const original = JSON.stringify({ extensions: names.join('|'), current_theme: 'Comfy', color_scheme: scheme });
  await writeFile(config, original);
  const log = path.join(directory, 'commands.txt');
  const run = () => exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', fakeCLI], {
    timeout: 20000, windowsHide: true,
    // A pwsh parent can export its PS7 module path to Windows PowerShell 5.
    // Restore the child's own built-in modules rather than mocking hash cmdlets.
    env: { ...process.env, PSModulePath: path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules'),
      JEL_TEST_CONFIG: config, JEL_TEST_LOG: log, JEL_TEST_USERDATA: userdata, JEL_TEST_ROOT: root,
      JEL_TEST_INSTALLER: path.join(directory, 'scripts/install.ps1'), JEL_TEST_FAIL: fail },
  });
  return { directory, extensions, root, config, log, original, run };
}

test('Windows installer migrates only local fork registration and repeat update uses refresh', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t);
  await f.run();
  const config = JSON.parse(await readFile(f.config, 'utf8'));
  assert.equal(config.extensions, 'other.js|just-enough-lyrics.mjs');
  assert.equal(config.current_theme, 'Comfy');
  assert.equal(config.color_scheme, 'tuyu');
  assert.equal(await readFile(path.join(f.extensions, 'beautiful-lyrics-local.mjs'), 'utf8'), oldBuild);
  assert.equal(await readFile(path.join(f.extensions, canonicalName), 'utf8'), localBuild);
  assert.match(await readFile(f.log, 'utf8'), /apply -n\r?\npath -e just-enough-lyrics\.mjs/);
  await f.run();
  assert.match(await readFile(f.log, 'utf8'), /-e refresh -n\r?\npath -e just-enough-lyrics\.mjs/);
});

test('Windows installer backs up and refreshes an installed JEL 6.0.0 bundle', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t, { names: ['other.js', canonicalName], canonical: installedJelBuild });
  await f.run();
  assert.equal(await readFile(path.join(f.extensions, canonicalName), 'utf8'), localBuild);
  assert.equal(await readFile(f.config, 'utf8'), f.original);
  const backups = path.join(f.directory, 'local-backups');
  const [backup] = await readdir(backups);
  assert.equal(await readFile(path.join(backups, backup, canonicalName), 'utf8'), installedJelBuild);
  assert.match(await readFile(f.log, 'utf8'), /-e refresh -n\r?\npath -e just-enough-lyrics\.mjs/);
});

for (const fail of ['config', 'preservation', 'apply']) {
  test(`Windows installer restores files/config after ${fail} failure`, { skip: process.platform !== 'win32' }, async t => {
    const f = await fixture(t, { fail, canonical: oldBuild });
    await assert.rejects(f.run(), /Installation failed/);
    assert.match(await readFile(f.log, 'utf8'), new RegExp(`INJECTED ${fail}`));
    assert.equal(await readFile(f.config, 'utf8'), f.original);
    assert.equal(await readFile(path.join(f.extensions, canonicalName), 'utf8'), oldBuild);
    assert.equal((await readdir(f.extensions)).some(name => name.endsWith('.tmp')), false);
    if (fail === 'apply') assert.equal((await readFile(f.log, 'utf8')).match(/apply -n/g)?.length, 2);
  });
}

test('Windows installer leaves upstream/foreign files registered and untouched', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t, { names: ['other.js', 'beautiful-lyrics.mjs'], old: '// upstream loader',
    rootFiles: { 'beautiful-lyrics.mjs': installedJelBuild } });
  await assert.rejects(f.run(), /not a recognized local fork/);
  assert.equal(await readFile(f.config, 'utf8'), f.original);
  assert.equal(await readFile(path.join(f.extensions, 'beautiful-lyrics.mjs'), 'utf8'), '// upstream loader');
  assert.equal(await readFile(path.join(f.root, 'beautiful-lyrics.mjs'), 'utf8'), installedJelBuild);
  await assert.rejects(readFile(path.join(f.extensions, canonicalName)), /ENOENT/);
});

test('Windows installer refuses to overwrite an unrelated bundle with the canonical filename', { skip: process.platform !== 'win32' }, async t => {
  const foreignBuild = `globalThis.UnrelatedExtension = { version: '6.0.0' };`;
  const f = await fixture(t, { names: [canonicalName], canonical: foreignBuild });
  await assert.rejects(f.run(), /Refusing to replace an unrecognized/);
  assert.equal(await readFile(f.config, 'utf8'), f.original);
  assert.equal(await readFile(path.join(f.extensions, canonicalName), 'utf8'), foreignBuild);
});

test('first install failure removes new canonical file and preserves an empty color scheme', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t, { fail: 'apply', scheme: '' });
  await assert.rejects(f.run(), /Installation failed/);
  assert.match(await readFile(f.log, 'utf8'), /INJECTED apply/);
  assert.equal(await readFile(f.config, 'utf8'), f.original);
  await assert.rejects(readFile(path.join(f.extensions, canonicalName)), /ENOENT/);
});

test('Windows installer shadows an older bundled JEL copy without modifying it', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t, { names: ['other.js', canonicalName], rootFiles: { [canonicalName]: oldBuild } });
  const shadowed = path.join(f.root, canonicalName), before = await readFile(shadowed);
  const { stdout, stderr } = await f.run();
  assert.equal(await readFile(path.join(f.extensions, canonicalName), 'utf8'), localBuild);
  assert.deepEqual(await readFile(shadowed), before);
  assert.equal(stdout.split(/\r?\n/).filter(line => line.includes(shadowed)).length, 1);
  assert.equal(stderr, '');
});

test('Windows installer creates a missing user-data Extensions directory', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t, { names: [], createExtensions: false });
  await assert.rejects(readdir(f.extensions), /ENOENT/);
  await f.run();
  assert.deepEqual(await readdir(f.extensions), [canonicalName]);
  assert.equal(await readFile(path.join(f.extensions, canonicalName), 'utf8'), localBuild);
  assert.equal(JSON.parse(await readFile(f.config, 'utf8')).extensions, canonicalName);
});

test('Windows installer migrates JEL 6.0.0 registered under the old alias from the bundled folder', { skip: process.platform !== 'win32' }, async t => {
  const retired = 'beautiful-lyrics.mjs';
  const f = await fixture(t, { names: ['other.js', retired], old: installedJelBuild, retiredInRoot: true });
  const rootCopy = path.join(f.root, retired);
  await f.run();
  assert.equal(JSON.parse(await readFile(f.config, 'utf8')).extensions, 'other.js|' + canonicalName);
  const backups = path.join(f.directory, 'local-backups');
  const [backup] = await readdir(backups);
  assert.equal(await readFile(path.join(backups, backup, retired), 'utf8'), installedJelBuild);
  assert.equal(await readFile(rootCopy, 'utf8'), installedJelBuild);
  await assert.rejects(readFile(path.join(f.extensions, retired)), /ENOENT/);
});

test('Windows installer rolls back when Spicetify resolves the bundled copy after apply', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t, { fail: 'resolution', canonical: oldBuild, rootFiles: { [canonicalName]: '// bundled copy' } });
  await assert.rejects(f.run(), error => {
    assert.match(error.stderr.replace(/\r?\n/g, ''), /Installation failed.*Spicetify\s*resolved/);
    return true;
  });
  assert.equal(await readFile(f.config, 'utf8'), f.original);
  assert.equal(await readFile(path.join(f.extensions, canonicalName), 'utf8'), oldBuild);
  assert.equal(await readFile(path.join(f.root, canonicalName), 'utf8'), '// bundled copy');
  assert.equal((await readdir(f.extensions)).some(name => name.endsWith('.tmp')), false);
  assert.match(await readFile(f.log, 'utf8'), /apply -n\r?\npath -e just-enough-lyrics\.mjs\r?\napply -n/);
});
