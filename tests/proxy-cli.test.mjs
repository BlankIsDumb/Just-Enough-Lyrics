import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rename, stat, symlink, utimes, writeFile, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
const exec = promisify(execFile);
const refreshMs = 200;
const refreshEnv = {JEL_SPICY_RELAY_REFRESH_MS:String(refreshMs)};

async function freePort() {
  const reservation = http.createServer();
  await new Promise(resolve => reservation.listen(0,'127.0.0.1',resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  return port === 8967 ? freePort() : port;
}

function defaultStatePaths(directory) {
  const windows = process.platform === 'win32';
  const env = windows ? {...process.env, TEMP:directory, TMP:directory} : {...process.env, TMPDIR:directory};
  const root = path.join(directory, windows ? 'just-enough-lyrics' : `just-enough-lyrics-${process.getuid()}`);
  return {env, root, stateDir:path.join(root, 'spicy-relay')};
}

function runCli(script, port, env = process.env) {
  return (command, ...options) => exec(process.execPath, [script, command, '--port', String(port), ...options], {
    env, timeout:15000, windowsHide:true,
  });
}

test('proxy CLI start/status/duplicate start/stop and stale ownership are safe', async t => {
  const port = await freePort();
  const directory = await mkdtemp(path.join(os.tmpdir(),'bl-proxy-test-'));
  const statePath = path.join(directory,`relay-${port}.json`);
  const run = runCli('spicy-proxy.mjs', port, {...process.env, ...refreshEnv});
  const cli = command => run(command, '--state-dir', directory);
  t.after(async () => { await cli('stop').catch(()=>{}); await rm(directory,{recursive:true,force:true}); });
  await assert.rejects(cli('status'), e => e.code === 1);
  assert.match((await cli('start')).stdout,/Started/);
  const saved = await readFile(statePath,'utf8');
  assert.match((await cli('status')).stdout,/managed by this CLI/);
  assert.match((await cli('start')).stdout,/Already running/);
  assert.equal(await readFile(statePath,'utf8'),saved);
  // Install another instance's file atomically so a pending tick can only touch the old file.
  const foreign = JSON.stringify({...JSON.parse(saved),instance:'stale'});
  const replacement = path.join(directory, 'replacement.json');
  const oldTime = new Date('2020-01-01T00:00:00Z');
  await writeFile(replacement, foreign, {mode:0o600});
  await utimes(replacement, oldTime, oldTime);
  await rename(replacement, statePath);
  try {
    await delay(refreshMs * 3);
    await assert.rejects(cli('stop'),/not managed/);
    assert.match((await cli('status')).stdout,/unmanaged/);
    assert.equal(await readFile(statePath, 'utf8'), foreign);
    assert.equal((await stat(statePath)).mtimeMs, oldTime.getTime());
  } finally { await writeFile(statePath,saved); }
  const denied = await fetch(`http://127.0.0.1:${port}/control/stop`, {method:'POST',headers:{Origin:'https://xpui.app.spotify.com','X-Relay-Control':JSON.parse(saved).secret}});
  assert.equal(denied.status,403);
  assert.match((await cli('stop')).stdout,/Stopped/);
  assert.match((await cli('stop')).stdout,/Already stopped/);
  await assert.rejects(cli('status'),e=>e.code===1);
});

test('proxy CLI uses the per-user temp directory for default state and logs', async t => {
  const port = await freePort();
  const directory = await mkdtemp(path.join(os.tmpdir(), 'bl-proxy-default-'));
  const {env, stateDir} = defaultStatePaths(directory);
  const cli = runCli('spicy-proxy.mjs', port, env);
  const statePath = path.join(stateDir, `relay-${port}.json`);
  const logPath = path.join(stateDir, `relay-${port}.log`);
  t.after(async () => { await cli('stop').catch(() => {}); await rm(directory, {recursive:true, force:true}); });

  const {stdout:help} = await cli('help');
  assert.ok(help.includes(`Default state folder: ${stateDir}`));
  assert.match(help, /--state-dir PATH/);
  assert.match(help, /Default port 8967 is required by Just Enough Lyrics/);

  const {stdout:started} = await cli('start');
  assert.match(started, /Started/);
  assert.ok(started.includes(`Log: ${logPath}`));
  assert.ok((await stat(statePath)).isFile());
  assert.ok((await stat(logPath)).isFile());

  const {stdout:status} = await cli('status');
  assert.match(status, /managed by this CLI/);
  assert.ok(status.includes(statePath));
  assert.match((await cli('stop')).stdout, /Stopped/);
  await assert.rejects(stat(statePath), {code:'ENOENT'});
});

test('proxy CLI refreshes temp state and repairs it when deleted', async t => {
  const port = await freePort();
  const directory = await mkdtemp(path.join(os.tmpdir(), 'bl-proxy-refresh-'));
  const {env, stateDir} = defaultStatePaths(directory);
  const cli = runCli('spicy-proxy.mjs', port, {...env, ...refreshEnv});
  const statePath = path.join(stateDir, `relay-${port}.json`);
  const logPath = path.join(stateDir, `relay-${port}.log`);
  t.after(async () => { await cli('stop').catch(() => {}); await rm(directory, {recursive:true, force:true}); });

  const waitForRefresh = async (check, message) => {
    const deadline = performance.now() + 5 * refreshMs;
    do {
      if (await check()) return;
      await delay(25);
    } while (performance.now() < deadline);
    assert.fail(message);
  };
  assert.match((await cli('start')).stdout, /Started/);
  const saved = await readFile(statePath, 'utf8');
  const oldTime = new Date('2020-01-01T00:00:00Z');
  const paths = [statePath, logPath, stateDir];
  for (const file of paths) await utimes(file, oldTime, oldTime);
  await waitForRefresh(async () => {
    const times = await Promise.all(paths.map(file => stat(file)));
    return times.every(info => info.mtimeMs > oldTime.getTime() && info.atimeMs > oldTime.getTime());
  }, 'Expected the state file, log, and state directory timestamps to refresh');
  assert.equal(await readFile(statePath, 'utf8'), saved);

  await rm(statePath);
  try {
    await waitForRefresh(async () => {
      try { return await readFile(statePath, 'utf8') === saved; }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return false;
      }
    }, 'Expected the original state to be recreated');
  } catch (error) {
    // Restore the control secret so the cleanup hook can still stop the test relay.
    await writeFile(statePath, saved, {mode:0o600});
    throw error;
  }
  assert.match((await cli('status')).stdout, /managed by this CLI/);
  assert.match((await cli('stop')).stdout, /Stopped/);
  await delay(refreshMs * 2);
  await assert.rejects(stat(statePath), {code:'ENOENT'});
});

test('proxy CLI reads legacy state only when the default file is missing and no override is given', async t => {
  const port = await freePort();
  const directory = await mkdtemp(path.join(os.tmpdir(), 'bl-proxy-legacy-'));
  const {env, stateDir} = defaultStatePaths(directory);
  const script = path.join(directory, 'spicy-proxy.mjs');
  const cli = runCli(script, port, env);
  const legacyDir = path.join(directory, 'local-backups', 'spicy-proxy');
  const legacy = command => cli(command, '--state-dir', legacyDir);
  t.after(async () => { await legacy('stop').catch(() => {}); await rm(directory, {recursive:true, force:true}); });
  await mkdir(path.join(directory, 'scripts'));
  await copyFile('spicy-proxy.mjs', script);
  await copyFile('scripts/spicy-relay.mjs', path.join(directory, 'scripts', 'spicy-relay.mjs'));

  assert.match((await legacy('start')).stdout, /Started/);
  const stateName = `relay-${port}.json`;
  const logName = `relay-${port}.log`;
  const legacyState = path.join(legacyDir, stateName);
  const legacyLog = path.join(legacyDir, logName);
  const saved = await readFile(legacyState, 'utf8');
  const log = await readFile(legacyLog, 'utf8');

  const {stdout:status} = await cli('status');
  assert.match(status, /managed by this CLI/);
  assert.ok(status.includes(legacyState));
  const {stdout:duplicate} = await cli('start');
  assert.match(duplicate, /Already running/);
  assert.doesNotMatch(duplicate, /unmanaged/);
  await assert.rejects(stat(stateDir), {code:'ENOENT'});

  const explicit = command => cli(command, '--state-dir', path.join(directory, 'override'));
  assert.match((await explicit('status')).stdout, /unmanaged/);
  await assert.rejects(explicit('stop'), /not managed/);

  await mkdir(stateDir, {recursive:true, mode:0o700});
  const defaultState = path.join(stateDir, stateName);
  await writeFile(defaultState, 'invalid JSON', {mode:0o600});
  assert.match((await cli('status')).stdout, /unmanaged/);
  await rm(defaultState);

  assert.deepEqual((await readdir(legacyDir)).sort(), [stateName, logName].sort());
  assert.equal(await readFile(legacyState, 'utf8'), saved);
  assert.equal(await readFile(legacyLog, 'utf8'), log);
  assert.match((await cli('stop')).stdout, /Stopped/);
  assert.deepEqual(await readdir(legacyDir), [logName]);
  assert.equal(await readFile(legacyLog, 'utf8'), log);
});

for (const unsafe of ['symlink', 'group/other permissions']) {
  test(`proxy CLI refuses a default state parent with ${unsafe}`, {skip:process.platform === 'win32'}, async t => {
    const port = await freePort();
    const directory = await mkdtemp(path.join(os.tmpdir(), 'bl-proxy-unsafe-'));
    const {env, root} = defaultStatePaths(directory);
    const cli = runCli('spicy-proxy.mjs', port, env);
    t.after(async () => { await cli('stop').catch(() => {}); await rm(directory, {recursive:true, force:true}); });
    let target = root;
    if (unsafe === 'symlink') {
      target = path.join(directory, 'target');
      await mkdir(target, {mode:0o700});
      await symlink(target, root, 'dir');
    } else {
      await mkdir(root, {mode:0o700});
      await chmod(root, 0o755);
    }

    for (const command of ['start', 'run']) {
      await assert.rejects(cli(command), error => {
        assert.equal(error.code, 1);
        assert.match(error.stderr, /Unsafe default state directory/);
        assert.ok(error.stderr.includes(root));
        assert.match(error.stderr, /--state-dir/);
        return true;
      });
    }
    assert.deepEqual(await readdir(target), []);
    if (unsafe !== 'symlink') assert.equal((await stat(root)).mode & 0o777, 0o755);
  });
}
