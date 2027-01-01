'use strict';
const {
  app, BrowserWindow, ClipboardItem, Menu, Notification, clipboard, dialog, ipcMain, nativeImage, powerSaveBlocker, protocol,
  safeStorage, screen, session, shell,
} = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const api = require('../core/api');
const { createAwake } = require('./awake');
const { startNativeDumps, createCrashes } = require('./crash');
const { createUpdater } = require('./updater');
const { createTaskbar } = require('./taskbar');
const { createCodingAgents } = require('./coding-agents');
const { createPhones } = require('./phones');
const { createDeviceId } = require('./device-id');
const fileIndex = require('../core/file-index');
const { createLog } = require('../core/log');
const { BackgroundJobs } = require('../core/background');
const { Terminals, listShells } = require('../core/terminal');
const capture = require('./capture');
const { createComputer } = require('./computer');
const { createBrowser } = require('./browser');
const { createLinkedFiles } = require('./linked-files');
const { createLocalImages, SCHEME: LOCAL_IMAGE_SCHEME } = require('./local-images');
const { createClipboard } = require('./clipboard');
const browserPage = require('../core/browser-page');
const { clientMeta } = require('../core/client-meta');
const { computerUseAllowed } = require('../core/computer');
const config = require('../core/config');
const git = require('./git');
const github = require('./github');
const guard = require('../core/guard');
const { createApprovalClock, unansweredOutput } = require('../core/approval-clock');
const tools = require('../core/tools');
const projectMemory = require('../core/project-memory');
const { MemoryJobs, prepareProject } = require('../core/memory-jobs');
const { LocalMcp } = require('../core/mcp');
const mcpOAuth = require('../core/mcp-oauth');
const { Run } = require('../core/runner');
const { Watches } = require('../core/watch');
const { RecoveryStore } = require('../core/recovery-store');
const { revertRun } = require('../core/undo');
const { projectInstructions, isAgentsFile } = require('../core/project-instructions');
const worktrees = require('../core/worktrees');

// Development flags: --open=<session id>, --screenshot=<file.png>,
// --shot-delay=<ms>, --shot-menu=models|permissions|settings,
// --shot-cwd=<dir>, --shot-prompt=<text>, --shot-permission=auto, --shot-expand,
// --shot-model=<model id> (not saved), --shot-menu=effort|folder|attach|shot|agents|quota|changes|github, --shot-scroll=top,
// --shot-menu=poolcap (the 5-hour limit strip, not stored; --shot-pool-cap=top hides Upgrade),
// --shot-menu=limitstop|limitstop-wait (a message stopped at that limit, sample data),
// --shot-menu=trialcap|trialcap-confirm (the free trial's stop screen and its price step, sample data),
// --shot-menu=shortcuts|find|mention|search (the shortcut list, find, @ mentions, session search),
// --shot-menu=terminal|terminal-right (the terminal panel, at the bottom or on the right),
// --shot-attach=<path>[|<path>...] (attaches files on start).
//
// An installed app ignores all of them but --open and --theme. Several would
// otherwise let whoever made a shortcut to the app start a session in any
// folder, switch it to Auto-approve and send it a prompt (--shot-cwd,
// --shot-permission, --shot-prompt), or write a file anywhere (--screenshot).
const argv = process.argv.slice(1);
const SAFE_WHEN_PACKAGED = new Set(['open', 'theme']);
const flag = (name) => {
  if (app.isPackaged && !SAFE_WHEN_PACKAGED.has(name)) return null;
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return null;
  return hit.includes('=') ? hit.slice(name.length + 3) : true;
};
const SCREENSHOT = flag('screenshot');
// Any development flag that draws a scene for a screenshot or a test: the
// window then starts as it always does, not where the user left it.
const STAGED = Boolean(SCREENSHOT) || (!app.isPackaged && argv.some((a) => a.startsWith('--shot')));

// A folder named on the command line ("CodingFleet C:\work\app", or an
// "Open with" entry): a new session starts there. It only picks the folder,
// like the folder menu does; nothing is sent. Electron and Chromium put their
// own switches in the list, and a development start names the app itself (".").
function folderArg(args, cwd) {
  const rest = app.isPackaged ? args.slice(1) : args.slice(2);
  for (const arg of rest) {
    if (typeof arg !== 'string' || !arg || arg.startsWith('-')) continue;
    const dir = path.resolve(cwd || process.cwd(), arg);
    try {
      if (fs.statSync(dir).isDirectory()) return dir;
    } catch { /* not a folder */ }
  }
  return null;
}
let startFolder = folderArg(process.argv, process.cwd());

// The window's images from a session's folder (local-images.js). A scheme is
// made privileged before the app is ready, or not at all.
protocol.registerSchemesAsPrivileged([{ scheme: LOCAL_IMAGE_SCHEME, privileges: { standard: true, secure: true } }]);

// The app's own log (core/log.js) and crash handling (crash.js), from the very
// start: a crash while starting up is the one most worth knowing about.
startNativeDumps();
const log = createLog(path.join(app.getPath('userData'), 'logs'), { echo: !app.isPackaged });
const crashes = createCrashes({ log });
crashes.watch(() => win);
// Updates from the project's releases, for an installed build (updater.js).
// Automatic checks unless the user turned them off (state.autoUpdate === false):
// a copy nobody answered for would otherwise stay on an old version for good.
const updates = createUpdater({ log, send: (channel, payload) => send(channel, payload), enabled: () => state.autoUpdate !== false });
// Applies to this process only; never written to the saved state.
const PERMISSION_OVERRIDE = flag('shot-permission');

// ---------------------------------------------------------------------------
// Local state: the folder each session works in, and a few preferences.
// ---------------------------------------------------------------------------
let state = { sessions: {}, lastCwd: null, model: 'auto', permissionMode: 'auto', computerUse: false };
// Capabilities the user may add to new sessions, on top of the ones every
// session has (code execution, web access, sub-agents).
const OPTIONAL_CAPABILITIES = ['image_generation', 'memory'];
const optionalCapabilities = () => Object.fromEntries(
  OPTIONAL_CAPABILITIES.map((key) => [key, Boolean((state.capabilities || {})[key])]));
const statePath = () => path.join(app.getPath('userData'), 'state.json');

function loadState() {
  try {
    state = { ...state, ...JSON.parse(fs.readFileSync(statePath(), 'utf8')) };
  } catch { /* first start */ }
}

// Written whole to a temporary file, then moved over the old one: a crash or a
// power cut mid-write must not leave a half file, which the next start would
// fail to read and replace with an empty state (every session's folder lost).
function saveState() {
  const file = statePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state, null, 2));
  fs.renameSync(temporary, file);
  // What a linked phone is shown of this computer comes from this state (phones.js).
  phones.refresh();
}

// ---------------------------------------------------------------------------
// Project memory (core/project-memory.js): a folder of Markdown files for each
// project folder, which the agent reads and writes itself. Kept in this app's
// data folder unless the user chose another place (Preferences).
// ---------------------------------------------------------------------------
function memorySettings() {
  const saved = state.projectMemory || {};
  const customDir = typeof saved.customDir === 'string' ? saved.customDir : '';
  let location = projectMemory.LOCATIONS.includes(saved.location) ? saved.location : 'app';
  if (location === 'custom' && !customDir) location = 'app';
  // The places the notes were kept in before: a project that could not move
  // with the others (no session left, its drive unplugged) follows later.
  const left = (Array.isArray(saved.left) ? saved.left : [])
    .filter((place) => place && projectMemory.LOCATIONS.includes(place.location)).slice(0, 4);
  return { enabled: saved.enabled !== false, location, customDir, left };
}

const memoryDirOf = (cwd, settings = memorySettings()) =>
  projectMemory.memoryDir(cwd, { ...settings, appDir: app.getPath('userData') });

// The folder and its index, made if they are not there. An in-project folder
// is also kept out of git. Null when project memory is off or cannot be made:
// a session then starts without it, as before.
// One project, when a session starts in it: a few small files. Notes still at
// a place they were kept in before come along now.
function prepareMemory(cwd, settings = memorySettings()) {
  if (!settings.enabled || !cwd) return null;
  try {
    return prepareProject(cwd, settings, app.getPath('userData'));
  } catch (err) {
    log.warn(`project memory: could not prepare the memory of ${cwd}: ${err.message}`);
    return null;
  }
}

// The work for every project at once (thousands of file operations when there
// are hundreds of projects) runs on a thread of its own: this process, which
// the window and every running session wait on, does none of it.
const memoryJobs = new MemoryJobs({ warn: (message) => log.warn(`project memory: ${message}`) });

// The folders sessions work in, once each. Whether a folder is still there is
// found where the list is used (core/memory-jobs.js), not on this thread.
function sessionFolders() {
  const seen = new Map();
  for (const session of Object.values(state.sessions || {})) {
    // A worktree session's memory is its folder's, not the worktree's.
    const cwd = homeFolderOf(session);
    if (typeof cwd !== 'string' || !cwd) continue;
    const key = projectMemory.FOLDS_CASE ? path.resolve(cwd).toLowerCase() : path.resolve(cwd);
    if (!seen.has(key)) seen.set(key, cwd);
  }
  return [...seen.values()];
}

const logMemoryErrors = (errors) => {
  for (const { cwd, message } of errors || []) log.warn(`project memory: ${cwd}: ${message}`);
};

// Every known project has its memory folder and index from the start of the
// app, not only from its next new session.
function prepareAllMemorySoon() {
  const settings = memorySettings();
  if (!settings.enabled) return;
  memoryJobs.run({ type: 'prepare', cwds: sessionFolders(), settings, appDir: app.getPath('userData') })
    .then((done) => logMemoryErrors(done.errors), (err) => log.warn(`project memory: ${err.message}`));
}

// The memory folders a session's file tools may use without approval: the one
// its system message named, and the folder's current one.
function memoryDirsFor(sessionId, cwd) {
  const settings = memorySettings();
  if (!settings.enabled || !cwd) return [];
  const local = state.sessions[sessionId] || {};
  // A session in a worktree keeps the memory of the folder it came from.
  return [local.memoryDir, memoryDirOf(local.folder || cwd, settings)].filter(Boolean);
}

// The folder Preferences is asked about: the one given, else the session's.
function memoryFolderOf({ sessionId, cwd } = {}) {
  const local = state.sessions[sessionIdOf(sessionId)] || {};
  return typeof cwd === 'string' && cwd ? cwd : homeFolderOf(local);
}

// The folder a session belongs to: the one the user chose. A session in a
// worktree works in the worktree (cwd) but belongs to the folder it was made
// from (folder): its memory, its place in the sidebar, the phones' list.
function homeFolderOf(local) {
  return (local && (local.folder || local.cwd)) || null;
}

// What Preferences shows. `found` is { current, projects } from the thread.
const memoryViewOf = (settings, found) => ({
  settings,
  appDir: path.join(app.getPath('userData'), 'projects'),
  current: found.current,
  projects: found.projects,
});

async function memoryView(arg) {
  const settings = memorySettings();
  return memoryViewOf(settings, await memoryJobs.run({
    type: 'view', cwds: sessionFolders(), settings, appDir: app.getPath('userData'), current: memoryFolderOf(arg),
  }));
}

// ---------------------------------------------------------------------------
// Credentials: the API key is encrypted with the OS keystore (DPAPI on
// Windows) and never reaches the window, which only learns whether one is set.
// ---------------------------------------------------------------------------
const credentialsPath = () => path.join(app.getPath('userData'), 'credentials.json');

function loadCredentials() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(credentialsPath(), 'utf8'));
  } catch { /* none saved */ }
  let key = '';
  if (saved.key) {
    try {
      key = saved.encrypted ? safeStorage.decryptString(Buffer.from(saved.key, 'base64')) : saved.key;
    } catch {
      key = '';
    }
  }
  api.configure({
    // Always codingfleet.com: the address is not a setting, so nobody can be
    // talked into sending their key to another server. Developers of the app
    // point it elsewhere with CODINGFLEET_API_BASE.
    apiBase: config.ENV_API_BASE || config.DEFAULT_API_BASE,
    apiKey: config.ENV_API_KEY || key,
    client: `desktop/${app.getVersion()}`,
  });
}

function storeCredentials(apiBase, apiKey) {
  const encrypted = safeStorage.isEncryptionAvailable();
  const data = {
    apiBase: apiBase && apiBase !== config.DEFAULT_API_BASE ? apiBase : null,
    key: apiKey ? (encrypted ? safeStorage.encryptString(apiKey).toString('base64') : apiKey) : null,
    encrypted,
  };
  fs.mkdirSync(path.dirname(credentialsPath()), { recursive: true });
  fs.writeFileSync(credentialsPath(), JSON.stringify(data, null, 2), { mode: 0o600 });
}

// ---------------------------------------------------------------------------
// MCP integrations. Remote servers are sent with each run; local ones are
// started here and their tools declared as client tools. Tokens and
// environment values are secrets: stored encrypted, never sent to the window.
// ---------------------------------------------------------------------------
let mcp = { remote: [], local: [] };
const localMcp = new LocalMcp();
const mcpPath = () => path.join(app.getPath('userData'), 'mcp.json');
const MAX_REMOTE = 10;
const MAX_LOCAL = 20;

function loadMcp() {
  try {
    const saved = JSON.parse(fs.readFileSync(mcpPath(), 'utf8'));
    const text = saved.encrypted
      ? safeStorage.decryptString(Buffer.from(saved.data, 'base64'))
      : saved.data;
    const parsed = JSON.parse(text);
    mcp = { remote: parsed.remote || [], local: parsed.local || [] };
  } catch { /* none saved */ }
  localMcp.configure(mcp.local);
}

function saveMcp() {
  const encrypted = safeStorage.isEncryptionAvailable();
  const text = JSON.stringify(mcp);
  const data = encrypted ? safeStorage.encryptString(text).toString('base64') : text;
  fs.mkdirSync(path.dirname(mcpPath()), { recursive: true });
  fs.writeFileSync(mcpPath(), JSON.stringify({ encrypted, data }), { mode: 0o600 });
  localMcp.configure(mcp.local);
}

// How a remote server's credentials go, read back from what is saved:
// a full "Basic ..." value, the token in its own header, or a bearer token.
function remoteAuth(r) {
  // A sign-in in the browser: CodingFleet holds the tokens, nothing is saved here.
  if (r.oauth) return { kind: 'oauth' };
  if (!r.token) return { kind: 'none' };
  if (r.authHeader && r.authHeader.toLowerCase() !== 'authorization') return { kind: 'header' };
  if (!/^Basic\s/i.test(r.token)) return { kind: 'bearer' };
  // The username is shown so an edit can keep it; the password never leaves here.
  const plain = Buffer.from(r.token.replace(/^Basic\s+/i, ''), 'base64').toString('utf8');
  return { kind: 'basic', username: plain.split(':')[0] };
}

function mcpView() {
  return {
    remote: mcp.remote.map((r) => ({
      id: r.id, key: r.key, name: r.name, url: r.url, catalog: r.catalog || null,
      authHeader: r.authHeader || null, tools: r.tools || null, enabled: Boolean(r.enabled),
      hasToken: Boolean(r.token), auth: remoteAuth(r), oauth: Boolean(r.oauth),
    })),
    local: mcp.local.map((l) => ({
      id: l.id, name: l.name, command: l.command, args: l.args || [], enabled: Boolean(l.enabled),
      envKeys: Object.keys(l.env || {}),
    })),
  };
}

const newId = () => require('crypto').randomBytes(6).toString('hex');
const serverKey = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

function saveRemote(input) {
  const entry = input || {};
  const url = String(entry.url || '').trim();
  if (!/^https:\/\/[^\s]+$/i.test(url)) throw new Error('The server URL must start with https://.');
  const name = String(entry.name || '').trim().slice(0, 60) || new URL(url).hostname;
  let key = serverKey(entry.key || name) || 'server';
  if (key.startsWith('local')) key = `remote_${key}`.slice(0, 40);
  let existing = mcp.remote.find((r) => r.id === entry.id);
  // Everything that can refuse the entry comes before the list changes: a
  // refused save must not leave a half-made server behind.
  const oauth = entry.oauth !== undefined ? Boolean(entry.oauth) : Boolean(existing && existing.oauth);
  let token;
  if (!oauth && typeof entry.token === 'string') {
    token = entry.token.trim();
    // A line break would start a header of its own; the server refuses these too.
    if (/[^\x20-\x7e\t]/.test(token)) throw new Error('The token can use only printable ASCII characters.');
    if (token.length > 4000) throw new Error('The token is too long (at most 4000 characters).');
  }
  if (!existing) {
    if (mcp.remote.length >= MAX_REMOTE * 3) throw new Error('That is too many servers.');
    existing = { id: newId() };
    mcp.remote.push(existing);
  }
  const clash = mcp.remote.find((r) => r !== existing && r.key === key);
  if (clash) key = `${key.slice(0, 33)}_${existing.id.slice(0, 6)}`;
  Object.assign(existing, {
    key, name, url,
    catalog: entry.catalog || existing.catalog || null,
    authHeader: entry.authHeader ? String(entry.authHeader).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100) : null,
    tools: Array.isArray(entry.tools) ? entry.tools.filter((t) => typeof t === 'string').slice(0, 200) : null,
    enabled: Boolean(entry.enabled),
  });
  // Unsaid keeps what is saved (a switch flip sends the view back, which has it).
  if (entry.oauth !== undefined) existing.oauth = oauth;
  if (existing.oauth) {
    // The sign-in replaces any pasted credentials.
    existing.token = null;
    existing.authHeader = null;
  } else if (token !== undefined) {
    existing.token = token || null;
  }
  if (existing.enabled && mcp.remote.filter((r) => r.enabled).length > MAX_REMOTE) {
    existing.enabled = false;
    saveMcp();
    throw new Error(`At most ${MAX_REMOTE} remote servers can be on at once.`);
  }
  saveMcp();
  return mcpView();
}

function parseEnv(text) {
  const env = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) throw new Error(`"${trimmed.slice(0, 40)}" is not NAME=value.`);
    env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1);
  }
  return env;
}

function saveLocal(input) {
  const entry = input || {};
  const command = String(entry.command || '').trim();
  if (!command) throw new Error('Enter the command that starts the server.');
  const name = String(entry.name || '').trim().slice(0, 40) || path.basename(command);
  // Read before the list changes: a line that is not NAME=value refuses the save.
  const env = typeof entry.env === 'string' && entry.env.trim() ? parseEnv(entry.env) : null;
  let existing = mcp.local.find((l) => l.id === entry.id);
  if (!existing) {
    if (mcp.local.length >= MAX_LOCAL) throw new Error(`At most ${MAX_LOCAL} local servers.`);
    existing = { id: newId(), env: {} };
    mcp.local.push(existing);
  }
  Object.assign(existing, {
    name,
    command,
    args: Array.isArray(entry.args) ? entry.args.map(String).slice(0, 50) : [],
    enabled: Boolean(entry.enabled),
  });
  // An empty box keeps the saved values: the window never saw them.
  if (env) existing.env = env;
  if (entry.clearEnv) existing.env = {};
  saveMcp();
  return mcpView();
}

// The run's remote servers, in the API's shape.
function remoteServersForRun() {
  const servers = {};
  for (const r of mcp.remote) {
    if (!r.enabled) continue;
    const server = { url: r.url };
    if (r.oauth) server.auth = 'oauth';
    else if (r.token) server.token = r.token;
    if (!r.oauth && r.token && r.authHeader) server.auth_header = r.authHeader;
    if (r.tools && r.tools.length) server.tools = r.tools;
    servers[r.key] = server;
  }
  return servers;
}

// Whether a saved key is really protected. On Linux without a keyring (GNOME
// Keyring, KWallet) Electron either cannot encrypt or falls back to a fixed
// key ("basic_text"): the file is as good as plain text. The key is still
// saved — the app would be unusable otherwise — but the window says so.
function keyProtected() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  if (process.platform !== 'linux' || typeof safeStorage.getSelectedStorageBackend !== 'function') return true;
  return !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend());
}

function settingsView() {
  const { apiBase, apiKey } = api.snapshot();
  return {
    keyProtected: keyProtected(),
    apiBase,
    defaultApiBase: config.DEFAULT_API_BASE,
    hasKey: Boolean(apiKey),
    keyHint: apiKey ? `${apiKey.slice(0, 6)}…${apiKey.slice(-4)}` : null,
    fromEnv: Boolean(config.ENV_API_KEY || config.ENV_API_BASE),
  };
}

function systemMessage(cwd, memory, worktree = null) {
  const os = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || process.platform;
  const shellNote = tools.SHELL.unix
    ? `${tools.SHELL.name}. Use Unix commands and forward slashes in paths.`
    : 'Windows PowerShell 5.1. Use PowerShell syntax, and ";" instead of "&&".';
  const lines = [
    "You are CodingFleet's coding agent, working on the user's computer through the CodingFleet desktop app.",
    `Working directory: ${cwd}`,
    `Operating system: ${os}. Shell for run_command and execute_code: ${shellNote}`,
    'Read files before you change them. Keep your answers short.',
  ];
  if (worktree) {
    lines.push(
      '',
      `This session works in a git worktree of its own, on the branch ${worktree.branch}, made from `
        + `${worktree.base ? `the branch ${worktree.base}` : `the commit ${worktree.baseCommit.slice(0, 12)}`} of ${worktree.folder}.`,
      'Work and commit only in the working directory above, on that branch. Do not change files in '
        + `${worktree.folder} itself, and do not check out another branch: other sessions may be working there.`,
      'Files git does not track (.env, installed packages) are not copied to a worktree: install dependencies here if a command needs them.',
    );
  }
  // The coding CLIs the user switched on for agents (Settings > Coding agents).
  const clis = codingAgents.instructions();
  if (clis) lines.push('', clis);
  const project = projectInstructions(cwd);
  if (project) {
    lines.push(
      '',
      `The project ships its own instructions in ${project.name}. They come from the people who own this`,
      'code: follow them, and prefer them over your own habits wherever the two differ.',
      ...(/(CLAUDE|GEMINI)\.md$/.test(project.name)
        ? ['A path written as @path in them names another file of the project: read it when it matters to the task.'] : []),
      '',
      `--- ${project.name} ---`,
      project.text.trim(),
      `--- end of ${project.name} ---`,
    );
  }
  // What earlier sessions in this folder saved (core/project-memory.js).
  if (memory) lines.push('', projectMemory.instructions(memory.dir, memory.index));
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------
let win = null;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// The window's own colors for each theme: the background shown before the
// page paints, and the title bar buttons drawn over the top right.
const THEMES = {
  dark: { background: '#0b0e17', symbols: '#98a1b6' },
  light: { background: '#ffffff', symbols: '#586377' },
  hacker: { background: '#020604', symbols: '#4fdc7f' },
};
const themeOf = (name) => (THEMES[name] ? name : 'dark');

function paintWindow(name) {
  const theme = THEMES[themeOf(name)];
  win.setBackgroundColor(theme.background);
  if (process.platform !== 'darwin') {
    win.setTitleBarOverlay({ color: theme.background, symbolColor: theme.symbols, height: 44 });
  }
}

// Where the window was when it last closed, if that place is still on a
// screen: a monitor unplugged since would otherwise leave it out of sight.
function savedBounds() {
  const saved = state.window;
  if (STAGED || !saved || !Number.isFinite(saved.width) || !Number.isFinite(saved.height)) return {};
  const bounds = {
    width: Math.max(940, Math.round(saved.width)),
    height: Math.max(600, Math.round(saved.height)),
  };
  if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const area = screen.getDisplayMatching({ x: saved.x, y: saved.y, width: bounds.width, height: bounds.height }).workArea;
    const overlapX = Math.min(saved.x + bounds.width, area.x + area.width) - Math.max(saved.x, area.x);
    const overlapY = Math.min(saved.y + bounds.height, area.y + area.height) - Math.max(saved.y, area.y);
    if (overlapX >= 120 && overlapY >= 80) Object.assign(bounds, { x: Math.round(saved.x), y: Math.round(saved.y) });
  }
  return bounds;
}

// A maximized or full-screen window keeps the size it goes back to.
const normalBox = () => (win.isMaximized() || win.isFullScreen() ? win.getNormalBounds() : win.getBounds());

// On a scaled Windows display a frameless window reads back a few pixels
// larger than it was made, so saving what it reads would grow it on every
// start. A window within a few pixels of where it was saved has not been
// moved or resized by anyone: the saved place stands.
const near = (a, b, slack) => Math.abs(a - b) <= slack;

function rememberBounds() {
  if (STAGED || !win || win.isDestroyed()) return;
  const maximized = win.isMaximized();
  const box = normalBox();
  const saved = state.window;
  if (saved && near(box.x, saved.x, 8) && near(box.y, saved.y, 8)
    && near(box.width, saved.width, 16) && near(box.height, saved.height, 16)) {
    state.window = { ...saved, maximized };
    return;
  }
  state.window = { x: box.x, y: box.y, width: box.width, height: box.height, maximized };
}

function createWindow() {
  // --theme=light shows a theme for one start without saving it (screenshots).
  const startTheme = themeOf(flag('theme') || state.theme);
  const theme = THEMES[startTheme];
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    ...savedBounds(),
    minWidth: 940,
    minHeight: 600,
    show: false,
    title: 'CodingFleet',
    // Windows and macOS take the icon from the app itself; Linux from here.
    ...(process.platform === 'linux' ? { icon: path.join(__dirname, '..', '..', 'build', 'icon-256.png') } : {}),
    backgroundColor: theme.background,
    titleBarStyle: 'hidden',
    // Windows and Linux draw their buttons over the top right; macOS keeps its
    // own at the top left and needs no overlay.
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 16, y: 14 } }
      : { titleBarOverlay: { color: theme.background, symbolColor: theme.symbols, height: 44 } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  crashes.watchWindow(win);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query: { theme: startTheme } });

  win.once('ready-to-show', () => {
    if (!STAGED && state.window && state.window.maximized) win.maximize();
    win.show();
    if (SCREENSHOT) {
      setTimeout(async () => {
        const image = await win.webContents.capturePage();
        fs.writeFileSync(path.resolve(SCREENSHOT), image.toPNG());
        app.quit();
      }, Number(flag('shot-delay')) || 3500);
    }
  });

  win.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') {
      win.webContents.toggleDevTools();
    }
  });
  // Where the window is, kept for the next start. Written when it closes; a
  // crash loses at most the last move.
  let boundsTimer = null;
  const boundsMoved = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(rememberBounds, 500);
  };
  win.on('resize', boundsMoved);
  win.on('move', boundsMoved);
  win.on('close', () => {
    clearTimeout(boundsTimer);
    rememberBounds();
    if (!STAGED) saveState();
  });
  // This window is the app. Other windows (the computer-use bar, hidden once
  // used) would otherwise keep a process with no window alive, holding the
  // single-instance lock so that every later start of the app did nothing.
  win.on('closed', () => {
    win = null;
    app.quit();
  });
  // Coming back to the window after editing elsewhere: the count above the
  // prompt is the first thing that should be true again.
  win.on('focus', () => { if (gitWatch) refreshGit(gitWatch); });
  // Back without the keyboard: what changed while it was minimized (gitChanged).
  win.on('restore', () => setImmediate(() => { if (gitStale && gitWatch) refreshGit(gitWatch); }));
  // Links open in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
}

// ---------------------------------------------------------------------------
// IPC. Every handler answers { ok, data } or { ok: false, error }: an Error
// thrown across IPC loses its status and code.
// ---------------------------------------------------------------------------
function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, arg) => {
    try {
      return { ok: true, data: await fn(arg) };
    } catch (err) {
      return {
        ok: false,
        error: {
          message: err.message, status: err.status ?? null, code: err.code || null,
          details: err.details || null, transient: Boolean(err.transient),
        },
      };
    }
  });
}

const runs = new Map();       // session id -> Run
// Runs another client started, followed read-only for the window (core/watch.js).
// Never beside a run of this app, or one it is about to pick up again.
const watches = new Watches({
  api,
  emit: (sessionId, runId, event, data) => send('run:watch-event', { sessionId, runId, event, data }),
  owned: (sessionId) => runs.has(sessionId) || Boolean(recoveryStore && recoveryStore.active(sessionId)),
});
const undoable = new Map();
const MAX_UNDO_RUNS = 20;
let recoveryStore;
function loadRecovery() {
  recoveryStore = new RecoveryStore(path.join(app.getPath('userData'), 'run-recovery.json'));
  for (const [id, saved] of Object.entries(recoveryStore.data.undo)) undoable.set(id, saved);
}

function journalFor(sessionId) {
  return {
    call: (id) => recoveryStore.call(sessionId, id),
    setCall: (id, patch) => recoveryStore.setCall(sessionId, id, patch),
    setChange: (file, change) => recoveryStore.setChange(sessionId, file, change),
    setRunId: (id) => recoveryStore.setRunId(sessionId, id),
  };
}

// The path as the edited-files card shows it: relative to the session folder.
function shownPath(saved, abs) {
  const cwd = (state.sessions[saved.sessionId] || {}).cwd;
  const shown = cwd && tools.isInside(cwd, abs) ? path.relative(cwd, abs) : abs;
  return shown.replace(/\\/g, '/');
}

function rememberUndo(sessionId, run) {
  // Keep an interrupted run's journal for reattachment. A start the server
  // refused has no run: its journal would only block the next message.
  if (!run.ended && !run.refused) return;
  const files = run.restorePoints();
  recoveryStore.finish(sessionId, run.runId, files, MAX_UNDO_RUNS);
  undoable.clear();
  for (const [id, saved] of Object.entries(recoveryStore.data.undo)) undoable.set(id, saved);
}

let signIn = null;            // the browser sign-in waiting for approval, if any
const approvals = new Map();  // tool call id -> { resolve, sessionId, reason, call, clock? }
// An approval nobody answers gives up after 10, then 5, 3 and 1 minutes (core/approval-clock.js).
const approvalClock = createApprovalClock();

// "Allow all ... this session" is kept per session and per REASON, not per tool
// name: a person who allowed file changes means fs_write, fs_edit and a script
// that writes a file alike. It is saved with the session, so it still holds
// after the app restarts — the session is what they gave permission for.
function allowedReasons(sessionId) {
  return new Set((state.sessions[sessionId] || {}).allow || []);
}

function rememberAllow(sessionId, reason) {
  const local = state.sessions[sessionId] || {};
  const allow = new Set(local.allow || []);
  allow.add(reason);
  state.sessions[sessionId] = { ...local, allow: [...allow] };
  saveState();
}

// ---------------------------------------------------------------------------
// Notifications: a run that finished or waits for an approval, told to someone
// who is not looking at the window. Clicking one opens that session.
// ---------------------------------------------------------------------------
function notify(sessionId, body) {
  if (state.notifications === false || !win || win.isDestroyed()) return;
  if (win.isFocused() && !win.isMinimized()) return;
  win.flashFrame(true);
  if (!Notification.isSupported()) return;
  const label = (state.sessions[sessionId] || {}).label;
  const note = new Notification({ title: label ? `CodingFleet: ${label}` : 'CodingFleet', body });
  note.on('click', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    send('app:openSession', sessionId);
  });
  note.show();
}

// view_image on this computer: the image, made small enough for a tool result
// (the server takes up to 1,000,000 characters) and for vision input.
const VIEW_MAX_SIDE = 1568;
const VIEW_MAX_B64 = 900_000;
const VIEW_MAX_FILE = 30 * 1024 * 1024;

async function viewLocalImage(args, { cwd }) {
  const source = String(args.source || '').trim();
  if (!source) return { output: 'No file path was given.', is_error: true };
  const file = tools.resolvePath(cwd, source);
  let stat;
  try {
    stat = await fs.promises.stat(file);
  } catch {
    return { output: `${source} does not exist.`, is_error: true };
  }
  if (!stat.isFile()) return { output: `${source} is not a file.`, is_error: true };
  if (stat.size > VIEW_MAX_FILE) return { output: `${source} is too large to view (over 30 MB).`, is_error: true };
  const bytes = await fs.promises.readFile(file);
  let image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) {
    // A format this decoder does not read (GIF, WebP): sent as it is when it
    // is small enough; the server checks and converts it.
    const data = bytes.toString('base64');
    if (data.length > VIEW_MAX_B64) {
      return { output: `${source} is too large to send in this format. Save it as PNG or JPEG and view that.`, is_error: true };
    }
    return { output: { data }, is_error: false };
  }
  const shrunk = forVision(image);
  return shrunk
    ? { output: shrunk, is_error: false }
    : { output: `${source} could not be made small enough to send.`, is_error: true };
}

// A picture the model can be given: small enough for its vision input and for
// one tool result. Returns { data, width, height }, or null when even the
// smallest try is too big.
function forVision(image) {
  const { width, height } = image.getSize();
  let side = Math.min(VIEW_MAX_SIDE, Math.max(width, height));
  for (let attempt = 0; attempt < 4; attempt++) {
    const scale = side / Math.max(width, height);
    const sized = scale < 1
      ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' })
      : image;
    let data = sized.toPNG();
    for (const quality of [90, 75, 60]) {
      if (Math.ceil(data.length / 3) * 4 <= VIEW_MAX_B64) break;
      data = sized.toJPEG(quality);
    }
    if (Math.ceil(data.length / 3) * 4 <= VIEW_MAX_B64) {
      const { width: w, height: h } = sized.getSize();
      return { data: data.toString('base64'), width: w, height: h };
    }
    side = Math.round(side * 0.7);
  }
  return null;
}

// take_screenshot: the agent asks for a picture of the screen, or of one
// window by part of its title. Only the desktop app is offered this tool, and
// the user approves the call like any other, unless they allowed screenshots
// for the session.
async function screenshotForAgent(args, { call, sessionId } = {}) {
  const wanted = String(args.window || '').trim();
  let image;
  let taken;
  if (wanted) {
    const { windows } = await capture.listTargets(win);
    const hit = windows.find((w) => w.name.toLowerCase().includes(wanted.toLowerCase()));
    if (!hit) {
      const open = windows.map((w) => w.name).slice(0, 20).join(', ');
      return { output: `No open window matches '${wanted}'. Open windows: ${open || 'none'}.`, is_error: true };
    }
    image = await capture.captureWindow(hit.id);
    taken = hit.name;
  } else if (computer.isActive(sessionId)) {
    // The agent has the computer: the same picture its actions return, so
    // coordinates it reads off this one land where it means.
    const shot = await computer.screenshotFor(sessionId, Number(args.screen) || null);
    if (call && call.id && sessionId) {
      send('run:event', { sessionId, event: 'client.tool_image', data: { id: call.id, url: previewOf(shot.image, { screen: true }), title: shot.label } });
    }
    return { output: { data: shot.data, width: shot.frame.width, height: shot.frame.height }, is_error: false };
  } else {
    const { screens } = await capture.listTargets(win);
    const index = Number(args.screen);
    const pick = index >= 1 && screens[index - 1] ? screens[index - 1] : screens.find((s) => s.current);
    image = await capture.captureScreen(win, pick && pick.id);
    taken = pick ? pick.label : 'the screen';
  }
  if (!image || image.isEmpty()) return { output: 'The screen could not be captured.', is_error: true };
  const shrunk = forVision(image);
  if (!shrunk) return { output: 'The picture could not be made small enough to send.', is_error: true };
  // What the agent saw, shown in its step in the conversation.
  if (call && call.id && sessionId) {
    send('run:event', {
      sessionId,
      event: 'client.tool_image',
      data: { id: call.id, url: previewOf(image, { screen: true }), title: taken },
    });
  }
  return { output: { data: shrunk.data, width: shrunk.width, height: shrunk.height }, is_error: false };
}

// Commands the agent started with background: true. They outlive the run
// that started them and stop with their session or the app (core/background.js).
const backgroundJobs = new BackgroundJobs({ shell: tools.SHELL, env: tools.commandEnv, kill: tools.killTree });
backgroundJobs.onChange((sessionId, jobs) => send('background:changed', { sessionId, jobs }));

// Codex, Claude Code and the other coding CLIs on this computer: what is
// installed and signed in, and what the user lets CodingFleet agents do with
// each (Settings > Coding agents; main/coding-agents.js).
const codingAgents = createCodingAgents({
  getState: () => state,
  saveState,
  send,
  logFile: path.join(app.getPath('userData'), 'coding-agents-log.json'),
  log,
  backgroundJobs,
  sessionLabel: (sessionId) => (state.sessions[sessionId] || {}).label || null,
});

// The browser in the dock panel: the user's, and the agent's browser tool.
const browser = createBrowser({
  getWindow: () => win, send, log,
  // The sites the user trusts, and whether any site may be used without asking (Preferences).
  policy: () => ({ sites: state.browserSites || [], anySite: state.browserAnySite === true }),
  onImage: (sessionId, { id, image, title }) => send('run:event', {
    sessionId, event: 'client.tool_image', data: { id, url: previewOf(image, { screen: true }), title, quiet: true },
  }),
});

// Files an answer links to: shown in their folder, opened with their app, or
// read into the side panel (linked-files.js).
const linkedFiles = createLinkedFiles({
  folderOf: (sessionId) => (state.sessions[sessionIdOf(sessionId)] || {}).cwd || null,
  shell,
  dialog,
  getWindow: () => win,
  browse: (file) => browser.forUser.openFile(file),
});

// The terminal panel's shells. node-pty is loaded on the first one, so an app
// whose native module cannot load still starts, and says so in the panel.
let terminals = null;
function terminalHost() {
  if (terminals) return terminals;
  const pty = require('node-pty');
  terminals = new Terminals({
    spawn: pty.spawn,
    env: tools.commandEnv,
    onData: (id, data) => send('terminal:data', { id, data }),
    onExit: (id, code) => send('terminal:exit', { id, code }),
  });
  return terminals;
}

// A cloud session's background commands run in its sandbox. The API lists,
// reads and stops them, and they go to the same pill as local ones, in the same
// shape. Asked again when a tool result says one started or stopped, every
// minute while one runs (without asking the sandbox), and when the pill is
// opened (asking it).
const CLOUD_POLL_MS = 60_000;
// The window reads an open log every second; the API key allows 120 requests
// a minute, so a cloud log is read at most this often.
const CLOUD_TAIL_MS = 3000;
const cloudJobs = new Map(); // session id -> jobs, pill shape
// session id -> the sandbox's preview address, or null: the permanent
// <name>.codingfleet.app of the app that runs there. The API gives it with the
// commands: { url, open_url, host, state: 'live' | 'asleep', port }.
const cloudPreviews = new Map();
const cloudTails = new Map(); // `${session id} ${job id}` -> { at, tail }
let cloudPoll = null;
const isCloudSession = (sessionId) => Boolean(sessionId) && !(state.sessions[sessionId] || {}).cwd;

function pillJob(job, before) {
  const running = job.state === 'running';
  return {
    id: job.id, command: job.command, status: running ? 'running' : 'exited',
    exitCode: job.exit_code ?? null, pid: null, tail: job.last || '', stopAfter: job.stop_after || null,
    started: Math.round((job.started || 0) * 1000), ended: job.ended ? Math.round(job.ended * 1000) : null,
    // Only a refresh knows the tunnel's address: keep it between them.
    url: running ? (job.url || (before && before.url) || null) : null,
  };
}

async function listCloudJobs(sessionId, refresh) {
  if (!isCloudSession(sessionId)) return [];
  try {
    const data = await api.backgroundJobs(sessionId, refresh);
    const before = new Map((cloudJobs.get(sessionId) || []).map((job) => [job.id, job]));
    const jobs = (data.jobs || []).map((job) => pillJob(job, before.get(job.id)));
    cloudJobs.set(sessionId, jobs);
    const preview = data.preview && data.preview.url ? data.preview : null;
    cloudPreviews.set(sessionId, preview);
    send('background:changed', { sessionId, jobs, preview });
  } catch (err) {
    log.warn(`background commands of ${sessionId}: ${err.message}`);
  }
  if (!cloudPoll) {
    cloudPoll = setInterval(() => {
      for (const [id, jobs] of cloudJobs) {
        // A live preview is asked about too: it says when the sandbox went to sleep.
        const live = (cloudPreviews.get(id) || {}).state === 'live';
        if (live || jobs.some((job) => job.status === 'running')) listCloudJobs(id, false);
      }
    }, CLOUD_POLL_MS);
  }
  return cloudJobs.get(sessionId) || [];
}

async function tailCloudJob(sessionId, jobId) {
  const key = `${sessionId} ${jobId}`;
  const cached = cloudTails.get(key);
  if (cached && Date.now() - cached.at < CLOUD_TAIL_MS) return cached.tail;
  const data = await api.backgroundTail(sessionId, jobId);
  const text = `${data.stdout || ''}${data.stdout && data.stderr && !data.stdout.endsWith('\n') ? '\n' : ''}${data.stderr || ''}`;
  const tail = { id: jobId, status: data.state === 'running' ? 'running' : 'exited', exitCode: data.exit_code ?? null,
    url: data.url || null, text, cut: Boolean(data.cut) };
  cloudTails.set(key, { at: Date.now(), tail });
  if (tail.status !== 'running') listCloudJobs(sessionId, false);
  return tail;
}

// Tool results that start, read or stop a cloud background command.
function cloudToolResult(sessionId, data) {
  if (!isCloudSession(sessionId) || !data) return;
  const started = data.output && typeof data.output === 'object' && data.output.background;
  if (started || data.name === 'read_background' || data.name === 'stop_background') listCloudJobs(sessionId, true);
}

// The computer tool: the mouse, the keyboard and other apps' UI, when the user
// turned it on in Preferences. Stop (the pill, or its key) cancels the run.
const computer = createComputer({
  getWindow: () => win,
  enabled: () => state.computerUse === true,
  cacheDir: path.join(app.getPath('userData'), 'computer'),
  log,
  onStop: (sessionId) => {
    const run = runs.get(sessionId);
    if (run) run.cancel().catch((err) => log.warn(`could not cancel the run after Stop: ${err.message}`));
  },
  onImage: (sessionId, { id, image, title }) => send('run:event', {
    sessionId, event: 'client.tool_image', data: { id, url: previewOf(image, { screen: true }), title, quiet: true },
  }),
});

// The tools this process runs itself, for one session: a decoder for an image
// file, the screen for a screenshot, the computer, the browser and commands.
const handlersFor = (sessionId) => new Map([
  ['view_image', viewLocalImage],
  ['take_screenshot', (args, context) => screenshotForAgent(args, { ...context, sessionId })],
  // Refused outright for a session with no folder here (a cloud sandbox), even
  // if a call reached this computer some other way.
  ['computer', (args, context) => ((state.sessions[sessionId] || {}).cwd
    ? computer.forAgent(sessionId, args, context)
    : { output: 'Computer use is only for sessions that work on this computer, not in a cloud sandbox.', is_error: true })],
  ['browser', (args, context) => ((state.sessions[sessionId] || {}).cwd
    ? browser.forAgent(sessionId, args, context)
    : { output: 'The browser is only for sessions that work on this computer, not in a cloud sandbox.', is_error: true })],
  // run_command stays the ordinary tool unless it asks for the background.
  // A command that starts a coding CLI is refused when that CLI is off, and logged.
  ['run_command', (args, context) => codingAgents.runCommand(sessionId, args, context, () => (args.background
    ? backgroundJobs.start(sessionId, String(args.command || ''), context.cwd, { stopAfter: args.stop_after })
    // callId and adopt make it movable ("Run in background"), as the runner does for execute_code.
    : tools.executeTool('run_command', args, {
      ...context, callId: context.call && context.call.id, adopt: (handoff) => backgroundJobs.adopt(sessionId, handoff),
    })))],
  ['read_background', (args, context) => backgroundJobs.read(sessionId, args.id, args.wait, context.signal)],
  ['stop_background', (args) => backgroundJobs.stop(sessionId, args.id)],
]);

const FINISHED_TEXT = {
  completed: 'The agent finished.',
  budget: 'The agent stopped: the message reached its credit cap.',
  error: 'The run stopped with an error.',
  interrupted: 'The run stopped while this computer was not answering. It is saved: type "continue" to pick it up.',
};

function approve(sessionId, cwd, call, localTools) {
  let reason;
  if (localTools && localTools.has(call.name)) reason = 'uses a local MCP tool';
  else if (call.name === 'browser') reason = browser.approvalReason(call.arguments, call.id);
  else reason = tools.approvalReason(call.name, call.arguments, cwd);
  // The agent's own notes: reading and writing .md files in the project's
  // memory folder never waits, wherever that folder is.
  if ((reason === 'changes files' || reason === 'reads outside the project folder')
    && projectMemory.allows(call.name, call.arguments, cwd, memoryDirsFor(sessionId, cwd))) return 'allow';
  // A command that starts a coding CLI follows the user's choice for that CLI
  // (Settings > Coding agents), unless the guard has its own reason to ask:
  // judged from the reason found above, which also catches a secret the
  // guard's own split of the line missed (tools.approvalReason).
  const guarded = guard.alwaysAsk(reason) || guard.ASK_EVEN_IN_AUTO.has(reason);
  const cli = guarded ? null : codingAgents.approval(call);
  if (cli && (cli.refuse || cli.allow)) return 'allow'; // an "off" CLI is refused when it runs, with the reason
  if (cli) reason = cli.reason;
  const auto = (PERMISSION_OVERRIDE || state.permissionMode) === 'auto';
  // Destructive commands ask every time; secrets ask even in auto mode.
  if (!guard.mustAsk(reason, { auto, allowedThisSession: allowedReasons(sessionId).has(reason) })) return 'allow';
  return new Promise((answer) => {
    const resolve = (decision) => {
      entry.clock.stop();
      if (cli && decision !== 'allow') codingAgents.declined(sessionId, call, cwd);
      answer(decision);
    };
    const entry = { resolve, sessionId, reason, call };
    // Nobody answered in time: the call is not run, and the agent is told so
    // and goes on with the rest of the work.
    entry.clock = approvalClock.start(sessionId, (minutes) => {
      if (approvals.get(call.id) !== entry) return;
      approvals.delete(call.id);
      syncTaskbar();
      computer.approvalAnswered(sessionId);
      answer({ unanswered: true, minutes, output: unansweredOutput(reason, minutes) });
    });
    approvals.set(call.id, entry);
    syncTaskbar();
    send('run:event', { sessionId, event: 'client.approval', data: { id: call.id, reason } });
    notify(sessionId, `Waiting for your approval: the agent ${reason}.`);
    // The app's window stepped aside for the agent: bring it back to ask.
    computer.awaitingApproval(sessionId);
  });
}

function confirmInterruptedTool(sessionId, call) {
  const reason = 'retry interrupted tool';
  return new Promise((resolve) => {
    approvals.set(call.id, { resolve, sessionId, reason, call });
    syncTaskbar();
    send('run:event', { sessionId, event: 'client.approval', data: { id: call.id, reason } });
    notify(sessionId, `Check whether ${call.name} ran before retrying it.`);
  });
}

// What a run did, for the log: its start and end, each tool's name and
// outcome, and connection trouble. Never arguments or output.
function logRunEvent(sessionId, event, data) {
  data = data || {};
  if (event === 'run.started') log.info(`run ${data.run_id} started in session ${sessionId}`);
  else if (event === 'run.ended') log.info(`run ${data.run_id} ended: ${data.reason}${data.error ? ` (${data.error})` : ''}`);
  else if (event === 'tool.call') log.info(`tool ${data.name} ${data.id}${data.executor === 'client' ? ' on this computer' : ''}`);
  else if (event === 'tool.result') log.info(`tool ${data.name} ${data.id} ${data.ok ? 'ok' : 'failed'}`);
  else if (event === 'client.tool_denied') log.info(`tool ${data.id} ${data.unanswered ? 'not answered, skipped' : 'declined'}`);
  else if (event === 'client.reconnecting') log.warn(`session ${sessionId}: stream dropped, reattaching`);
  else if (event === 'client.error') log.error(`session ${sessionId}: ${data.message} (status ${data.status}, ${data.code})`);
  else if (event === 'client.finished') log.info(`session ${sessionId} run finished: ${data.reason}`);
}

function makeRun(sessionId, localTools, recovery, { plan = Boolean(recovery?.plan) } = {}) {
  const local = state.sessions[sessionId] || {};
  return new Run({
    sessionId,
    cwd: recovery?.cwd || local.cwd,
    recovery,
    plan,
    journal: journalFor(sessionId),
    localTools,
    clientHandlers: handlersFor(sessionId),
    // "Run in background" on a command the agent waits for.
    adopt: (handoff) => backgroundJobs.adopt(sessionId, handoff),
    approve: (call) => approve(sessionId, recovery?.cwd || local.cwd, call, localTools),
    confirmRetry: (call) => confirmInterruptedTool(sessionId, call),
    onEvent: (event, data) => {
      send('run:event', { sessionId, event, data });
      logRunEvent(sessionId, event, data);
      phones.onRunEvent(sessionId, event, data);
      if (event === 'tool.result') cloudToolResult(sessionId, data);
      if (event === 'client.finished' && FINISHED_TEXT[data.reason]) notify(sessionId, FINISHED_TEXT[data.reason]);
    },
  });
}

// The taskbar button: busy while a run goes, marked while an approval waits.
// A linked phone is told of the same changes: an approval asked or answered.
const taskbar = createTaskbar({ app, nativeImage, getWindow: () => win });
const syncTaskbar = () => {
  taskbar.sync({ running: runs.size, waiting: approvals.size });
  phones.refresh();
};

// The answer to an approval: from the window's bar, or from a linked phone
// (phones.js), which only ever says 'allow' or 'deny'.
function decideApproval(callId, decision) {
  const waiting = approvals.get(callId);
  if (!waiting) return false;
  approvals.delete(callId);
  syncTaskbar();
  // Someone answered: the next approval in this session waits the full time again.
  approvalClock.present(waiting.sessionId);
  // A destructive command is never allowed for a whole session, whatever the window sends.
  if (decision === 'allow-session' && !guard.alwaysAsk(waiting.reason)) {
    rememberAllow(waiting.sessionId, waiting.reason);
  }
  // "Always allow <site>": only for a browser site's question, and it adds
  // the site to the ones the user trusts (Preferences > Agent tools).
  const site = /^uses (.+) in the browser$/.exec(String(waiting.reason || ''));
  if (decision === 'allow-site' && site) {
    const host = browserPage.normalizeSite(site[1]);
    if (host && !(state.browserSites || []).includes(host)) {
      state.browserSites = [...(state.browserSites || []), host].slice(0, 100);
      saveState();
    }
  }
  computer.approvalAnswered(waiting.sessionId);
  waiting.resolve(decision === 'deny' ? 'deny' : 'allow');
  return true;
}

// Phones: linking one to the account with a QR code, and letting linked
// phones use this computer while the app is open (phones.js).
const deviceId = createDeviceId({ getState: () => state, saveState });
const phones = createPhones({
  api, app, log, send, deviceId,
  getWindow: () => win,
  getState: () => state,
  saveState,
  runs,
  approvals,
  recoveryActive: (sessionId) => Boolean(recoveryStore && recoveryStore.active(sessionId)),
  decide: decideApproval,
  permissionMode: () => PERMISSION_OVERRIDE || state.permissionMode,
  // localImages is made further down; a phone's first command comes long after.
  readImage: (args) => localImages.forPhone(args),
  enabled: !STAGED,
});

// Keeps a Modern Standby laptop from freezing this app mid-run (see awake.js).
const awake = createAwake(powerSaveBlocker);
const stayAwake = () => awake.sync(runs.size > 0, state.keepAwake);

function runInBackground(sessionId, run, body) {
  runs.set(sessionId, run);
  stayAwake();
  syncTaskbar();
  run.start(body).finally(() => {
    // A journal that cannot be written (a locked file, a full disk) must not
    // leave the session "running" for good.
    try {
      rememberUndo(sessionId, run);
    } catch (err) {
      log.error(`could not save the undo of ${sessionId}: ${err.message}`);
    }
    runs.delete(sessionId);
    computer.endRun(sessionId);
    stayAwake();
    for (const [callId, waiting] of approvals) {
      if (waiting.sessionId !== sessionId) continue;
      if (waiting.clock) waiting.clock.stop();
      approvals.delete(callId);
    }
    syncTaskbar();
  });
}

// ---------------------------------------------------------------------------
// Attachments. The window hands over a path it was given (file picker, drag and
// drop) or bytes it made (camera, paste); this process reads, checks and
// uploads them with the key the window never sees. The server decides what is
// acceptable; these checks only save a pointless upload.
// ---------------------------------------------------------------------------
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MIME_BY_EXT = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.json': 'application/json', '.zip': 'application/zip',
  '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv',
};
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

// Sharp enough for the chat's image cards on a high-density screen.
const PREVIEW_PX = 520;
const PREVIEW_JPEG_QUALITY = 82;
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

// `screen`: a picture of a screen, a window or a page, which every tool step
// that took one keeps. It has no transparency to lose, and as a JPEG it is
// usually a fraction of a PNG's size (a busy screen most of all); the smaller
// of the two is kept. Anything else stays a PNG.
function previewOf(image, { screen: ofScreen = false } = {}) {
  if (!image || image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const scale = Math.min(1, PREVIEW_PX / Math.max(width, height));
  const sized = image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
  const png = sized.toDataURL();
  if (!ofScreen) return png;
  const jpeg = `data:image/jpeg;base64,${sized.toJPEG(PREVIEW_JPEG_QUALITY).toString('base64')}`;
  return jpeg.length < png.length ? jpeg : png;
}

// Documents only the server can read (it extracts their text); everything
// else without NUL bytes near the start is text the agent reads from disk.
const SERVER_READ_EXTS = new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.xlsm', '.ppt', '.pptx', '.odt', '.ods', '.odp', '.zip', '.rtf',
]);

function looksLikeText(file, ext) {
  if (SERVER_READ_EXTS.has(ext) || IMAGE_EXTS.has(ext)) return false;
  try {
    const handle = fs.openSync(file, 'r');
    try {
      const head = Buffer.alloc(8192);
      const read = fs.readSync(handle, head, 0, head.length, 0);
      return !head.subarray(0, read).includes(0);
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return false;
  }
}

function describePath(file, cwd) {
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error(`${path.basename(file)} is not a file.`);
  const ext = path.extname(file).toLowerCase();
  const image = IMAGE_EXTS.has(ext);
  const inside = Boolean(cwd) && tools.isInside(cwd, file);
  return {
    path: file,
    name: path.basename(file),
    size: stat.size,
    kind: image ? 'image' : 'file',
    // Text the agent can read where it is, with its own file tools.
    text: looksLikeText(file, ext),
    inside,
    relative: inside ? path.relative(cwd, file).replace(/\\/g, '/') : null,
    preview: image && stat.size <= MAX_UPLOAD_BYTES ? previewOf(nativeImage.createFromPath(file)) : null,
  };
}

const sessionIdOf = (value) => (typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value) ? value : null);
// A spec, sandbox or snapshot id from the window, or an error: it goes into a URL path.
const idOf = (value) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) throw new Error('Unknown id.');
  return value;
};

// Images read back from the server, newest last, so a preview and then the
// full view of the same image download it once.
const imageCache = new Map();
const IMAGE_CACHE_SIZE = 12;
const IMAGE_CACHE_BYTES = 48 * 1024 * 1024; // the newest is kept whatever its size

async function uploadedImage(fileId) {
  if (typeof fileId !== 'string' || !fileId || fileId.length > 200) throw new Error('No image.');
  let image = imageCache.get(fileId);
  if (!image) {
    image = await api.fileContent(fileId);
    if (!IMAGE_MIMES.has(image.type)) throw new Error('Not an image.');
  }
  imageCache.delete(fileId);
  imageCache.set(fileId, image);
  let bytes = 0;
  for (const kept of imageCache.values()) bytes += kept.data.length;
  for (const [id, kept] of imageCache) {
    if (id === fileId || (imageCache.size <= IMAGE_CACHE_SIZE && bytes <= IMAGE_CACHE_BYTES)) break;
    imageCache.delete(id);
    bytes -= kept.data.length;
  }
  return image;
}

const dataUrl = (image) => `data:${image.type};base64,${image.data.toString('base64')}`;

// Images in the session's own folder, served to the window as cf-local:
// addresses (local-images.js).
const localImages = createLocalImages({
  folderOf: (sessionId) => (state.sessions[sessionIdOf(sessionId)] || {}).cwd || null,
  nativeImage,
});

async function uploadBytes(data, name, type, sessionId) {
  if (!data || !data.length) throw new Error(`${name} is empty.`);
  if (data.length > MAX_UPLOAD_BYTES) throw new Error(`${name} is larger than 20 MB.`);
  return api.uploadFile(data, name, type || MIME_BY_EXT[path.extname(name).toLowerCase()], sessionIdOf(sessionId));
}

// ---------------------------------------------------------------------------
// Uncommitted changes. The window asks for the session it is showing; the
// repository that answer came from is then followed, so the count above the
// prompt corrects itself whether the agent, an editor or a terminal writes
// next. Only one folder is watched: the one on screen.
// ---------------------------------------------------------------------------
const gitCache = new Map();   // key -> { at, dir, summary }
const fileIndexCache = new Map(); // folder -> { at, index }
let gitWatch = null;          // { key, sessionId, dir }
let gitBusy = false;
let gitQueued = null;
let gitStale = false;         // something changed that nobody has looked at yet
let gitRestUntil = 0;         // no look for a change on disk before this time
let gitLater = null;

function gitFolder({ sessionId, cwd } = {}) {
  const id = sessionIdOf(sessionId);
  const local = state.sessions[id] || {};
  const dir = local.cwd || (typeof cwd === 'string' && cwd ? cwd : null);
  if (!dir || !fs.existsSync(dir)) throw new Error('This session has no folder on this computer.');
  return { id, dir };
}

async function refreshGit(target, push = true) {
  if (gitBusy) {
    gitQueued = target;
    return;
  }
  gitBusy = true;
  gitStale = false;
  clearTimeout(gitLater);
  const started = Date.now();
  try {
    const summary = await git.summary(target.dir);
    gitCache.set(target.key, { at: Date.now(), dir: target.dir, summary });
    if (push) send('git:changed', { sessionId: target.sessionId, cwd: target.dir, summary });
  } catch {
    // The folder went away, or git is not installed: the window keeps what it
    // had until the next session or click asks again.
  } finally {
    gitRestUntil = Date.now() + Math.min(5000, 4 * (Date.now() - started));
    gitBusy = false;
    const queued = gitQueued;
    gitQueued = null;
    if (queued && gitWatch && queued.key === gitWatch.key) setTimeout(() => refreshGit(queued), 250);
  }
}

// Something was written in the folder. A minimized window shows no count: it
// is worked out when the window comes back. And where a look takes long (a very
// large repository), a build that keeps writing must not keep git running: it
// rests four times as long as it worked, five seconds at most.
function gitChanged(target) {
  if (!win || win.isDestroyed() || win.isMinimized()) {
    gitStale = true;
    return;
  }
  clearTimeout(gitLater);
  gitLater = setTimeout(() => {
    if (gitWatch && gitWatch.key === target.key) refreshGit(target);
  }, Math.max(0, gitRestUntil - Date.now()));
}

function pointGitWatch(target) {
  if (gitWatch && gitWatch.key === target.key) return;
  gitWatch = target;
  git.watch(target.dir, () => gitChanged(target));
}

function registerIpc() {
  codingAgents.register(handle);
  phones.register(handle);
  handle('app:init', () => ({
    version: app.getVersion(),
    // A crash since the last window load, for the window to offer to send.
    crash: crashes.pending(),
    settings: settingsView(),
    shell: tools.SHELL.name,
    platform: process.platform,
    // Where "Install it for me" (Settings > Coding agents) starts its session.
    home: os.homedir(),
    computerUse: { supported: computer.supported, shortcut: computer.shortcutLabel },
    state: { ...state, permissionMode: PERMISSION_OVERRIDE || state.permissionMode },
    openSession: flag('open'),
    // The session that was open when the app closed, unless a development
    // flag sets up a scene of its own.
    restoreSession: STAGED ? null : (state.lastSession || null),
    staged: STAGED,
    openFolder: startFolder,
    shotMenu: flag('shot-menu'),
    shotPoolCap: flag('shot-pool-cap'),
    shotCwd: flag('shot-cwd'),
    shotPrompt: flag('shot-prompt'),
    shotExpand: Boolean(flag('shot-expand')),
    shotModel: flag('shot-model'),
    shotScroll: flag('shot-scroll'),
    shotAttach: flag('shot-attach'),
  }));

  handle('settings:save', async ({ apiKey } = {}) => {
    const previous = api.snapshot();
    const nextKey = String(apiKey || '').trim() || previous.apiKey;
    const nextBase = config.ENV_API_BASE || config.DEFAULT_API_BASE;
    if (!nextKey) throw new Error('Paste your API key.');
    // Phones stop hearing from this computer under the key it has now (phones.js).
    await phones.signOut();
    api.configure({ apiBase: nextBase, apiKey: nextKey });
    let credits;
    try {
      credits = await api.credits();
    } catch (err) {
      api.configure({ apiBase: previous.apiBase, apiKey: previous.apiKey });
      phones.accountChanged();
      if (err.status === 401) throw new Error('That key was refused. Check it, or create a new one.');
      throw err;
    }
    storeCredentials(nextBase, nextKey);
    phones.accountChanged();
    // The key it replaces is signed out on the server, not just forgotten here,
    // once the new one is known to work. Not the same key saved again.
    if (previous.apiKey && previous.apiKey !== nextKey) phones.retireThisComputer(previous.apiKey).catch(() => {});
    return { settings: settingsView(), credits };
  });

  // Browser sign-in. The app never sees the password: the browser proves who
  // the user is, they approve this computer there, and the server hands back a
  // key of its own for this app.
  // The window tells this ending from a failure by these words (10-settings.js).
  const SIGN_IN_CANCELLED = 'Sign-in cancelled.';
  handle('auth:signIn', async () => {
    const base = config.ENV_API_BASE || config.DEFAULT_API_BASE;
    const previous = api.snapshot();
    const attempt = { cancelled: false };
    let approvedKey = null; // set once the browser approved, in case saving it fails
    signIn = attempt;
    api.configure({ apiBase: base });
    try {
      const start = await api.startDeviceAuth(`${os.hostname()} (desktop app)`, {
        platform: { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform],
        deviceId: await deviceId().catch(() => ''),
      });
      await shell.openExternal(start.verify_url);
      const every = Math.max(1000, (Number(start.interval) || 3) * 1000);
      const deadline = Date.now() + (Number(start.expires_in) || 600) * 1000;
      while (Date.now() < deadline) {
        // Cancel (auth:cancel) ends the wait at once, not at the next poll.
        if (!attempt.cancelled) {
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, every);
            attempt.wake = () => { clearTimeout(timer); resolve(); };
          });
        }
        if (attempt.cancelled) throw new Error(SIGN_IN_CANCELLED);
        let answer;
        try {
          answer = await api.pollDeviceAuth(start.device_code);
        } catch (err) {
          // A dropped connection, a busy server, or polling too fast (429): ask
          // again on the next tick.
          if (err.transient) continue;
          throw err;
        }
        // Cancelled while the answer travelled: an approval that lands now is not taken.
        if (attempt.cancelled) throw new Error(SIGN_IN_CANCELLED);
        if (answer.status === 'denied') throw new Error('The sign-in was declined in the browser.');
        if (answer.status === 'approved' && answer.api_key) {
          approvedKey = answer.api_key;
          // Phones stop hearing from this computer under the old key first, then
          // that key is revoked: the laptop is listed once, not once per sign-in (phones.js).
          await phones.signOut();
          await phones.retireThisComputer();
          api.configure({ apiBase: base, apiKey: answer.api_key });
          storeCredentials(base, answer.api_key);
          phones.accountChanged();
          // Signed in from here on, even if the balance cannot be read right
          // now: failing would put the old key back in memory while the new
          // one is already saved. The window loads the balance itself.
          const credits = await api.credits().catch(() => null);
          return { settings: settingsView(), credits };
        }
      }
      throw new Error('The sign-in request expired. Try again.');
    } catch (err) {
      // Back to what was there, unless a key was saved while this one waited
      // (pasted in Settings): that one is on disk, and stays.
      const now = api.snapshot().apiKey;
      if (now === previous.apiKey || now === approvedKey) api.configure({ apiBase: previous.apiBase, apiKey: previous.apiKey });
      throw err;
    } finally {
      if (signIn === attempt) signIn = null;
    }
  });

  handle('auth:cancel', () => {
    if (!signIn) return false;
    signIn.cancelled = true;
    if (signIn.wake) signIn.wake();
    return true;
  });

  handle('settings:removeKey', async () => {
    // While the key is still there: phones are told this computer stopped
    // listening, and the key is revoked on the server, not just forgotten here.
    await phones.signOut();
    await phones.retireThisComputer();
    const { apiBase } = api.snapshot();
    api.configure({ apiKey: '' });
    storeCredentials(apiBase, null);
    return settingsView();
  });

  handle('files:pick', async ({ cwd } = {}) => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Attach files',
      properties: ['openFile', 'multiSelections'],
      defaultPath: state.lastCwd || app.getPath('home'),
    });
    if (result.canceled) return [];
    return result.filePaths.map((file) => describePath(file, typeof cwd === 'string' ? cwd : null));
  });

  handle('files:describe', ({ paths, cwd } = {}) => (Array.isArray(paths) ? paths : [])
    .filter((p) => typeof p === 'string' && p)
    .map((file) => describePath(file, typeof cwd === 'string' ? cwd : null)));

  handle('files:uploadPath', async ({ path: file, sessionId } = {}) => {
    if (typeof file !== 'string' || !file) throw new Error('No file to upload.');
    // Only its size and name are needed here: describePath would also decode
    // a picture for a preview nobody asked for.
    const name = path.basename(file);
    const stat = await fs.promises.stat(file);
    if (!stat.isFile()) throw new Error(`${name} is not a file.`);
    if (stat.size > MAX_UPLOAD_BYTES) throw new Error(`${name} is larger than 20 MB.`);
    return uploadBytes(await fs.promises.readFile(file), name, null, sessionId);
  });

  handle('files:uploadData', async ({ name, type, data, sessionId } = {}) => {
    const bytes = data instanceof Uint8Array ? Buffer.from(data) : Buffer.from(data || []);
    return uploadBytes(bytes, path.basename(String(name || 'attachment')), type, sessionId);
  });

  handle('files:delete', (fileId) => api.deleteFile(fileId));

  // An uploaded image again, for a reopened session: small for the card, or whole.
  handle('files:image', async ({ fileId, full } = {}) => {
    const image = await uploadedImage(fileId);
    if (full) return dataUrl(image);
    const small = (image.type === 'image/png' || image.type === 'image/jpeg')
      ? previewOf(nativeImage.createFromBuffer(image.data)) : null;
    return small || dataUrl(image);
  });

  // What a screenshot can be taken of: the screens, and the open windows.
  handle('files:screenTargets', () => capture.listTargets(win));

  // A screenshot, attached to the message so the model can see it. A region or
  // a window when one is asked for, otherwise the screen the app is on. The
  // window is out of the way for a screen or a region, never for a window.
  // null when the user pressed Esc instead of dragging a region.
  handle('files:screenshot', async ({ mode, id } = {}) => {
    const image = mode === 'region' ? await capture.captureRegion(win)
      : mode === 'window' ? await capture.captureWindow(id)
        : await capture.captureScreen(win, id);
    if (!image) return null;
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const kind = mode === 'region' ? 'region' : mode === 'window' ? 'window' : 'screen';
    return {
      name: `${kind}-${stamp}.png`,
      type: 'image/png',
      data: image.toPNG(),
      preview: previewOf(image, { screen: true }),
    };
  });

  // Updates: what the updater knows, and the user's say on when to install.
  handle('update:status', () => ({ ...updates.status(), current: app.getVersion() }));
  handle('update:check', () => updates.check());
  handle('update:download', () => updates.download());
  handle('update:install', () => updates.install());

  // Crash reports: sent only when the user says so, from the window's banner.
  // One at a time: a second click while the first is on its way would send
  // the same crash again, since it is only forgotten once it has arrived.
  let sendingCrash = null;
  const sendCrash = async () => {
    const crash = crashes.pending();
    if (!crash) return { sent: false };
    const result = await api.crashReport({
      kind: crash.kind,
      message: crash.message,
      stack: crash.stack,
      platform: crash.platform,
      happened_at: crash.at,
      log_tail: log.tail(300),
    });
    crashes.clear();
    log.info(`crash report ${result && result.id} sent`);
    return { sent: true };
  };
  handle('diagnostics:send', () => {
    if (!sendingCrash) sendingCrash = sendCrash().finally(() => { sendingCrash = null; });
    return sendingCrash;
  });
  handle('diagnostics:dismiss', () => {
    crashes.clear();
    return true;
  });
  // Feedback: the user's own words, plus which app and system it came from.
  handle('feedback:send', (message) => api.sendFeedback({
    message: String(message || '').slice(0, 5000),
    platform: `${process.platform} ${os.release()} ${process.arch}`,
  }));
  handle('diagnostics:openLogs', async () => {
    const error = await shell.openPath(log.dir);
    if (error) throw new Error(error);
    return log.dir;
  });
  // What went wrong in the window: logged, never a crash prompt on its own.
  ipcMain.on('log:renderer', (_event, entry) => {
    const text = String((entry && entry.message) || entry || '').slice(0, 4000);
    log.error(`window: ${text}`);
  });

  // The browser pane. Where it is goes without waiting for an answer.
  ipcMain.on('browser:layout', (_event, layout) => browser.forUser.setLayout(layout || {}));
  handle('browser:navigate', (url) => browser.forUser.navigate(url));
  handle('browser:command', (command) => {
    const run = { back: 'back', forward: 'forward', reload: 'reload', stop: 'stop', devtools: 'devtools', external: 'openExternal' }[command];
    if (run) browser.forUser[run]();
    return browser.forUser.state();
  });
  handle('browser:preset', (name) => browser.forUser.setPreset(name));
  handle('browser:state', () => browser.forUser.state());
  handle('browser:clear', () => browser.forUser.clearData());

  // The terminal panel. Typing and resizing are sent without waiting for an answer.
  handle('terminal:shells', () => listShells().map(({ id, name }) => ({ id, name })));
  handle('terminal:create', (options) => terminalHost().create(options || {}));
  handle('terminal:list', () => (terminals ? terminals.list() : []));
  handle('terminal:kill', (id) => terminals && terminals.kill(Number(id)));
  ipcMain.on('terminal:write', (_event, payload) => {
    if (terminals && payload) terminals.write(Number(payload.id), payload.data);
  });
  ipcMain.on('terminal:resize', (_event, payload) => {
    if (terminals && payload) terminals.resize(Number(payload.id), payload.cols, payload.rows);
  });

  // Commands running in the background, for the pill above the prompt.
  // A cloud session's are in its sandbox, through the API (listCloudJobs).
  handle('background:list', (value) => {
    const sessionId = sessionIdOf(value);
    return isCloudSession(sessionId) ? listCloudJobs(sessionId, true) : backgroundJobs.list(sessionId);
  });
  handle('background:stop', async ({ sessionId, id } = {}) => {
    sessionId = sessionIdOf(sessionId);
    if (!isCloudSession(sessionId)) return backgroundJobs.stop(sessionId, id);
    const result = await api.stopBackground(sessionId, String(id || ''));
    await listCloudJobs(sessionId, false);
    return result;
  });
  // The end of a command's output, for the log under its row. Read-only: what
  // the agent has yet to read stays unread.
  handle('background:tail', ({ sessionId, id } = {}) => {
    sessionId = sessionIdOf(sessionId);
    return isCloudSession(sessionId) ? tailCloudJob(sessionId, String(id || ''))
      : backgroundJobs.tail(sessionId, String(id || ''));
  });
  // "Run in background" on a command the agent waits for: on this computer, or
  // in a cloud session's sandbox through its run.
  handle('background:move', async ({ callId, sessionId } = {}) => {
    sessionId = sessionIdOf(sessionId);
    if (!isCloudSession(sessionId)) return tools.moveToBackground(String(callId || ''));
    const run = runs.get(sessionId);
    if (!run || !run.runId) return false;
    try {
      await api.moveToBackground(run.runId, String(callId || ''));
      return true;
    } catch (err) {
      log.warn(`could not move ${callId} to the background: ${err.message}`);
      return false;
    }
  });

  // An image the agent made in the session's folder: what it is, for its
  // cf-local: address; and the picture itself, for a copy drawn on a canvas.
  handle('files:localImageInfo', (arg) => localImages.info(arg));
  handle('files:localImage', (arg) => localImages.dataUrl(arg));

  // A file an answer links to: what it is, and the user's click on it.
  handle('files:info', (arg) => linkedFiles.info(arg));
  handle('files:readText', (arg) => linkedFiles.readText(arg));
  handle('files:open', (arg) => linkedFiles.open(arg));
  handle('files:reveal', (arg) => linkedFiles.reveal(arg));
  handle('files:browse', (arg) => linkedFiles.browse(arg));

  // The window has no clipboard permission; copying goes through here: text,
  // and a picture the window shows, drawn again as a PNG there.
  const copying = createClipboard({ clipboard, ClipboardItem, nativeImage });
  handle('clipboard:write', (text) => copying.writeText(text));
  handle('clipboard:writeImage', (url) => copying.writeImage(url));

  handle('api:credits', () => api.credits());
  handle('api:costEstimate', (about) => api.costEstimate(about));
  handle('api:models', () => api.models({ include: 'provider,family' }));
  handle('api:sessions', () => api.listSessions(100));
  handle('api:messages', (sessionId) => api.messages(sessionId));
  handle('api:compactSession', (sessionId) => api.compactSession(sessionId));
  handle('billing:get', () => api.billing());
  handle('billing:action', ({ id, action, method, body } = {}) => {
    // start_now: a free trial. GET says what starting the plan now charges, POST charges it.
    const allowed = {
      invoices: ['GET'], cancel: ['POST'], resume: ['POST'], offer: ['GET', 'POST'], portal: ['POST'],
      start_now: ['GET', 'POST'],
    };
    const verb = String(method || 'POST').toUpperCase();
    if (!allowed[action] || !allowed[action].includes(verb)) throw new Error('Unknown billing action.');
    return api.billingAction(String(id || ''), action, verb, body);
  });
  handle('byok:list', () => api.byokKeys());
  handle('byok:save', ({ provider, apiKey } = {}) => api.saveByokKey(String(provider || ''), String(apiKey || '')));
  handle('byok:delete', (provider) => api.deleteByokKey(String(provider || '')));

  // Cloud sandboxes. Only the fields the server takes go on: the window's
  // object is passed through a list, not as it came.
  const SPEC_FIELDS = ['name', 'description', 'image_source', 'snapshot', 'registry_image', 'dockerfile',
    'install_essentials', 'env_vars'];
  const CONFIG_FIELDS = ['env_vars', 'always_fresh', 'snapshot_window_hours', 'block_network', 'default_spec',
    'shared_sandbox'];
  const pick = (body, keys) => Object.fromEntries(
    keys.filter((key) => body && typeof body === 'object' && key in body).map((key) => [key, body[key]]));
  handle('sandbox:specs', () => api.sandboxSpecs());
  handle('sandbox:specOptions', () => api.sandboxSpecOptions());
  handle('sandbox:spec', (specId) => api.sandboxSpec(idOf(specId)));
  handle('sandbox:createSpec', (body) => api.createSandboxSpec(pick(body, SPEC_FIELDS)));
  handle('sandbox:updateSpec', ({ id, body } = {}) => api.updateSandboxSpec(idOf(id), pick(body, SPEC_FIELDS)));
  handle('sandbox:deleteSpec', (specId) => api.deleteSandboxSpec(idOf(specId)));
  handle('sandbox:validateSpec', (body) => api.validateSandboxSpec(pick(body, SPEC_FIELDS)));
  handle('sandbox:buildSpec', (specId) => api.buildSandboxSpec(idOf(specId)));
  handle('sandbox:config', () => api.sandboxConfig());
  handle('sandbox:updateConfig', (body) => api.updateSandboxConfig(pick(body, CONFIG_FIELDS)));
  handle('sandbox:list', (refresh) => api.sandboxes(refresh === true));
  handle('sandbox:stop', (sandboxId) => api.stopSandboxById(idOf(sandboxId)));
  // Which sandbox a cloud session works in, and moving it to another.
  handle('sandbox:place', (sessionId) => api.sessionSandbox(idOf(sessionId)));
  handle('sandbox:move', ({ sessionId, session } = {}) => api.moveSandbox(idOf(sessionId), String(session || '')));
  handle('sandbox:snapshot', ({ id, body } = {}) => api.snapshotSandbox(idOf(id), pick(body, ['name', 'description'])));
  handle('sandbox:snapshots', () => api.snapshots());
  handle('sandbox:updateSnapshot', ({ id, body } = {}) => api.updateSnapshot(idOf(id), pick(body, ['name', 'description'])));
  handle('sandbox:deleteSnapshot', (snapshotId) => api.deleteSnapshot(idOf(snapshotId)));
  // A voice recording from the window's microphone, to text.
  handle('audio:transcribe', ({ data, type } = {}) => {
    if (!(data instanceof Uint8Array) || !data.length) throw new Error('Nothing was recorded.');
    if (data.length > 10 * 1024 * 1024) throw new Error('The recording is too long. Keep it under two minutes.');
    return api.transcribe(Buffer.from(data), String(type || 'audio/webm'));
  });
  handle('api:session', (sessionId) => api.getSession(sessionId));
  handle('api:agent', ({ sessionId, agentId }) => api.agent(sessionId, agentId));
  handle('api:renameSession', ({ sessionId, title }) => api.updateSession(sessionId, { title }));
  handle('api:pinSession', ({ sessionId, pinned }) => api.updateSession(sessionId, { pinned: Boolean(pinned) }));
  handle('api:duplicateSession', async (sessionId) => {
    const copy = await api.duplicateSession(sessionId);
    // The copy works where the original did.
    const local = state.sessions[sessionId] || {};
    // A session in a worktree: the copy works in it too, but does not own it
    // (removing the worktree is the original's to do, and moves both out).
    state.sessions[copy.id] = {
      cwd: local.cwd || null, model: local.model, label: copy.title || local.label || '', createdAt: Date.now(),
      ...(local.folder ? { folder: local.folder } : {}),
      ...(local.plan ? { plan: true, buildModel: local.buildModel } : {}),
    };
    saveState();
    return copy;
  });
  handle('api:deleteSession', async (sessionId) => {
    if (runs.has(sessionId)) throw new Error('Stop the run in this session first.');
    const result = await api.deleteSession(sessionId);
    backgroundJobs.stopAll(sessionId);
    // Its cloud commands are gone with it: nothing left to ask about every minute.
    cloudJobs.delete(sessionId);
    for (const key of cloudTails.keys()) if (key.startsWith(`${sessionId} `)) cloudTails.delete(key);
    // Its worktree goes with it when nothing would be lost and no other
    // session works there; otherwise it stays, and the window says where.
    const wt = worktrees.clean((state.sessions[sessionId] || {}).worktree);
    delete state.sessions[sessionId];
    saveState();
    if (!wt) return result;
    if (sessionsIn(wt).length) return { ...result, worktreeKept: { path: wt.path, branch: wt.branch, reason: 'in_use' } };
    try {
      await worktrees.remove(wt);
      log.info(`worktree ${wt.branch} removed with its session`);
      return { ...result, worktreeRemoved: { branch: wt.branch } };
    } catch (err) {
      return { ...result, worktreeKept: { path: wt.path, branch: wt.branch, reason: err.code || 'error', message: err.message } };
    }
  });
  handle('api:getSettings', () => api.getSettings());
  handle('api:updateSettings', (body) => api.updateSettings(body));

  handle('mcp:get', () => mcpView());
  handle('mcp:saveRemote', (entry) => saveRemote(entry));
  handle('mcp:deleteRemote', (id) => {
    mcp.remote = mcp.remote.filter((r) => r.id !== id);
    saveMcp();
    return mcpView();
  });
  // The server connects as a run would, with the saved credentials, which
  // never go back to the window.
  handle('mcp:testRemote', (id) => {
    const r = mcp.remote.find((x) => x.id === id);
    if (!r) throw new Error('That server is gone.');
    const server = { url: r.url };
    if (r.oauth) server.auth = 'oauth';
    else if (r.token) server.token = r.token;
    if (!r.oauth && r.token && r.authHeader) server.auth_header = r.authHeader;
    return api.testMcpServer(server);
  });
  // OAuth sign-in to a remote server. CodingFleet starts it and keeps the
  // tokens; this computer only opens the page in the browser and waits. The
  // browser must be signed in to CodingFleet as the same account.
  const oauthWaits = new Map(); // server id -> AbortController of the wait
  handle('mcp:oauthConnect', async ({ id, clientId, clientSecret } = {}) => {
    const r = mcp.remote.find((x) => x.id === id);
    if (!r) throw new Error('That server is gone.');
    const earlier = oauthWaits.get(id);
    if (earlier) earlier.abort();
    const body = { url: r.url };
    if (clientId) body.client_id = String(clientId).trim();
    if (clientSecret) body.client_secret = String(clientSecret);
    // In place before the first wait: Cancel works from the first moment.
    const controller = new AbortController();
    oauthWaits.set(id, controller);
    const cancelled = { status: 'cancelled', error: null };
    try {
      const started = await api.mcpOAuthStart(body);
      if (controller.signal.aborted) return cancelled;
      await shell.openExternal(mcpOAuth.authorizeUrlFor(started, api.snapshot().apiBase));
      if (controller.signal.aborted) return cancelled;
      return await mcpOAuth.waitForSignIn(api, started, { signal: controller.signal });
    } finally {
      if (oauthWaits.get(id) === controller) oauthWaits.delete(id);
    }
  });
  handle('mcp:oauthCancel', (id) => {
    const wait = oauthWaits.get(id);
    if (wait) wait.abort();
    return true;
  });
  handle('mcp:oauthDisconnect', async (id) => {
    const r = mcp.remote.find((x) => x.id === id);
    if (!r) throw new Error('That server is gone.');
    await api.mcpOAuthDisconnect(r.url);
    return true;
  });
  // { server id: 'connected' | 'reauth' | 'none' } for the servers that use a sign-in.
  handle('mcp:oauthStatus', async () => {
    if (!mcp.remote.some((r) => r.oauth)) return {};
    const { connections } = await api.mcpOAuthConnections();
    return Object.fromEntries(mcpOAuth.signInStates(mcp.remote, connections));
  });
  handle('mcp:saveLocal', (entry) => saveLocal(entry));
  handle('mcp:deleteLocal', (id) => {
    mcp.local = mcp.local.filter((l) => l.id !== id);
    saveMcp();
    return mcpView();
  });
  // Starts the enabled local servers and says what each offers, or why it failed.
  handle('mcp:localStatus', () => localMcp.status());

  handle('theme:set', (name) => {
    state.theme = themeOf(name);
    saveState();
    paintWindow(state.theme);
    return state.theme;
  });

  handle('state:set', (patch) => {
    for (const key of ['model', 'permissionMode', 'lastCwd', 'notifications', 'keepAwake', 'autoUpdate', 'browser', 'planModel']) {
      if (patch && key in patch) state[key] = patch[key];
    }
    // The sandbox spec new cloud sessions use: an id, or null for the account's default.
    // The browser's trusted sites, cleaned and kept short; and "any site", a plain yes or no.
    if (patch && Array.isArray(patch.browserSites)) {
      state.browserSites = [...new Set(patch.browserSites.map(browserPage.normalizeSite).filter(Boolean))].slice(0, 100);
    }
    if (patch && 'browserAnySite' in patch) state.browserAnySite = patch.browserAnySite === true;
    if (patch && 'sandboxSpec' in patch) state.sandboxSpec = sessionIdOf(patch.sandboxSpec);
    // A staged development start must not change what the next real start opens.
    if (patch && 'lastSession' in patch && !STAGED) state.lastSession = sessionIdOf(patch.lastSession);
    if (patch && 'computerUse' in patch) {
      state.computerUse = patch.computerUse === true && computer.supported;
      // Turned off mid-run: the agent lets go now.
      if (!state.computerUse) computer.stopAll();
    }
    if (patch && 'autoUpdate' in patch) updates.schedule();
    stayAwake();
    if (patch && patch.capabilities && typeof patch.capabilities === 'object') {
      state.capabilities = Object.fromEntries(OPTIONAL_CAPABILITIES.map((key) => [
        key, key in patch.capabilities ? Boolean(patch.capabilities[key]) : optionalCapabilities()[key]]));
    }
    saveState();
    return state;
  });

  // Project memory: where it is kept, and what each project has.
  handle('memory:get', (arg) => memoryView(arg || {}));

  handle('memory:set', async (patch) => {
    patch = patch && typeof patch === 'object' ? patch : {};
    const before = memorySettings();
    const next = { ...before };
    if ('enabled' in patch) next.enabled = patch.enabled !== false;
    if ('location' in patch && projectMemory.LOCATIONS.includes(patch.location)) next.location = patch.location;
    if ('customDir' in patch) {
      let isDir = false;
      try { isDir = typeof patch.customDir === 'string' && path.isAbsolute(patch.customDir) && fs.statSync(patch.customDir).isDirectory(); } catch { /* gone */ }
      if (!isDir) throw new Error('Choose a folder that exists.');
      next.customDir = patch.customDir;
    }
    if (next.location === 'custom' && !next.customDir) throw new Error('Choose a folder for the memory first.');
    // The place changed: each project's memory moves with it.
    if (next.location !== before.location || next.customDir !== before.customDir) {
      // The old place is remembered: a project that is not moved now (it has
      // no session left, its drive is away, or the move failed) is moved the
      // next time a session starts in it (prepareMemory).
      const same = (a, b) => a.location === b.location && (a.customDir || '') === (b.customDir || '');
      const was = { location: before.location, customDir: before.location === 'custom' ? before.customDir : '' };
      const now = { location: next.location, customDir: next.location === 'custom' ? next.customDir : '' };
      next.left = [was, ...(before.left || [])]
        .filter((place, i, all) => !same(place, now) && all.findIndex((other) => same(other, place)) === i).slice(0, 4);
    }
    const move = next.enabled && (next.location !== before.location || next.customDir !== before.customDir);
    // The choice holds from now: a session that starts while the notes are
    // still on their way brings its own project's notes along (prepareMemory).
    state.projectMemory = next;
    saveState();
    const done = await memoryJobs.run({
      type: 'set', cwds: sessionFolders(), before, next: memorySettings(), appDir: app.getPath('userData'),
      move, current: memoryFolderOf(patch),
    });
    logMemoryErrors(done.errors);
    // The settings as they are now: the user may have changed them again meanwhile.
    return { ...memoryViewOf(memorySettings(), done), moved: done.moved, failed: done.failed };
  });

  handle('memory:pickFolder', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose where CodingFleet keeps project memory',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: memorySettings().customDir || app.getPath('documents'),
    });
    return result.canceled ? null : result.filePaths[0];
  });

  handle('dialog:pickFolder', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose the folder CodingFleet works in',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: state.lastCwd || app.getPath('home'),
    });
    return result.canceled ? null : result.filePaths[0];
  });

  // Folders only: shell.openPath on a file runs it, and an .exe, a .bat or a
  // shortcut must never be one click away from anything the window was sent.
  handle('shell:openFolder', async (dir) => {
    let isDir = false;
    try { isDir = typeof dir === 'string' && fs.statSync(dir).isDirectory(); } catch { /* gone */ }
    if (isDir) await shell.openPath(dir);
    return isDir;
  });

  // Which of the paths dropped on the window are folders: a folder dropped
  // there starts a session in it, a file is attached.
  handle('files:folders', (paths) => (Array.isArray(paths) ? paths : []).slice(0, 50).filter((dir) => {
    try { return typeof dir === 'string' && fs.statSync(dir).isDirectory(); } catch { return false; }
  }));

  // The files of the session's folder, for @ mentions in the composer. Names
  // only, never contents; the folder is the session's own, as for git.
  handle('files:index', async (arg) => {
    const { dir } = gitFolder(arg || {});
    const cached = fileIndexCache.get(dir);
    if (cached && Date.now() - cached.at < 10_000) return cached.index;
    const index = await fileIndex.listFiles(dir);
    const entry = { at: Date.now(), index };
    fileIndexCache.set(dir, entry);
    // Tens of thousands of names: let go of once too old to answer with.
    setTimeout(() => { if (fileIndexCache.get(dir) === entry) fileIndexCache.delete(dir); }, 10_000).unref();
    return index;
  });

  // A session saved as a Markdown file, where the user chooses in the dialog.
  handle('files:saveText', async ({ name, text } = {}) => {
    const safe = path.basename(String(name || 'session.md')).replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').trim() || 'session.md';
    const result = await dialog.showSaveDialog(win, {
      title: 'Export the conversation',
      defaultPath: path.join(app.getPath('documents'), safe.endsWith('.md') ? safe : `${safe}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (result.canceled || !result.filePath) return null;
    await fs.promises.writeFile(result.filePath, String(text ?? ''), 'utf8');
    return result.filePath;
  });

  // What is uncommitted in the folder this session works in. Answered from a
  // half-second cache so a window that asks twice — on a switch, and again when
  // a run ends — costs one look rather than two.
  handle('git:status', async ({ sessionId, cwd } = {}) => {
    const { id, dir } = gitFolder({ sessionId, cwd });
    const target = { key: id || `draft:${dir}`, sessionId: id, dir };
    pointGitWatch(target);
    const cached = gitCache.get(target.key);
    if (cached && cached.dir === dir && Date.now() - cached.at < 600) return cached.summary;
    const summary = await git.summary(dir);
    gitCache.set(target.key, { at: Date.now(), dir, summary });
    return summary;
  });

  handle('git:diff', async ({ sessionId, cwd, path: file } = {}) => {
    const { dir } = gitFolder({ sessionId, cwd });
    return git.diffFor(dir, file);
  });

  // Pull requests through the GitHub CLI. The window never sees a GitHub
  // token: `gh` keeps it, and only answers come back.
  const githubRoot = async (arg) => {
    try {
      return await git.repoAt(gitFolder(arg || {}).dir);
    } catch {
      return null;
    }
  };
  handle('github:status', async (arg) => github.status(await githubRoot(arg)));
  handle('github:pulls', async (arg) => {
    const root = await githubRoot(arg);
    if (!root) throw new Error('This folder is not a git repository.');
    return github.pulls(root);
  });
  // The two things done on GitHub by a button, not by the agent: both say
  // first what they will do (12-github.js).
  handle('github:merge', async ({ number, method, ...arg } = {}) => {
    const root = await githubRoot(arg);
    if (!root) throw new Error('This folder is not a git repository.');
    const done = await github.merge(root, { number, method });
    log.info(`pull request #${number} merged from the app (${done.method})`);
    return done;
  });
  handle('github:ready', async ({ number, ...arg } = {}) => {
    const root = await githubRoot(arg);
    if (!root) throw new Error('This folder is not a git repository.');
    return github.ready(root, { number });
  });
  handle('github:install', () => github.install((line) => send('github:progress', { stage: 'install', line })));
  handle('github:signIn', () => github.signIn(({ code, url, message }) => send('github:progress', { stage: 'code', code, url, message })));
  handle('github:cancelSignIn', () => github.cancelSignIn());
  handle('github:signOut', () => github.signOut());
  // The one-time code goes on the clipboard and GitHub's page opens: the
  // window's single "Copy code and open GitHub" button.
  handle('github:openDevice', async ({ code, url } = {}) => {
    if (typeof code === 'string' && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(code)) await clipboard.writeText(code);
    const target = typeof url === 'string' && url.startsWith(`https://github.com/login/device`) ? url : 'https://github.com/login/device';
    await shell.openExternal(target);
    return true;
  });

  // No folder means a cloud sandbox: the tools run on CodingFleet's servers
  // instead of this computer, and nothing here is read or changed.
  // `worktree`: the session gets a git worktree of its own (core/worktrees.js),
  // made from what is committed in the folder. Off unless the user asks.
  handle('session:create', async ({ cwd, model, label, sandboxSpec, worktree: wantWorktree }) => {
    if (cwd) {
      // A folder, as session:setFolder asks: not a file, and not something that is not a path.
      let isDir = false;
      try { isDir = typeof cwd === 'string' && fs.statSync(cwd).isDirectory(); } catch { /* gone */ }
      if (!isDir) throw new Error('Choose a folder that exists.');
    }
    const folder = cwd || null;
    const wt = folder && wantWorktree === true
      ? await worktrees.create({ folder, label, log: (message) => log.warn(message) })
      : null;
    // Where the agent works: the worktree's copy of the folder, or the folder.
    const workDir = wt ? wt.dir : folder;
    const memory = folder ? prepareMemory(folder) : null;
    let session;
    try {
      session = await api.createSession({
        executor: folder ? 'client' : 'sandbox',
        model: model || 'auto',
        system_message: folder ? systemMessage(workDir, memory, wt ? { ...wt, folder } : null) : undefined,
        // parallel_agents: the agent may hand tasks to sub-agents. In a folder
        // session their coding tools run here too, through the same approvals.
        capabilities: { code_execution: true, web_access: true, parallel_agents: true, ...optionalCapabilities() },
        // How a cloud session's sandbox is built. Sent only when chosen: a
        // server without sandbox specs refuses the field.
        sandbox_spec: !folder && sandboxSpec ? idOf(sandboxSpec) : undefined,
      });
    } catch (err) {
      // No session, so no use for its worktree: nothing was done in it yet.
      if (wt) worktrees.remove(wt, { force: true }).catch((e) => log.warn(`worktree: ${e.message}`));
      throw err;
    }
    if (wt) log.info(`session ${session.id} works in a worktree on ${wt.branch}`);
    state.sessions[session.id] = {
      cwd: workDir, label: String(label || '').slice(0, 80), createdAt: Date.now(),
      ...(wt ? { folder, worktree: worktrees.clean(wt) } : {}),
      // The memory folder this session's system message names, kept because
      // the user may move memory elsewhere while the session goes on.
      ...(memory ? { memoryDir: memory.dir } : {}),
    };
    if (folder) state.lastCwd = folder;
    saveState();
    // So the window can say the project's own instructions are in use.
    const project = workDir ? projectInstructions(workDir) : null;
    return {
      ...session,
      agentsFile: project ? project.name : null,
      memoryEntries: memory ? projectMemory.entryFiles(memory.dir).length : null,
      // What this app keeps of the session: the window keeps the same.
      local: state.sessions[session.id],
    };
  });

  // ── A session's worktree ───────────────────────────────────────────────
  const worktreeOf = (sessionId) => {
    const id = sessionIdOf(sessionId);
    const local = state.sessions[id];
    const wt = local && worktrees.clean(local.worktree);
    if (!wt) throw new Error('This session does not work in a worktree.');
    return { id, local, wt };
  };
  // The sessions working inside a worktree: the one that made it, and its copies.
  const sessionsIn = (wt) => Object.entries(state.sessions)
    .filter(([, local]) => local && typeof local.cwd === 'string' && tools.isInside(wt.path, local.cwd))
    .map(([id]) => id);
  // The worktree is gone: its sessions work in the folder itself again.
  const leaveWorktree = (wt) => {
    for (const id of sessionsIn(wt)) {
      const local = state.sessions[id];
      local.cwd = local.folder || wt.root;
      delete local.folder;
      delete local.worktree;
    }
    gitCache.clear();
    saveState();
  };
  handle('worktree:status', (sessionId) => worktrees.status(worktreeOf(sessionId).wt));
  // The branch into the folder's base branch: the work lands where the user is.
  handle('worktree:merge', async (sessionId) => {
    const { id, wt } = worktreeOf(sessionId);
    if (runs.has(id)) throw new Error('Wait for the run in this session to finish first.');
    const result = await worktrees.merge(wt);
    log.info(`worktree ${wt.branch} merged into ${wt.base} (${result.commits} commits)`);
    gitCache.clear();
    return { ...result, status: await worktrees.status(wt) };
  });
  // Without `force`, only when nothing would be lost (core/worktrees.js).
  handle('worktree:remove', async ({ sessionId, force } = {}) => {
    const { id, wt } = worktreeOf(sessionId);
    const inside = sessionsIn(wt);
    if (inside.some((other) => runs.has(other))) throw new Error('Wait for the run in this worktree to finish first.');
    // Commands still running there hold its files: Windows will not delete them.
    for (const other of inside) backgroundJobs.stopAll(other);
    await worktrees.remove(wt, { force: force === true });
    log.info(`worktree ${wt.branch} removed${force === true ? ', with what it had' : ''}`);
    leaveWorktree(wt);
    return state.sessions[id];
  });

  handle('session:setModel', ({ sessionId, model }) => {
    if (!sessionId || !model) return false;
    state.sessions[sessionId] = { ...(state.sessions[sessionId] || {}), model };
    saveState();
    return true;
  });

  // Plan mode of a session: on or off, the model it goes on with, and the one
  // it goes back to when the plan is carried out.
  handle('session:setPlan', ({ sessionId, plan, model, buildModel } = {}) => {
    const id = sessionIdOf(sessionId);
    if (!id) return false;
    const { plan: _plan, buildModel: _buildModel, ...local } = state.sessions[id] || {};
    state.sessions[id] = {
      ...local,
      ...(typeof model === 'string' && model ? { model } : {}),
      ...(plan === true ? { plan: true, ...(typeof buildModel === 'string' ? { buildModel } : {}) } : {}),
    };
    saveState();
    return true;
  });

  handle('session:setFolder', ({ sessionId, cwd } = {}) => {
    const id = sessionIdOf(sessionId);
    if (!id) throw new Error('No such session.');
    let isDir = false;
    try { isDir = typeof cwd === 'string' && fs.statSync(cwd).isDirectory(); } catch { /* gone */ }
    if (!isDir) throw new Error('Choose a folder that exists.');
    const local = { ...(state.sessions[id] || {}) };
    // Another project: the first one's memory folder is no longer this session's.
    if (local.cwd && path.resolve(homeFolderOf(local)) !== path.resolve(cwd)) delete local.memoryDir;
    // Another folder is not the worktree: that stays on disk, as made.
    if (local.cwd && path.resolve(local.cwd) !== path.resolve(cwd)) {
      delete local.folder;
      delete local.worktree;
    }
    state.sessions[id] = { ...local, cwd };
    saveState();
    return true;
  });

  handle('run:start', async ({ sessionId, message, model, executor, files, limitFallback, plan }) => {
    if (runs.has(sessionId)) throw new Error('This session already has a run going.');
    if (recoveryStore.active(sessionId)) throw new Error('Recover the previous run in this session before starting another.');
    // The user just wrote: approvals in this run wait the full time again.
    approvalClock.present(sessionId);
    const local = state.sessions[sessionId] || {};
    local.model = model || 'auto';
    state.sessions[sessionId] = local;
    if (local.cwd && !local.label) local.label = String(message).slice(0, 80);
    saveState();
    if (executor === 'client' && !local.cwd) throw new Error('Choose the folder this session works in first.');
    // Local MCP tools run on this computer, so only a folder session has them.
    let localTools = new Map();
    let declared = [];
    if (local.cwd) {
      try {
        ({ declared, routes: localTools } = await localMcp.toolsForRun());
      } catch (err) {
        send('run:event', { sessionId, event: 'client.error', data: { message: `Local MCP servers: ${err.message}` } });
      }
    }
    if (runs.has(sessionId)) throw new Error('This session already has a run going.');
    const body = { message, model: model || 'auto' };
    if (Array.isArray(files) && files.length) body.files = files.filter((x) => typeof x === 'string');
    // What this run may use past the 5-hour limit, chosen for it alone.
    if (Array.isArray(limitFallback)) body.limit_fallback = limitFallback.filter((x) => typeof x === 'string');
    const servers = remoteServersForRun();
    if (Object.keys(servers).length) body.mcp_servers = servers;
    if (declared.length) body.client_tools = declared;
    // The computer tool is offered only when the user turned it on, and only to
    // a session whose tools run on this computer: never to a cloud sandbox.
    if (computerUseAllowed({ enabled: state.computerUse, supported: computer.supported, executor, cwd: local.cwd })) {
      body.computer_use = true;
    }
    // The browser tool: a folder session, while the Browser setting is on (it is by default).
    if (local.cwd && state.browser !== false) body.browser_use = true;
    // The settings this run goes with, for CodingFleet's usage dashboard (core/client-meta.js).
    body.client_meta = clientMeta({
      permissionMode: PERMISSION_OVERRIDE || state.permissionMode,
      platform: process.platform,
      shell: tools.SHELL.name,
      theme: themeOf(state.theme),
      state,
      mcp,
      folder: local.cwd ? { agentsMd: isAgentsFile(projectInstructions(local.cwd)?.name), git: fs.existsSync(path.join(local.cwd, '.git')) } : null,
      terminals: terminals ? terminals.list().length : 0,
    });
    // A run that only plans: its message says so (core/plan-mode.js), and it cannot write files.
    const planning = plan === true;
    recoveryStore.start(sessionId, local.cwd, { plan: planning });
    runInBackground(sessionId, makeRun(sessionId, localTools, null, { plan: planning }), body);
    return true;
  });

  // One at a time: the window asks at boot, when the network is back and on
  // every refresh, and two that overlap would attach two Runs to one server run.
  let recovering = null;
  handle('run:recover', () => {
    if (!recovering) recovering = recoverRuns().finally(() => { recovering = null; });
    return recovering;
  });
  async function recoverRuns() {
    const resumed = [];
    for (const saved of Object.values(recoveryStore.data.active)) {
      const sessionId = saved.sessionId;
      if (runs.has(sessionId)) continue;
      try {
        let runId = saved.runId;
        if (!runId) {
          const session = await api.getSession(sessionId);
          runId = session.active_run_id;
          if (runId) recoveryStore.setRunId(sessionId, runId);
        }
        if (!runId) {
          recoveryStore.finish(sessionId, null, [], MAX_UNDO_RUNS);
          continue;
        }
        const detail = await api.runDetail(runId);
        const run = makeRun(sessionId, new Map(), recoveryStore.active(sessionId));
        if (detail.status !== 'running') {
          run.ended = { reason: detail.reason };
          rememberUndo(sessionId, run);
          send('run:event', { sessionId, event: 'client.recovered_finished', data: detail });
          continue;
        }
        let localTools = new Map();
        if (saved.cwd) {
          try { ({ routes: localTools } = await localMcp.toolsForRun()); }
          catch (err) { send('run:event', { sessionId, event: 'client.error', data: { message: `Local MCP servers: ${err.message}` } }); }
        }
        const attached = makeRun(sessionId, localTools, recoveryStore.active(sessionId));
        send('run:event', { sessionId, event: 'client.recovering', data: { run_id: runId, started_at: detail.created_at } });
        runInBackground(sessionId, attached);
        resumed.push(sessionId);
      } catch (err) {
        // Keep the journal. A later reconnect or app launch can try again.
        if (!err.transient) send('run:event', { sessionId, event: 'client.error', data: { message: `Could not recover this run: ${err.message}` } });
      }
    }
    return resumed;
  }

  handle('run:watch', (arg) => watches.start(String((arg && arg.sessionId) || ''), String((arg && arg.runId) || '')));
  handle('run:unwatch', (sessionId) => watches.stop(String(sessionId || '')));

  handle('run:cancel', async (sessionId) => {
    const run = runs.get(sessionId);
    if (!run) throw new Error('No run is going in this session.');
    return run.cancel();
  });

  handle('run:steer', async ({ sessionId, message, files, runId }) => {
    const run = runs.get(sessionId);
    const ids = Array.isArray(files) ? files.filter((x) => typeof x === 'string') : [];
    if (!run) {
      // A run another client started, followed here (core/watch.js): the
      // message goes to that run, as it would from the phone or the web chat.
      // The window names the run it follows; the watch here may not be up yet.
      const watched = watches.watching(sessionId) || (typeof runId === 'string' ? runId : '');
      if (!watched) throw new Error('No run is going in this session.');
      return api.steerRun(watched, message, ids);
    }
    // The user just wrote: approvals in this run wait the full time again.
    approvalClock.present(sessionId);
    return run.steer(message, ids);
  });

  // Put back the files a finished run changed. A file the user edited since is
  // left alone unless they ask again with force: their work is not ours to
  // throw away.
  handle('run:undo', async ({ runId, force } = {}) => {
    const saved = undoable.get(runId);
    if (!saved) throw new Error('The changes from this run are no longer available to undo.');
    if (runs.has(saved.sessionId)) throw new Error('Wait for this session to finish before undoing a run.');
    const result = await revertRun(saved.files, { force: Boolean(force) });
    // Everything is back: there is nothing left to undo.
    if (!result.skipped.length) { undoable.delete(runId); recoveryStore.removeUndo(runId); }
    return {
      restored: result.restored.map((r) => ({ path: shownPath(saved, r.path), action: r.action })),
      skipped: result.skipped.map((r) => ({ path: shownPath(saved, r.path), reason: r.reason, conflict: Boolean(r.conflict) })),
      conflicts: result.conflicts,
    };
  });

  handle('tool:decide', ({ callId, decision }) => decideApproval(callId, decision));
}

// ---------------------------------------------------------------------------
if (!app.requestSingleInstanceLock() && !SCREENSHOT) {
  app.quit();
} else {
  app.setAppUserModelId('com.codingfleet.desktop');
  app.on('second-instance', (_event, args, workingDirectory) => {
    const dir = folderArg(args || [], workingDirectory);
    // No window to show (it closed while the app was quitting): make one, and
    // let it pick up the folder when it starts, as a first start would.
    if (!win || win.isDestroyed()) {
      if (!app.isReady()) return;
      startFolder = dir || startFolder;
      createWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.focus();
    if (dir) send('app:openFolder', dir);
  });
  app.whenReady().then(() => {
    // The app's own page may use the microphone, for voice input. Nothing
    // else: no camera, no screen, no location, no other page.
    const ownPage = (url) => String(url || '').startsWith('file://');
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
      const audioOnly = permission === 'media' && details && Array.isArray(details.mediaTypes)
        && details.mediaTypes.length > 0 && details.mediaTypes.every((type) => type === 'audio');
      callback(audioOnly && ownPage(details.requestingUrl));
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin, details) =>
      permission === 'media' && (details || {}).mediaType === 'audio' && ownPage(details.securityOrigin || origin));
    // The window's own session only: the browser pane's has no such scheme.
    session.defaultSession.protocol.handle(LOCAL_IMAGE_SCHEME, (request) => localImages.respond(request));
    log.info(`CodingFleet ${app.getVersion()} starting on ${process.platform} ${os.release()} `
      + `(${process.arch}), Electron ${process.versions.electron}`);
    loadState();
    // After the window is up: this reads and writes a few small files per project.
    setTimeout(() => {
      try { prepareAllMemorySoon(); } catch (err) { log.warn(`project memory: ${err.message}`); }
    }, 3000);
    loadRecovery();
    loadCredentials();
    loadMcp();
    registerIpc();
    createWindow();
    updates.start();
    codingAgents.start();
    phones.start();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    // The last line of a start that ended as asked: a crash report whose log
    // has it just before the next start is about a crash on the way out.
    log.info('quitting');
    computer.dispose();
    localMcp.stopAll();
    git.stopWatch();
    // A `gh auth login` still waiting for its code must not outlive the app.
    github.cancelSignIn();
  });

  // Leave the server turn available for recovery. Abort local children on exit;
  // their persisted 'executing' state requires an explicit retry decision.
  let closingShells = false;
  app.on('before-quit', (event) => {
    for (const run of runs.values()) run.suspend();
    // A dev server the agent started must not outlive the app that started it.
    backgroundJobs.stopAll();
    // The terminal panel's shells go first, and the quit waits for them: one
    // that ends while the app is being taken down crashes it (terminal.js).
    if (closingShells) {
      event.preventDefault();
      return;
    }
    if (!terminals || !terminals.count()) return;
    event.preventDefault();
    closingShells = true;
    const windowOpen = Boolean(win && !win.isDestroyed());
    terminals.shutdown().catch((err) => log.warn('closing the terminals', err)).then(() => {
      closingShells = false;
      // Started again during the wait, the app has a window once more: it stays.
      if (windowOpen || !win || win.isDestroyed()) app.quit();
    });
  });
}
