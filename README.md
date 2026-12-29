# ThinkRail

[简体中文入门指南](README.zh-CN.md)

[![JetBrains incubator project](https://jb.gg/badges/incubator-plastic.svg)](https://confluence.jetbrains.com/display/ALL/JetBrains+on+GitHub)
[![GitHub stars](https://img.shields.io/github/stars/thinkrail/thinkrail?style=social)](https://star-history.com/#thinkrail/thinkrail&Date)
[![Discord](https://img.shields.io/badge/Discord-Join%20the%20chat-5865F2?logo=discord&logoColor=white)](https://thinkrail.ai/discord)

ThinkRail is an agentic IDE that gets better every time you use it. It runs the [`pi`](https://pi.dev) coding agent, lets you give each task its own git worktree, and keeps what the agent learns about your project in spec files beside the code.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme-assets/workbench-dark.png">
  <img src=".github/readme-assets/workbench-light.png" alt="ThinkRail workbench: the project list on the left, a finished chat with the agent, the diff it made, and the spec tree above the changed files on the right" width="900">
</picture>

*Left to right: your workspaces, a chat with the agent, the code it changed, and the project's specs.*

[Website](https://thinkrail.ai/) · [Docs](https://thinkrail.ai/docs/) · [Blog](https://thinkrail.ai/blog/) · [Discord](https://thinkrail.ai/discord) · [Releases](https://github.com/thinkrail/thinkrail/releases)

<p align="center">
 <a href="https://www.star-history.com/thinkrail/thinkrail">
  <picture><source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/badge?repo=thinkrail/thinkrail&type=rank&theme=dark" /><source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/badge?repo=thinkrail/thinkrail&type=rank" /><img alt="Star History Rank" src="https://api.star-history.com/badge?repo=thinkrail/thinkrail&type=rank" /></picture> <picture><source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/badge?repo=JetBrains/thinkrail&type=trending&theme=dark" /><source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/badge?repo=JetBrains/thinkrail&type=trending" /><img alt="GitHub Trending Repository of the Day" src="https://api.star-history.com/badge?repo=JetBrains/thinkrail&type=trending" /></picture>
 </a>
</p>

## Install

Pick the desktop app or the `thinkrail` command, which opens the same app in your browser. Both need `git` and a model provider: sign in with JetBrains AI or use your own credentials. The first launch walks you through connecting one and opening a project.

### Desktop

Get it from [thinkrail.ai](https://thinkrail.ai/#install), or download the `thinkrail-desktop-*` file for your platform from [Releases](https://github.com/thinkrail/thinkrail/releases):

- **macOS 14+**: open `thinkrail-desktop-darwin-arm64.dmg` (Apple Silicon) or `thinkrail-desktop-darwin-x64.dmg` (Intel).
- **Windows x64**: extract the whole setup ZIP, then run the executable.
- **Linux x64 / ARM64**: extract the setup tarball and run `installer`. It needs glibc 2.38+ (Ubuntu 24.04 or newer) and these libraries; `libnotify-bin` is only for desktop notifications:

  ```bash
  sudo apt install libgtk-3-0 libwebkit2gtk-4.1-0 libayatana-appindicator3-1 librsvg2-2 libnotify-bin
  ```

Update in **Settings → Updates**. To switch between stable and nightly, install the other build from [Releases](https://github.com/thinkrail/thinkrail/releases).

### Command line

macOS, Linux, or Windows under Git Bash:

```bash
curl -fsSL https://install.thinkrail.ai | bash
```

Windows cmd or PowerShell:

```powershell
powershell -c "irm https://install.thinkrail.ai/install.ps1 | iex"
```

The installer checks the download's SHA-256 checksum and puts `thinkrail` on your PATH. Then open a git repo:

```bash
thinkrail ~/code/my-repo
```

Run `thinkrail update` to update and `thinkrail --help` to see every flag.

<details>
<summary><strong>Nightly builds, pinned versions, manual install, and uninstall</strong></summary>

Choose a channel with `--channel stable|nightly` and a version with `--version`. The version must belong to that channel.

```bash
curl -fsSL https://install.thinkrail.ai | bash -s -- --channel nightly
curl -fsSL https://install.thinkrail.ai | bash -s -- --channel stable --version 0.3.1
curl -fsSL https://install.thinkrail.ai | bash -s -- --channel nightly --version 0.4.0-nightly.2
```

On Windows, set environment variables instead (`THINKRAIL_CHANNEL`, `THINKRAIL_VERSION`, `THINKRAIL_PREFIX`, `THINKRAIL_NO_MODIFY_PATH`):

```powershell
$env:THINKRAIL_CHANNEL='nightly'; irm https://install.thinkrail.ai/install.ps1 | iex   # PowerShell
set "THINKRAIL_CHANNEL=stable" && set "THINKRAIL_VERSION=0.3.1" && powershell -c "irm https://install.thinkrail.ai/install.ps1 | iex"   # cmd
```

To install by hand, download a binary and `SHA256SUMS` from Releases and verify the checksum. Save the binary as `<prefix>/bin/thinkrail` (`thinkrail.exe` on Windows), or it can't update itself.

`thinkrail uninstall` removes the program, its PATH entry, and its install metadata, then asks whether to delete your app state too. It keeps the state by default; `--remove-data` deletes it and `-y` skips the questions.

</details>

### Platform notes

| Platform | Desktop | Command line |
| --- | --- | --- |
| macOS Apple Silicon / Intel | signed and notarized DMG | signed and notarized |
| Windows x64 | signed installer and app | signed `.exe` |
| Linux x64 / ARM64 | unsigned tarball | unsigned |

The publisher is JetMinds UK Hub Limited; earlier releases may show JetBrains. macOS Gatekeeper may block older DMGs and local builds, which can be unsigned.

## What you get

### Run several tasks at once

- **Workspaces.** Create a workspace for each task: it gets its own git worktree and branch, so agents work in parallel without touching your checkout. Chats in the same workspace share its files. Ask a chat to do something "in a side workspace" and the agent sets one up itself.
- **Pull requests.** Publish a branch, open a pull request, watch its checks, and merge from the top bar. When the pull request closes, the workspace moves to a Settled shelf.
- **Reviews.** Type `/skill:reviewing-a-pr` to review someone else's pull request. The agent tries to reproduce each defect it finds, and posts to GitHub only after you confirm the text.
- **Chats without a project.** Ask or plan with no repository, then choose **Continue in workspace** when it turns into work.

### Work with the agent

- **Chat.** Run several chats per workspace, each with its own model. Queue follow-ups, attach files, edit the shared plan, and see which subagents and background commands are running.
- **Questions and mockups.** The agent can ask multiple-choice questions, draw Mermaid diagrams, and show before/after mockups you comment on like a diff.
- **Review comments.** Comment on lines of a diff, a file, or rendered Markdown, then send all the comments to a chat together.
- **Artifacts.** Reports, mockups, and screenshots land in the git-ignored `.thinkrail/context/` folder instead of `/tmp`, and the finished ones are listed under **Outputs**.
- **Insights.** See what your past sessions cost, where they failed, and what filled their context. It reads your local session files, and nothing leaves your machine.

### Keep what the project knows

- **Specs.** `SPEC.md` files beside the code record what each module is for and why. The agent reads, searches, and updates them, so a new chat starts from decisions you already made.
- **Skills.** ThinkRail loads your `pi` and project skills, can import them from Claude, Codex, and other agents, and ships its own for planning, review, and pull requests.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme-assets/specs-dark.png">
  <img src=".github/readme-assets/specs-light.png" alt="The spec tree on the right, with the product goal spec open in the editor" width="900">
</picture>

*The spec tree on the right, with one spec open in the center.*

### Use it as an IDE

You get Monaco editor tabs, a file tree with git status, diffs, terminals, and previews for Markdown and PDFs. Panes, chats, diffs, and settings all work from the keyboard, and you can rebind shortcuts in **Settings → Keyboard**.

| Key (`Ctrl` for `⌘` on Windows and Linux) | What it does |
| --- | --- |
| `⌘K` | Find chats, files, specs, settings, and commands |
| `⌘⇧F` | Search text in the workspace's files |
| `⌘L` | Jump to the chat input |
| `F` outside a text field | Label every button so you can press it by typing |
| `⌘?` | Show every shortcut |

### Bring your own setup

- **Models.** Sign in with [JetBrains AI](https://www.jetbrains.com/ai/), use almost any provider `pi` supports (not its Google AI Ultra sign-in yet), or connect an OpenAI-compatible server such as Ollama, LM Studio, vLLM, or LiteLLM. ThinkRail has no accounts of its own.
- **`pi` configuration.** ThinkRail reads your existing `~/.pi/agent`. Point it at another folder in **Settings → Environment**.
- **MCP servers.** Servers from your `mcp.json` work as they are. ThinkRail asks before a call the server doesn't mark read-only, unless you already allowed that tool for the chat or project. Servers defined by a repository stay off until you approve them.
- **Extensions.** Install ThinkRail extensions and `pi` packages from **Settings → Extensions**, browse the [community catalog](https://thinkrail.ai/extensions/) (not reviewed), or [build your own](https://thinkrail.ai/docs/build-an-extension/).
- **Look and language.** Change themes, fonts, and density, or add your own theme in `~/.thinkrail/themes`. The interface comes in English, Japanese, Korean, Polish, Russian, Simplified Chinese, Spanish, Traditional Chinese (Taiwan), and Ukrainian, and you can [add a language](CONTRIBUTING.md#translations).

The agent's question, diagram, and next-message tools also work in plain `pi`: install [`@thinkrail/pi-ask-user-question`](https://www.npmjs.com/package/@thinkrail/pi-ask-user-question), [`@thinkrail/pi-visualize`](https://www.npmjs.com/package/@thinkrail/pi-visualize), or [`@thinkrail/pi-next-steps`](https://www.npmjs.com/package/@thinkrail/pi-next-steps) with `pi install npm:<name>`.

### Learn the details

Type `/skill:about-thinkrail` in a chat and ask, or read the pages it answers from: [concepts](packages/server/skills/about-thinkrail/reference/concepts.md), [interface and shortcuts](packages/server/skills/about-thinkrail/reference/ui-and-shortcuts.md), [settings and data](packages/server/skills/about-thinkrail/reference/settings-and-data.md), and [troubleshooting](packages/server/skills/about-thinkrail/reference/troubleshooting.md).

## Analytics & privacy

| What ThinkRail sends | When | What is in it |
| --- | --- | --- |
| Basic usage events | Always | Launches, new chats, message-send events (never the text), provider connections |
| Error reports | Always | Error type and code, and where in ThinkRail's own code it happened |
| Additional usage data | Only while **Share additional usage data** is on | Additional product usage |
| Feedback surveys | Only when you press **Send** | Your answers, including anything you type |

Basic events, error reports, and surveys are tied to a random installation ID, not to your name or account. Usage analytics never include prompts, code, files, credentials, or account identity. Error reports never include error messages, file paths, names, URLs, or anything from your projects or extensions.

**Additional usage data.** First-run setup offers the switch, and it stays in **Settings → Privacy**. `thinkrail --no-analytics` or `THINKRAIL_NO_ANALYTICS=1` turns it off for one launch. While it is on, a packaged build may open the ThinkRail blog in your browser once, to link your installation to the website visit that brought you here. That happens only if you accepted marketing cookies on the website or no consent is required, and the link expires after 30 days.

**Surveys.** Please leave out secrets, code, and personal data. To have your answers deleted, email [info@thinkrail.ai](mailto:info@thinkrail.ai).

**Crash log on your machine.** A fatal crash also writes to `~/.thinkrail/logs/crash.log`, which is never sent as analytics. It keeps error text and stack frames, up to 64 KiB per record, and only your user can read it on macOS and Linux. Common credential formats are masked, but it can still contain text from your project, so check it before you share it.

**Who processes the data.** The apps and [thinkrail.ai](https://thinkrail.ai/) use PostHog Inc. ([privacy policy](https://posthog.com/privacy)). The website also uses PostHog Surveys to ask for feedback after a desktop download. If you choose to give your email address there, it is used to ask for more feedback and to send product updates.

## How it works

ThinkRail runs `pi` inside its own process and connects it to a web interface. `pi` owns models, skills, cost, and session state. ThinkRail owns workspaces, the interface, and the protocol between the two.

| Part | Where | What it is |
| --- | --- | --- |
| Engine | `packages/server`, `packages/shared` | A Bun HTTP and WebSocket server with one `pi` session per chat, started by `apps/cli` or `apps/desktop` |
| Contracts | `packages/contracts` | The typed, versioned protocol between engine and interface |
| Interface | `apps/web` | React 19, Zustand, and Tailwind v4 |

App state lives in `~/.thinkrail`; set `THINKRAIL_DATA_DIR` to move it. For the design, read [`goal-and-requirements.md`](goal-and-requirements.md) and [`architecture.md`](architecture.md).

## Develop and contribute

You need **Bun** 1.5.0, **Node.js** 22.23.4 or newer, and an AI provider for agent work.

```bash
git clone https://github.com/thinkrail/thinkrail.git
cd thinkrail
bun install
bun run dev    # server and web client together; Ctrl+C stops both
```

[`CONTRIBUTING.md`](CONTRIBUTING.md) covers desktop and CLI builds, tests, and how to send a change. The [Code of Conduct](CODE_OF_CONDUCT.md) applies to everyone here.

Ask questions on [Discord](https://thinkrail.ai/discord), and report bugs or request features in [GitHub issues](https://github.com/thinkrail/thinkrail/issues).

## License

[Apache License 2.0](LICENSE)
