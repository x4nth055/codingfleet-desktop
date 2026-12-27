'use strict';
// electron-builder's afterPack step. package.json's "files" leaves out what the
// app never loads (source maps, other systems' binaries, unused languages and
// fonts). This reads the packed app back and fails the build when something it
// does load is missing: a new highlight.js language in index.html, say, that
// "files" was not told about. Without it, only a user would notice.
const path = require('path');

const PAGES = ['index', 'region', 'computer-indicator'].map((name) => `src/renderer/${name}.html`);

// The files a page or a stylesheet names, as paths inside the app.
function namedIn(file, text) {
  const found = [];
  const add = (address) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(address)) return;
    found.push(path.posix.join(path.posix.dirname(file), address.split(/[?#]/)[0]));
  };
  if (file.endsWith('.css')) {
    for (const match of text.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)|@import\s+['"]([^'"]+)['"]/g)) add(match[1] || match[2]);
  } else {
    for (const match of text.matchAll(/\s(?:src|href|data-(?:dark|light|hacker))="([^"]+)"/g)) add(match[1]);
  }
  return found;
}

/** What is missing of what `files` load. `read(file)` gives a file's text, or null when it is not there. */
function missingFiles(read, files) {
  const missing = [];
  const seen = new Set(files);
  for (const file of seen) {
    const text = read(file);
    if (text === null) missing.push(file);
    else if (/\.(?:html|css)$/.test(file)) for (const next of namedIn(file, text)) seen.add(next);
  }
  return missing;
}

// Loaded by a script, not named in a page: xterm by 12-terminal.js, the rest by require().
function loadedByCode(platform, arch) {
  const native = `node_modules/node-pty/prebuilds/${platform}-${arch}`;
  return [
    'node_modules/@xterm/xterm/lib/xterm.js',
    'node_modules/@xterm/addon-fit/lib/addon-fit.js',
    'node_modules/@xterm/addon-web-links/lib/addon-web-links.js',
    'node_modules/electron-updater/out/main.js',
    'node_modules/js-yaml/index.js',
    'node_modules/qrcode-generator/dist/qrcode.js',
    'node_modules/node-pty/lib/index.js',
    ...(platform === 'win32' ? ['conpty.node', 'conpty_console_list.node', 'pty.node', 'winpty.dll', 'winpty-agent.exe'].map((name) => `${native}/${name}`) : []),
    ...(platform === 'darwin' ? ['pty.node', 'spawn-helper'].map((name) => `${native}/${name}`) : []),
    ...(platform === 'linux' ? ['node_modules/node-pty/build/Release/pty.node'] : []),
  ];
}

async function checkPackage(context) {
  const asar = require('@electron/asar');
  const { Arch } = require('electron-builder');
  const platform = context.electronPlatformName;
  const resources = platform === 'darwin'
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources');
  const archive = path.join(resources, 'app.asar');
  const read = (file) => {
    try {
      return asar.extractFile(archive, path.normalize(file)).toString('utf8');
    } catch {
      return null;
    }
  };
  const missing = missingFiles(read, [
    ...PAGES,
    ...loadedByCode(platform, Arch[context.arch]),
  ]);
  if (missing.length) {
    throw new Error(`The packed app lacks files it loads:\n  ${missing.join('\n  ')}\nSee "files" in package.json.`);
  }
}

module.exports = checkPackage;
module.exports.missingFiles = missingFiles;
module.exports.PAGES = PAGES;
module.exports.loadedByCode = loadedByCode;
