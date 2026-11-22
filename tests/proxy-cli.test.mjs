import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, stat, symlink, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
const exec = promisify(execFile);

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
  const run = runCli('spicy-proxy.mjs', port);
  const cli = command => run(command, '--state-dir', directory);
  t.after(async () => { await cli('stop').catch(()=>{}); await rm(directory,{recursive:true,force:true}); });
  await assert.rejects(cli('status'), e => e.code === 1);
  assert.match((await cli('start')).stdout,/Started/);
  const saved = await readFile(statePath,'utf8');
  assert.match((await cli('status')).stdout,/managed by this CLI/);
  assert.match((await cli('start')).stdout,/Already running/);
  assert.equal(await readFile(statePath,'utf8'),saved);
  // A stale file must not authorize shutdown of a different relay instance.
  await writeFile(statePath,JSON.stringify({...JSON.parse(saved),instance:'stale'}));
  try {
    await assert.rejects(cli('stop'),/not managed/);
    assert.match((await cli('status')).stdout,/unmanaged/);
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
