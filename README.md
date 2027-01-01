<div align="center">

<img src="build/icon-256.png" width="96" alt="CodingFleet">

# CodingFleet Desktop

**An AI coding agent that works on your real code, on your computer, and asks before it changes anything.**

[![Latest release](https://img.shields.io/github/v/release/x4nth055/codingfleet-desktop?label=release&color=7c6cff)](https://github.com/x4nth055/codingfleet-desktop/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/x4nth055/codingfleet-desktop/total?color=22c55e)](https://github.com/x4nth055/codingfleet-desktop/releases)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](#download)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[**Download**](#download) · [Features](#features) · [Tools](#tools) · [Build it yourself](#build-it-yourself) · [codingfleet.com](https://codingfleet.com)

<img src="docs/demo.gif" alt="CodingFleet Desktop fixes a phone layout from a screenshot, speeds up a slow API endpoint while being steered, and moves a codebase to TypeScript with four sub-agents" width="100%">

<sub>Three jobs on low-cost models: fix a layout from a screenshot, hunt down a slow endpoint (p99 3,152 ms → 36 ms), and move a codebase to TypeScript with four sub-agents in parallel. <a href="https://codingfleet.com/download/">Watch the full video</a>.</sub>

</div>

---

## Download

| | System | File |
|---|---|---|
| 🪟 | **Windows** 10 / 11 | [`CodingFleet-Setup-<version>.exe`](https://github.com/x4nth055/codingfleet-desktop/releases/latest) |
| 🍎 | **macOS** (Apple silicon / Intel) | [`CodingFleet-<version>-arm64.dmg` / `-x64.dmg`](https://github.com/x4nth055/codingfleet-desktop/releases/latest) |
| 🐧 | **Linux** | [`.AppImage` or `.deb`](https://github.com/x4nth055/codingfleet-desktop/releases/latest) |

Open the app, click **Sign in with your browser**, and approve. That's all.

> **Windows:** from 1.5.2 the installer is signed by **CodingFleet LLC**. While the
> signature is new, Windows may still say "Windows protected your PC": click
> **More info**, check that the publisher is CodingFleet LLC, then **Run anyway**.
>
> **macOS:** the app is not signed by Apple. The first time, open it from
> **System Settings → Privacy & Security → Open Anyway**.

---

## Features

| | |
|---|---|
| 🧑‍💻 **Works on your real code** | Reads, edits and runs things in the folder you pick. |
| 🛡️ **You stay in control** | Every command and every file change waits for your OK. |
| ↩️ **Undo** | Puts back every file a run changed, in one click. |
| 🗺️ **Plan mode** | The agent reads your code and writes a plan first, and changes nothing. Plan with a strong model, then build with a cheaper one in one click. |
| 🧭 **Steer a run** | Send a correction while the agent works. |
| ☁️ **Cloud sandbox** | Or let the agent work on CodingFleet's servers instead of your PC. |
| 🌿 **Git worktrees** | Optional: a session gets its own branch and folder, so sessions on one repository never edit the same files. Merge it back in one click. |
| 🔀 **Pull requests** | Open, review and merge them from the composer. The branch's pull request shows its checks, and asks the agent to fix failing checks, resolve conflicts or take up a review. |
| 🔌 **MCP** | 20 built-in connectors (GitHub, Context7, Stripe, Sentry, Notion, Linear…) and your own local MCP servers. |
| 🖼️ **Images and voice** | Paste images, take screenshots, speak your prompt. |
| 💳 **Cost before you send** | An estimate next to the Send button, and what the session has cost so far. |
| @ **Mention files** | Type `@` to pick a file or folder of the project. |
| 🌐 **Browser** | A browser beside the conversation. The agent opens your dev server there to check what it built: it reads the page, clicks, types, and looks at it. |
| 📱 **Phones** | Link the CodingFleet mobile app with a QR code. See this computer's sessions on your phone, continue them, and answer approvals. |
| 🖥️ **Terminal** | Your own shells beside the conversation, at the bottom or on the right. Ctrl+\` shows and hides it. |
| ⌨️ **Keyboard first** | Answer approvals with Alt+Y / Alt+N, search sessions, find in a conversation. Ctrl+/ lists every shortcut. |
| 📄 **Export** | Copy an answer as Markdown, or save a whole session as a `.md` file. |
| 📂 **Files in answers** | Click a file the agent links to: code opens in the side panel, pictures in the viewer, pages and PDFs in the browser. Right-click for Show in Explorer, Open with default app, Copy path. |
| 🪶 **Light on memory** | Only the conversation on screen is drawn, and only its newest turns until you scroll up. Sessions you left are kept compressed, and reopen from memory without asking the server. |
| 🎨 **Three themes** | Dark, Light and Hacker, and a choice of fonts (Inter and JetBrains Mono unless you pick others). |

## Tools

What the agent can use on your computer:

| Tool | What it does |
|---|---|
| `fs_read` | Read a file |
| `fs_glob` | Find files by name |
| `fs_write` | Write a file |
| `fs_edit` | Change part of a file |
| `run_command` | Run a shell command (also in the background, for dev servers) |
| `execute_code` | Run a piece of code |
| `read_background` / `stop_background` | Read or stop a background command |
| `view_image` | Look at an image in your folder |
| `take_screenshot` | Take a picture of your screen (always asks first) |
| `browser` | Use the app's browser: open a page, read it, click, type, take a picture, read the console |

It also has CodingFleet's server tools, such as web search and image generation, if you turn
them on.

---

## Where the tools run

Each session picks one place when you start it:

| | Your folder | Cloud sandbox |
|---|---|---|
| Tools run on | your computer | CodingFleet's servers |
| Sees your code | yes, in that folder | only what you upload |
| Asks before changes | yes | no (nothing local to protect) |
| Local MCP servers | yes | no |

Pick a folder to work on real code. Pick no folder for a safe, empty sandbox.

### Git worktrees

Off unless you turn it on. In a git repository, the folder menu offers **Work in a git
worktree** for new sessions; the choice is kept per folder. Such a session gets a branch of
its own, `codingfleet/<its first words>`, in a folder of its own under
`~/.codingfleet/worktrees/`, made from what is committed in your folder. Several sessions can
then work on one repository at once without touching each other's files, and your own
checkout is left alone.

- The session is listed under your folder, keeps that folder's project memory, and shows its
  branch beside the folder's name.
- Its folder menu shows what the branch has that yours does not, and offers **Merge into
  main** (into the branch your folder had checked out) and **Remove worktree**.
- Removing it, or deleting the session, deletes the worktree and its branch only when nothing
  would be lost. Otherwise it asks first, or keeps the worktree and says where it is.
- Files git does not track (`.env`, installed packages) are not in a new worktree. List the
  ones to copy in a `.worktreeinclude` file at the top of the repository, in `.gitignore`'s
  syntax: only files git ignores are copied.

### Pull requests

In a folder whose repository is on GitHub, the composer has a pill for pull requests (through
the GitHub CLI, which the app installs and signs in to for you). It lists the open ones and
the one of the branch you are on, with its checks.

| On the branch's pull request | What it does |
|---|---|
| **Fix checks** | Writes a request for the agent: read the failed checks' logs with `gh`, fix the cause, push |
| **Resolve conflicts** | The same, to merge the base branch in and resolve the conflicts (no rebase, no force push) |
| **Address review** | The same, to take up what reviewers asked for. Nothing is posted on GitHub unless you say so |
| **Ready for review** | Marks a draft ready, on GitHub |
| **Squash and merge** (or the repository's own method) | Merges it on GitHub, after you confirm. Nothing changes in your folder |

The requests are written into the prompt, not sent: read or change them first. **Create PR**
and **Review** work the same way. Once a pull request made from a worktree is merged, the app
offers to remove the worktree.

## Approvals

| What the agent does | What happens |
|---|---|
| Reads files inside the folder | Runs at once |
| Runs a command that only reads inside the folder (`ls`, `grep`, `git diff`…) | Runs at once |
| Reads outside the folder | Asks |
| Runs a command or changes files | Asks |
| Reads `.env`, keys or passwords | Asks, **even in Auto-approve** |
| Takes a picture of your screen | Asks, **even in Auto-approve** |
| Deletes files inside the folder (`rm -f tmp/a.py`, `Remove-Item -Force a.log`) | Same as changing files |
| Deletes a folder that is made again (`rm -rf node_modules`, `.next`, `__pycache__`, `coverage`…) inside the folder | Same as changing files |
| Deletes any other folder or anything outside the folder, rewrites git history, wipes data | Asks **every time** |
| Runs a script downloaded from the internet | Asks **every time** |

In a script, or on a line with variables or a loop (`for f in *.log; do rm -f "$f"; done`),
the app cannot tell where each file is. Deleting files there is treated like changing files,
unless a path is plainly somewhere else (`/`, `~`, `..`, `$HOME`, another drive); deleting
folders with `-r` still asks every time.

A variable counts as a secret when it is written like an environment variable
(`$GITHUB_TOKEN`); a script's own `$key` or `$token` does not.

These checks catch mistakes. They are not a sandbox.

### Commands that only read

These run at once, as long as every path they name is inside the folder:

- `ls`, `pwd`, `cd`, `cat`, `head`, `tail`, `wc`, `echo`, `which`
- `grep`, `rg`, `find`, `sort`, `uniq`
- `git status`, `diff`, `log`, `show`, `blame`, `ls-files`, `rev-parse`, and `git branch` or
  `git remote -v` to list
- `node`, `npm`, `python`, `python3` and `git` with `--version`

Several can be joined with `|`, `&&`, `||` or `;`, and output can go to `/dev/null`. Anything
more asks as before: a variable, `$(…)`, a redirection to a file, or a flag that writes or
runs something (`find -exec`, `sort -o`, `rg --pre`, `git diff --output`). Naming a secret
such as `.env` still asks, and so does reading files through a wildcard that could match one
(`cat .env*`, `cat *.pem`). What a search looks for is not a file: `grep -rn "event.key" src`
runs at once, unless what it finds goes on to a command that could open it (`| xargs cat`).

On Windows without Git for Windows, commands run in PowerShell, and these run at once:

- `Get-ChildItem` (`ls`, `dir`), `Get-Content` (`cat`, `type`), `Select-String`, `Get-Item`,
  `Test-Path`, `Resolve-Path`, `Get-Location` and `Set-Location` (`cd`)
- `Sort-Object`, `Select-Object`, `Where-Object` (without `{ }`), `Measure-Object`,
  `Group-Object`, `Format-Table`, `Format-List`, `Out-String`, `Out-Null`, `Write-Output`
- the same `git` commands, `rg`, and the same `--version` checks

They can be joined with `|` or `;`, and output can go to `$null`. A variable, `$(…)`, `{ }`,
`&`, a redirection to a file, any other drive than a disk (`env:`, `HKLM:`) and anything not
listed (`ForEach-Object`, `Remove-Item`, `Set-Content`, `Out-File`) asks.

### Background commands

Dev servers and watchers keep running in the background. A bar above the prompt shows them,
with a Stop button each. Click one to watch its output as it comes. Once a dev server prints
its local address, an Open button opens it in your browser.

The agent can give a background command a time limit (`stop_after`, in seconds): it is
stopped when the time is up.

A command the agent waits for can move there too. After it has run 10 seconds, its step
offers **Run in background**: the agent gets what the command printed so far and its id, and
continues while the command keeps running.

### Ask before changes, Auto-approve, or Plan

Switch with the mode button in the composer.

- **Auto-approve** (default): only the protected actions above still ask. Use it only in a
  folder you can afford to lose.
- **Ask before changes**: you answer **Allow**, **Deny** or **Allow all this session**.
  "Allow all" allows that *kind* of action, for example every command.
- **Plan**: see below. It is kept for each session; the two above are one choice for the app.

### Plan mode

Choose **Plan** in the mode button's menu, or press Alt+P, and say what you want. The agent reads the project and
answers with a plan. Reply to change it, or click **Build with …** to turn plan mode off and
have the plan carried out.

- Each mode keeps its own model. The one you pick while planning is used for your next plan
  too, and building goes back to the model the session had.
- The tools that write files (`fs_write`, `fs_edit`) are refused while it plans, for
  sub-agents too. In a cloud sandbox they are not refused: the agent is told not to use them.
- Commands still run, because the agent looks around with them. It is told to only read with
  them, and they follow the mode you had before Plan: after Auto-approve, a command it should
  not have run is not stopped.

### Undoing a run

**Undo** on the "Edited files" card puts back every file the run changed. Files you changed
yourself afterwards are not touched. Undo keeps the last 20 runs until you close the app. Git
is still your real safety net.

### When the computer sleeps

While a run goes, the app keeps the computer awake. If the computer goes to sleep anyway, the
run stops and is kept: type **continue** to go on. Cloud sandbox runs do not need your
computer.

### The browser

The panel under the conversation (or on the right) has two views: Terminal and Browser. The
browser is for your own apps: type an address, or click **Open** on a running dev server.
The agent uses the same page, so you see what it does.

| What the agent does in the browser | What happens |
|---|---|
| Opens or uses a page on this computer (`localhost`) | Runs at once |
| Opens or uses a site on your list (Preferences) | Runs at once, typing included |
| Opens or uses another site | Asks once per site: **Allow example.com this session**, or **Always allow example.com**, which adds it to your list |
| Types into another site | Asks **every time** |

In Preferences > Agent tools, **Sites the agent may use without asking** holds your own sites, such as a
staging server. **Let the agent use any site without asking** skips the per-site question; it
is less safe (a page can hold instructions meant for the agent), and typing into a site that
is not on your list still asks every time.

The agent can use the browser while the app is behind other windows. If the app is
minimized when the agent needs to click or type in a page, the window comes back without
taking the keyboard: a minimized window's page cannot be clicked.

A page left behind a closed panel for two minutes is closed, to free its memory. It comes
back where it was, back and forward included, when you open the panel or the agent uses the
browser.

The browser has its own profile: none of your real browser's logins or cookies, no downloads,
and no camera, location or notifications. **Clear browsing data** in Preferences empties it.
Turn **Browser for the agent** off in Preferences > Agent tools to keep the agent out of it.

### Phones

**Settings > Phones** links the CodingFleet mobile app to your account. Click **Link a
phone**, scan the QR code with the app, check that both screens show the same four digits,
and click **Link this phone**. Nobody types a password or a key on the phone. A code works
once, for three minutes.

A linked phone sees the sessions of this computer and can follow a run. While the app is
open here, it can also:

| What the phone does | What happens on the computer |
|---|---|
| Sends a message in a session | The run starts here, as if you had typed it. The conversation shows the message, marked **From** the phone |
| Starts a session in one of your recent folders | The same, in a new session |
| Answers an approval | **Allow** or **Deny**, for that one call. "Allow all this session" stays on the computer |
| Opens an answer with a chart | The app sends that picture (made smaller), as the conversation here shows it: only an image file inside the session's folder |

A run a phone starts goes through the same approvals as yours. In **Auto-approve**, the
commands it starts run without asking, like yours.

The phone is told the *name* of each session's folder, the names of your recent folders, and
the approvals that wait: the command, the file or the site. A folder's path never leaves the
computer. A phone cannot change a setting or switch to Auto-approve, and the only path it can
name is a picture's that an answer shows, read inside that session's folder.

To turn it off, switch off **Phones can use this computer** in Settings > Phones: the app
stops listening at once. **Remove** signs a phone out of your account. With no phone linked,
the app does not listen at all.

## Project instructions (`AGENTS.md`, `CLAUDE.md`…)

Put an `AGENTS.md` file in your folder, and the agent follows it:

```markdown
- Run `npm test` before you say a change works.
- Never edit anything under `generated/`.
```

A project without one is read from the file it has for another agent. The first of these that
is there and not empty is used, and the conversation says which: `AGENTS.md`, `AGENT.md`,
`CLAUDE.md`, `.claude/CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`,
`.cursor/rules/` (the rules with `alwaysApply: true`), `.cursorrules`, `.windsurfrules`,
`.clinerules`.

## What a run costs

The estimate next to Send is a range, worked out from your own earlier messages. When it can pass
100 credits, the app shows how much of your weekly quota that is, and asks first. It offers the
best model that your plan includes, and a cheaper paid one.

---

## Run it from the source code

You need **Node.js 22 or newer**.

```bash
git clone https://github.com/x4nth055/codingfleet-desktop.git
cd codingfleet-desktop
npm install
npm start
```

Sign in with your browser, or paste an API key from
[codingfleet.com/agent-api](https://codingfleet.com/agent-api). The key is encrypted by your
system (Windows DPAPI, macOS Keychain, Linux libsecret/kwallet).

**Windows users: install [Git for Windows](https://git-scm.com/download/win).** The agent
writes better Bash than PowerShell. Without Git, it uses PowerShell.

### Tests

```bash
npm test                 # unit tests
npm run test:layout      # layout checks
npm run test:worktree-main  # worktrees in the real main process, with real git
npm run test:worktree-ui    # worktrees and pull requests in the real window
npm run test:memory      # the sessions kept in memory, in the real window
npm run e2e:memory       # the real app against a scripted API: memory, pictures, a run, the browser
npm run e2e              # a real run on codingfleet.com (needs CODINGFLEET_API_KEY)
E2E_REPO_DIR=... npm run e2e:worktree  # a worktree session to a merged pull request: a real model, GitHub and CI (use a throwaway repository)
```

## Build it yourself

```bash
npm run dist          # Windows installer
npm run dist:mac      # macOS (needs a Mac)
npm run dist:linux    # Linux (needs Linux)
```

The files go to `dist/`. Close the app before you build.

## How it fits together

```
src/core/       the agent logic, no Electron (tools, approvals, runs, MCP, undo)
src/main/       the Electron main process (window, keys, updates, crashes)
src/renderer/   the window (it never sees your API key)
test/           tests
```

## Logs and crash reports

The app writes a log in its data folder (Preferences → Diagnostics). The log never contains
your messages, files or keys. After a crash, the app asks if you want to send a report.
Nothing is sent without your OK.

## Releasing

Change `version` in `package.json`, commit, and push a tag:

```bash
git tag v1.0.0
git push origin v1.0.0
```

GitHub Actions builds Windows, macOS and Linux and publishes a release. The app gets its
updates from these releases.

To try a build without releasing it, start the workflow by hand (Actions → Release → Run
workflow) and leave **publish** off. It builds and signs the same way, publishes nothing,
and keeps the files with the run for a week.

### Code signing

Signing is switched on by the repository's Actions settings. A platform without them is
built unsigned, as described under the download table.

- **Windows:** [Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/),
  as CodingFleet LLC, from 1.5.2.
  Variables `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE` and
  `AZURE_SIGNING_PUBLISHER`; secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and
  `AZURE_CLIENT_SECRET`. The build fails if the installer's signature is not valid or names
  another publisher.
- **macOS:** an Apple Developer ID certificate, and notarization. Secrets
  `MAC_CERTIFICATE_P12`, `MAC_CERTIFICATE_PASSWORD`, `APPLE_ID`,
  `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. A signed build updates itself; an
  unsigned one only tells you when a new version is out.
- **Linux:** no signing needed.

Every signed file is built from this repository by GitHub Actions.

## Privacy

This program will not transfer any information to other networked systems unless specifically
requested by the user or the person installing or operating it, except to check for its own
updates, which you can turn off.

In practice:

- It talks to CodingFleet only after you sign in, to do what you ask. See the
  [CodingFleet privacy policy](https://codingfleet.com/privacy-policy).
- Each run also says which settings the app runs with: Ask before changes or Auto-approve,
  your system and shell, which features and built-in connectors are on, which coding CLIs it
  found, and whether each tool call ran at once or after you answered. These are words from a
  fixed list and counts, never a path, a file or server name, or what is in a file.
- With a phone linked and **Phones can use this computer** on, it tells CodingFleet which
  sessions and folder names this computer offers and which approvals wait, so the phone can
  show them. Never a folder's path.
- It asks GitHub whether a new version is out, when it starts and every six hours, and
  downloads it. Turn **Update automatically** off in Preferences and it checks only when you
  press **Check now**.
- It sends a crash report only if you click **Send report**.
- Images from other websites load only when you click them.
- It connects to an MCP server only if you added it.

## License

[MIT](LICENSE)
