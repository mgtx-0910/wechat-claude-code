/**
 * Cross-platform daemon manager for wechat-claude-code.
 *
 * On macOS / Linux with bash available, delegates to scripts/daemon.sh (which
 * has full launchd / systemd integration).  On Windows (or when bash is not
 * available), implements direct process management using PID files.
 *
 * Usage: node scripts/daemon.js {start|stop|restart|status|logs}
 */

import { spawn, execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, openSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir, platform } from 'node:os';
import process from 'node:process';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = join(__dirname, '..');
const DATA_DIR = join(homedir(), '.wechat-claude-code');
const PID_FILE = join(DATA_DIR, 'wechat-claude-code.pid');
const SERVICE_NAME = 'wechat-claude-code';
const SHELL_SCRIPT = join(__dirname, 'daemon.sh');
const LOG_DIR = join(DATA_DIR, 'logs');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isBashAvailable() {
  try {
    execSync('bash --version', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function readPid() {
  if (!existsSync(PID_FILE)) return null;
  try {
    const pid = parseInt(readFileSync(PID_FILE, 'utf-8').trim(), 10);
    return Number.isNaN(pid) ? null : pid;
  } catch {
    return null;
  }
}

function isProcessAlive(pid) {
  try {
    // signal 0 just checks existence, doesn't kill
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function writePid(pid) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(PID_FILE, String(pid));
}

function removePid() {
  try { unlinkSync(PID_FILE); } catch { /* ok */ }
}

function findNode() {
  return process.execPath || 'node';
}

// ---------------------------------------------------------------------------
// Direct mode (Windows / no-bash fallback)
// ---------------------------------------------------------------------------

function directStart() {
  const existingPid = readPid();
  if (existingPid && isProcessAlive(existingPid)) {
    console.log(`Already running (PID: ${existingPid})`);
    return;
  }
  removePid();

  mkdirSync(LOG_DIR, { recursive: true });

  const nodeBin = findNode();
  const mainScript = join(PROJECT_DIR, 'dist', 'main.js');

  const outFd = openSync(join(LOG_DIR, 'stdout.log'), 'a');
  const errFd = openSync(join(LOG_DIR, 'stderr.log'), 'a');

  const child = spawn(nodeBin, [mainScript, 'start'], {
    cwd: PROJECT_DIR,
    detached: true,
    stdio: ['ignore', outFd, errFd],
    env: { ...process.env },
  });

  child.unref();
  writePid(child.pid);

  console.log(`Started wechat-claude-code daemon (direct mode)`);
  console.log(`PID: ${child.pid}`);
  console.log(`Logs: ${LOG_DIR}`);
}

function directStop() {
  const pid = readPid();
  if (!pid) {
    console.log('Not running (no PID file)');
    return;
  }

  if (!isProcessAlive(pid)) {
    console.log(`Process ${pid} not alive (cleaning up PID file)`);
    removePid();
    return;
  }

  // Graceful kill first
  try { process.kill(pid, 'SIGTERM'); } catch { /* will be caught below */ }

  // Wait up to 10 seconds for graceful exit
  let waited = 0;
  while (isProcessAlive(pid) && waited < 10) {
    const start = Date.now();
    // Busy-wait 1 second
    while (Date.now() - start < 1000) { /* spin */ }
    waited++;
  }

  // Force kill if still alive
  if (isProcessAlive(pid)) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }

  removePid();
  console.log(`Stopped (PID: ${pid})`);
}

function directRestart() {
  directStop();
  // Short delay to let ports free
  const waitUntil = Date.now() + 1000;
  while (Date.now() < waitUntil) { /* spin */ }
  directStart();
}

function directStatus() {
  const pid = readPid();
  if (!pid) {
    console.log('Not running');
    return;
  }
  if (isProcessAlive(pid)) {
    console.log(`Running (PID: ${pid})`);
  } else {
    console.log('Not running (stale PID file)');
  }
}

function directLogs() {
  // Look for bridge logs first, then stdout/stderr
  if (!existsSync(LOG_DIR)) {
    console.log('No logs found');
    return;
  }

  const files = readdirSync(LOG_DIR).filter(f => f.startsWith('bridge-')).sort().reverse();
  const latest = files[0];

  if (latest) {
    const content = readFileSync(join(LOG_DIR, latest), 'utf-8');
    const lines = content.trim().split('\n').slice(-100);
    console.log(lines.join('\n'));
  } else {
    for (const f of ['stdout.log', 'stderr.log']) {
      const path = join(LOG_DIR, f);
      if (existsSync(path)) {
        console.log(`=== ${f} ===`);
        const content = readFileSync(path, 'utf-8');
        const lines = content.trim().split('\n').slice(-30);
        console.log(lines.join('\n'));
        console.log('');
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const command = process.argv[2];
  const validCommands = ['start', 'stop', 'restart', 'status', 'logs'];

  if (!validCommands.includes(command)) {
    console.log('Usage: daemon.js {start|stop|restart|status|logs}');
    process.exit(1);
  }

  // On platforms with bash (macOS / Linux / Git Bash), delegate to the shell
  // script which has proper launchd / systemd integration.
  if (isBashAvailable() && platform() !== 'win32') {
    const result = spawn('bash', [SHELL_SCRIPT, command], {
      stdio: 'inherit',
      cwd: PROJECT_DIR,
    });
    result.on('close', (code) => process.exit(code || 0));
    return;
  }

  // Direct mode (Windows, or no bash available)
  switch (command) {
    case 'start':   directStart(); break;
    case 'stop':    directStop(); break;
    case 'restart': directRestart(); break;
    case 'status':  directStatus(); break;
    case 'logs':    directLogs(); break;
  }
}

main();
