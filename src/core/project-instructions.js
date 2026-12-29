'use strict';
// A project's own instructions for coding agents, from the file it already has.
// AGENTS.md is the convention several tools share, so it comes first; a project
// set up for one tool only is read from that tool's file. One source is used,
// never several: projects that have two usually say the same thing in both.
// Read when a session starts; editing the file applies to the next session.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 32 * 1024;

const FILES = [
  'AGENTS.md', 'agents.md', '.agents.md', 'AGENT.md',
  'CLAUDE.md', '.claude/CLAUDE.md',          // Claude Code
  'GEMINI.md',                               // Gemini CLI
  '.github/copilot-instructions.md',         // GitHub Copilot
  '.cursor/rules',                           // Cursor: a folder of .mdc files
  '.cursorrules',                            // Cursor, before that folder
  '.windsurfrules',                          // Windsurf
  '.clinerules',                             // Cline: a file, or a folder of .md files
];

function readText(file) {
  try {
    return fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : '';
  } catch {
    return ''; // not there, or not readable
  }
}

// A Cursor rule starts with a header that says when it applies. Only the ones
// that always apply are instructions for every session.
function cursorRule(text) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!header || !/^alwaysApply:\s*true\s*$/m.test(header[1])) return '';
  return text.slice(header[0].length);
}

function readFolder(dir) {
  let names;
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return '';
  }
  const parts = [];
  for (const name of names) {
    if (/\.mdc$/i.test(name)) parts.push(cursorRule(readText(path.join(dir, name))));
    else if (/\.md$/i.test(name)) parts.push(readText(path.join(dir, name)));
  }
  return parts.map((part) => part.trim()).filter(Boolean).join('\n\n');
}

/**
 * @param {string} cwd The folder a session works in.
 * @returns {{ name: string, text: string }|null} The first of FILES that says something.
 */
function projectInstructions(cwd) {
  for (const name of FILES) {
    const target = path.join(cwd, name);
    const text = readText(target) || readFolder(target);
    if (!text.trim()) continue;
    return {
      name,
      text: text.length > MAX_BYTES
        ? `${text.slice(0, MAX_BYTES)}\n...[${name} is longer than 32k characters: cut here]` : text,
    };
  }
  return null;
}

// Whether the project uses the shared convention, whatever other files it has.
const isAgentsFile = (name) => /agents?\.md$/i.test(String(name || ''));

module.exports = { projectInstructions, isAgentsFile, FILES };
