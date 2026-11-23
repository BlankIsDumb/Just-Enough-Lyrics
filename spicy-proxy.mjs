#!/usr/bin/env node
// Cross-platform lifecycle manager. API keys remain in Spotify, never here.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile, unlink, open, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSpicyRelay } from './scripts/spicy-relay.mjs';

const self = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
const command = args.shift() || 'help';
let port = 8967;
let directoryOverride;
while (args.length) {
  const flag = args.shift(), value = args.shift();
  if (flag === '--port' && value && /^\d+$/.test(value)) port = Number(value);
  else if (flag === '--state-dir' && value) directoryOverride = path.resolve(value);
  else { console.error('Unknown or incomplete option. Use: node spicy-proxy.mjs help'); process.exit(2); }
}
if (port < 1 || port > 65535 || Number(process.versions.node.split('.')[0]) < 20) {
  console.error('Requires Node.js 20+ and a port from 1 to 65535.'); process.exit(2);
}
const uid = process.platform === 'win32' ? undefined : process.getuid();
const defaultRoot = path.join(os.tmpdir(), uid === undefined ? 'just-enough-lyrics' : `just-enough-lyrics-${uid}`);
const defaultDirectory = path.join(defaultRoot, 'spicy-relay');
const directory = directoryOverride ?? defaultDirectory;
const stateFile = `relay-${port}.json`;
const statePath = path.join(directory, stateFile);
const legacyStatePath = directoryOverride ? undefined : path.join(path.dirname(self), 'local-backups', 'spicy-proxy', stateFile);
const base = `http://127.0.0.1:${port}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function health() {
  try {
    const response = await fetch(base + '/health', {signal:AbortSignal.timeout(1000)});
    if (!response.ok) return {foreign:true};
    const result = await response.json();
    return result.service === 'beautiful-lyrics-spicy-relay' ? result : {foreign:true};
  } catch { return undefined; }
}
async function readState(file = statePath, fallback) {
  try {
    return {file, saved:JSON.parse(await readFile(file, 'utf8'))};
  } catch (error) {
    // A stale, unreadable, or malformed current file must not select legacy state.
    if (error.code === 'ENOENT' && fallback) return readState(fallback);
    return {};
  }
}
async function prepareStateDirectory() {
  if (directoryOverride || uid === undefined) {
    await mkdir(directory, {recursive:true, mode:0o700});
    return;
  }
  // Validate the parent before creating its child so mkdir cannot follow an unsafe parent.
  for (const folder of [defaultRoot, defaultDirectory]) {
    let info;
    try {
      await mkdir(folder, {recursive:true, mode:0o700});
      info = await lstat(folder);
    } catch (error) {
      throw new Error(`Cannot prepare default state directory "${folder}": ${error.message}. Use --state-dir PATH.`);
    }
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077) !== 0) {
      throw new Error(`Unsafe default state directory "${folder}": expected a real directory owned by UID ${uid} with no group or other permissions. Use --state-dir PATH.`);
    }
  }
}
function managed(info, saved) {
  return !!info?.instance && info.instance === saved?.instance;
}
async function serve() {
  const instance = randomUUID(), secret = randomBytes(32).toString('hex');
  const stateContents = JSON.stringify({pid:process.pid,instance,secret});
  const logPath = path.join(directory, `relay-${port}.log`);
  const writeState = (flag = 'w') => writeFile(statePath, stateContents, {mode:0o600, flag});
  let stopping = false, stateDirectoryReady = false;
  let refreshTimer, refreshing;
  const refreshState = async () => {
    const file = await open(statePath, 'r+').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const now = new Date();
    if (file) {
      try {
        // Check ownership and touch through the same handle in case the path is replaced.
        const saved = JSON.parse(await file.readFile('utf8'));
        if (saved?.instance !== instance) return;
        await file.utimes(now, now).catch(() => {});
      } finally {
        await file.close();
      }
    } else {
      await prepareStateDirectory();
      // A file created since the open failed must be left alone.
      await writeState('wx');
    }
    // Foreground runs may have no log, and a cleaner can remove it independently.
    await Promise.allSettled([utimes(logPath, now, now), utimes(directory, now, now)]);
  };
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(refreshTimer);
    // Finish any pending write before releasing the port or cleaning up its state.
    if (refreshing) await refreshing;
    server.close();
    server.closeAllConnections();
    // A replacement process must never lose its state file to this cleanup.
    if (stateDirectoryReady && (await readState()).saved?.instance === instance) await unlink(statePath).catch(() => {});
  };
  const server = createSpicyRelay(fetch, {instance, secret, stop});
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  try {
    await prepareStateDirectory();
    stateDirectoryReady = true;
    // Written only after owning the port; concurrent starts cannot overwrite it.
    await writeState();
  } catch (error) { await stop(); throw error; }
  const testRefreshMs = Number(process.env.JEL_SPICY_RELAY_REFRESH_MS);
  const refreshMs = Number.isInteger(testRefreshMs) && testRefreshMs > 0 && testRefreshMs <= 2_147_483_647
    ? testRefreshMs : 3_600_000;
  refreshTimer = setInterval(() => {
    if (refreshing) return;
    refreshing = refreshState().catch(() => {}).finally(() => { refreshing = undefined; });
  }, refreshMs).unref();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.log(`Spicy proxy listening at ${base} (PID ${process.pid}).`);
}
async function main() {
  if (command === 'help' || command === '--help' || command === '-h') {
    console.log(`Usage: node spicy-proxy.mjs start|stop|status|run [--port 8967] [--state-dir PATH]\nstart: detached background process; run: foreground (Ctrl+C to stop).\nDefault port 8967 is required by Just Enough Lyrics. No login tasks are installed.\nDefault state folder: ${defaultDirectory}\nUse --state-dir PATH to override it.`);
    return;
  }
  if (command === 'run') return serve();
  if (!['start','stop','status'].includes(command)) throw new Error('Unknown command; use help.');
  const info = await health();
  const {file, saved} = info && !info.foreign ? await readState(statePath, legacyStatePath) : {};
  if (command === 'status') {
    if (!info) { console.log(`Stopped or unreachable at ${base}.`); process.exitCode=1; }
    else if (info.foreign) { console.log(`Port ${port} is occupied by another service.`); process.exitCode=2; }
    else console.log(`Running at ${base}${info.pid ? ` (PID ${info.pid})` : ''}; ${managed(info,saved) ? `managed by this CLI (state file: ${file})` : 'legacy/unmanaged relay'}.`);
    return;
  }
  if (command === 'stop') {
    if (!info) { console.log('Already stopped or unreachable. No process was killed.'); return; }
    if (!managed(info,saved)) throw new Error('Relay is not managed by this state directory; stop its original launcher/process manually.');
    const response = await fetch(base + '/control/stop', {method:'POST', headers:{'X-Relay-Control':saved.secret}, signal:AbortSignal.timeout(2000)});
    if (!response.ok) throw new Error('Relay refused the stop request.');
    for (let i=0;i<30;i++) {
      await sleep(100);
      const current = await health();
      if (!current || current.instance !== info.instance) { console.log('Stopped.'); return; }
    }
    throw new Error('Stop requested, but shutdown has not completed.');
  }
  if (info) {
    if (info.foreign) throw new Error(`Port ${port} is occupied by another service.`);
    console.log(`Already running at ${base}${managed(info,saved) ? '' : ' (legacy/unmanaged)'}.`);
    return;
  }
  await prepareStateDirectory();
  const logPath = path.join(directory, `relay-${port}.log`);
  const log = await open(logPath, 'a', 0o600);
  let spawnError;
  const childArgs = [self,'run','--port',String(port)];
  // The default child must validate its directories too, before writing state.
  if (directoryOverride) childArgs.push('--state-dir', directoryOverride);
  const child = spawn(process.execPath, childArgs, {
    detached:true, windowsHide:true, stdio:['ignore',log.fd,log.fd],
  });
  child.on('error', error => { spawnError = error; });
  child.unref();
  await log.close();
  for (let i=0;i<40;i++) {
    if (spawnError) throw spawnError;
    await sleep(100);
    const current = await health();
    if (managed(current,(await readState()).saved)) { console.log(`Started at ${base} (PID ${current.pid}).\nLog: ${logPath}`); return; }
  }
  throw new Error(`Startup failed or timed out. See ${logPath}`);
}
main().catch(error => { console.error(`Spicy proxy: ${error.message}`); process.exitCode=1; });
