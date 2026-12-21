# ThinkRail

[简体中文入门指南](README.zh-CN.md)

[![JetBrains incubator project](https://jb.gg/badges/incubator-plastic.svg)](https://confluence.jetbrains.com/display/ALL/JetBrains+on+GitHub)
[![GitHub stars](https://img.shields.io/github/stars/JetBrains/thinkrail?style=social)](https://star-history.com/#JetBrains/thinkrail&Date)
[![Discord](https://img.shields.io/badge/Discord-Join%20the%20chat-5865F2?logo=discord&logoColor=white)](https://thinkrail.ai/discord)

ThinkRail is an agentic IDE that gets better every time you use it. With Spec-Driven Development support, it learns your project as you work, becoming more capable and helpful over time.

We built a rich interface around the `pi` coding agent, isolated work into separate workspaces, and gave the agent durable project knowledge through the spec graph and reusable skills. With full extension support, ThinkRail can create the tools it needs based on how you work.

**Website:** [thinkrail.ai](https://thinkrail.ai/) · **Blog:** [thinkrail.ai/blog](https://thinkrail.ai/blog/) ·
**Discord:** [thinkrail.ai/discord](https://thinkrail.ai/discord)

⭐ If you find ThinkRail useful, give it a star. It helps others discover it.

<p align="center">
 <a href="https://www.star-history.com/jetbrains/thinkrail">
  <picture><source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/badge?repo=JetBrains/thinkrail&type=rank&theme=dark" /><source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/badge?repo=JetBrains/thinkrail&type=rank" /><img alt="Star History Rank" src="https://api.star-history.com/badge?repo=JetBrains/thinkrail&type=rank" /></picture> <picture><source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/badge?repo=JetBrains/thinkrail&type=trending&theme=dark" /><source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/badge?repo=JetBrains/thinkrail&type=trending" /><img alt="GitHub Trending Repository of the Day" src="https://api.star-history.com/badge?repo=JetBrains/thinkrail&type=trending" /></picture>
 </a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme-assets/workbench-dark.png">
  <img src=".github/readme-assets/workbench-light.png" alt="ThinkRail workbench: the Projects pane beside the left tool rail listing worktree workspaces and their Settled shelf, a finished pi conversation with its tool steps in the center under a chat header that shows only its cost, context figure and menu, the idle message box shrunk to a compact island, the resulting diff beside it, and the Specs tree above the changed-files list on the right with their tools on the edge rail" width="900">
</picture>
*From the left: An isolated workspace, a work session with an AI agent in that workspace, the code change made by the agent, and the spec tree.*

<a id="install"></a>

## Installation

ThinkRail ships in two forms: a native desktop installer and the self-contained `thinkrail` CLI. You can install them from out [Landing page](https://thinkrail.ai/#install).

For latest version, see the [Releases page](https://github.com/JetBrains/thinkrail/releases).


## What you get

- **Isolated workspaces.** Open any git repo as a project and create `git worktree` workspaces from it, each with its own branch and working directory. Agents can then work in parallel without touching your original codebase; when they finish, merge the results you want to keep and delete the rest. Ask a chat to do something "in a side workspace" and the agent starts that workspace and its chat itself, then checks how its chats and pull requests are doing. That works for a repository you don't have yet, too: after you approve, the agent clones it into your projects folder (`~/thinkrail` by default) and opens it as a project, for example to fix a good first issue it found for you. You can also attach existing git worktrees or explicitly work in the project folder.

  * Finished and dormant workspaces are settled when their pull request merges or closes, or after a quiet week, and return the moment you work in them again. If you set a number of days, ThinkRail also suggests removing the ones that stay settled that long; only clean, pushed workspaces are removed.

  * The topbar shows where the active branch stands against `origin`, and the state of its pull request. From there you can publish, push, or open a new PR described from the plan, the commits, your PR template, or an agent-written draft.

  * Once a GitHub PR is open, ThinkRail shows its CI checks and review decision, and lets you mark it ready, merge it, reopen it, or delete the remote branch.

  * Review someone else's pull request: type `/skill:reviewing-a-pr` in the New Workspace prompt (`⌘N`) or a project's chat (or run **Review a pull request…** from `⌘K`), and the prompt offers the repository's open pull requests as you type — filter by those waiting for your review, your own, drafts or author (the filter is remembered per project), or paste a number or link. Pick one, add an optional note on what to focus on, and send. The agent puts the pull request's code in a fresh workspace (starting a new one when the chat's own workspace already has work), measures it, maps what changed, hunts for defects and tries to reproduce or refute each one, then shows you a one-page brief and asks for your decisions. It drafts a GitHub review and posts it through your `gh` only after you confirm the text.

- **An IDE around the agent.** ThinkRail comes with Monaco editor tabs, a file tree integrated with git to show code changes as they happen, terminals, and document support. Reveal a file in Finder / Explorer / your file manager from its editor or diff tab menu or the Active tab commands. In Settings → Terminal, turn on **Copy on select** to copy terminal text when you finish selecting it; it is off by default and applies to open tabs too. `⌘`-click (`Ctrl`-click elsewhere) a URL, path or `file:line` location a terminal printed to open it: a URL in your browser, a file at that line in an editor tab, a folder in Files. Diff tabs use Inline in narrow panes and Split when there is room for two readable columns, following your code font; choosing either layout yourself keeps that choice for the tab. A **Wrap lines** toggle in the diff toolbar wraps long lines in either layout and is remembered on this client. Rendered Markdown previews have a heading outline that follows the section you're reading; hide it or move it to either side. The pane you're typing in carries an accent line, a frame briefly lights the pane the keyboard takes you to, and VS Code-style keys move you around: `F6` steps between panes, `⌘L` jumps to the chat input, `⌘0` to Projects, `⌘1`–`⌘9` to an editor group, and `` ⌃` `` to the terminal; `⌘\` splits the editor and `⌃⌘←` / `⌃⌘→` move a tab between groups; `⇧⌘F12` hides every side and bottom pane and brings back the ones it hid, as in JetBrains IDEs. In a chat, `⌘↑` steps from the input into the conversation, where arrows or `j`/`k` walk messages, tool calls and thinking blocks — a long message scrolls a line at a time until you have read its end — `Space` pages, `g`/`G` reach the ends, `→`/`←` unfold them, `C` copies and `O` opens the file a tool touched. Tab enters and leaves a panel's header toolbar as one stop, and arrows and Home/End move between its buttons. Enter on a file in the Files tree opens it with the keyboard inside: arrows or `j`/`k` scroll code, Markdown, tables, JSON, notebooks and PDFs a line, `Space` a page, `g`/`G` to the ends, and Esc goes back to the file's row. When the agent asks a question, `F6` (or `⇧Tab` from the input) lands on its options, `←`/`→` page its questions and `→` past the last one reaches Submit, `D` marks it for discussion, `I` steps into an HTML mockup and `⌘↵` answers. Review comments need no mouse either: Tab onto a diff and a line cursor moves with arrows or `j`/`k` (`h`/`l` switch sides, Shift extends), Enter comments, and rendered Markdown blocks, image regions and the swipe divider take the same keys. Press `F` outside a text field (a read-only code file counts) or `⌘;` anywhere for hint mode: every button, tab, row and field gets a short label — buttons that only show on hover, like a tab's ×, appear and get one too — and typing it presses that element (Shift on the last letter only focuses it); Esc leaves a text field, so `F` works from anywhere, and repeated Esc climbs back to the main area; a waiting agent question takes focus unless you're typing. Switch hint mode off in Settings → Extensions. In the sidebar trees `S` searches the visible rows and `h`/`j`/`k`/`l` move like the arrows. `⌘?` opens a filterable, near-fullscreen cheatsheet of every shortcut in columns, with the pane you're in highlighted (a Mac browser keeps `⌘?` for its Help menu, so use the keyboard icon at the bottom of the left tool rail or the palette there); tooltips show a button's shortcut. Settings works from the keyboard too: arrows move through the sections and from setting to setting without changing anything, Enter edits a setting (arrows then change it, Esc keeps it) and `→` reaches its buttons, Space flips a switch, Delete resets a setting to its default, and `S` or `/` searches every individual setting. Rebind shortcuts in Settings → Keyboard, a tree of shortcuts by area that you can filter by name or by keys — the global chords and the keys a tree, tab strip, chat, review or palette takes while focused (letters like `S`, `C` or `j`/`k`, and chords like `⌘↵`); arrows, Enter, Esc, Tab, Space, Home/End and PgUp/PgDn stay fixed. Bindings are saved on the host, so every window and browser follows, and export or import as a JSON file; extensions bring their own shortcuts, which you can rebind too.

- **Powerful chat features.** You can open several concurrent work sessions per workspace, each with its own model. Use the menu beside **Send review** or **Send all** to send review drafts to a particular open chat. Each chat tab shows the same attention dot as Projects when its session needs input or has an unread completion. Send a prompt, or queue it as a follow-up, delegate to subagents, and work together on a shared plan: the agent updates it, and you review and edit. While you are not typing, the message box shrinks to a compact island that shows what the agent is doing right now, led by the model's bubble (its ring shows the effort level; click it to switch model or effort) and followed by small bubbles for running subagents, background commands, MCP servers that need you and queued messages — click one to open a card of the chat's commands, subagents and MCP servers where you can check on them or stop them, pin the card to keep it docked next to the message box while work runs (with newest messages first, **Settings → Chat → Background work card** puts it under the header or at the bottom), or start typing to get the full box back (turn it off in **Settings → Chat → Collapse message box when idle**). When ThinkRail restarts while a chat's background commands or subagents are still running, the agent learns which of them were interrupted the next time you write to it or answer its question, so it doesn't wait for results that will never come. Attach any file with the paperclip, paste or drag and drop: images go to the model, and other files (PDFs, videos, text) are copied into the workspace's `.thinkrail/context/attachments/` folder for the agent to read. On Linux, use the paperclip or paste, since drag and drop of files isn't available there. Settings → Agents lists built-in, personal and project agents with their model policies and what each may do (edit or only read, start subagents, run background commands), and is where you make your own: **New agent** starts one blank, from a template (debugger, security auditor, docs writer, test runner), from a description you write (ThinkRail drafts it for you to review) or by importing your Claude Code agents once, listing what does not carry over. The editor has a field for every setting of an agent and shows what it would actually get under your Subagents limits, marking anything your settings lower; built-in agents can't be edited, so duplicate one under a new name to customize it. Saved agents are files (`~/.pi/agent/agents/` for yours, `.pi/agents/` in a project) that chats pick up from their next turn, and the editor notices when a file changed on disk meanwhile. The built-in agents are a scout (quick read-only recon on a fast model), a planner (forks the chat and saves one plan file under `.thinkrail/context/plans`, credited to the chat in Artifacts), a worker (edits, runs commands, may consult a scout, researcher or advisor), a reviewer (a clean-context code review, preferably on another provider's strongest model, that runs the project's checks and verifies the request's claims; its findings land in the **Review** panel, grouped by review round, where the chat fixes, dismisses with a reason or escalates each one to you and you can override its call, and a strip under the reviewer's card counts them; one review loop runs the reviewer at most as many times as **Settings → Models → Automatic fix rounds** allows), an advisor (a short second opinion from the strongest model of another provider, at most three per request) and a researcher (reads other repositories and docs, cloning them over https, with citations). Start an agent yourself by typing `@` at the start of the message — pick one, write its task and press **Start**: it runs in the background without a turn by the chat, shows in the chat and in Resources as started by you, and its report reaches the chat when it finishes (right away if the chat is idle, after its current step if it is working); **Hand to chat** on the report starts a reply about it. A planner's plan comes with a plan card that tells you when it was written and whether it has been edited since: **Implement here** has the chat write it into its TODO plan and work it, **With worker** hands it to a worker on the model you pick, **In a worktree** hands it to a worker that works in its own git worktree, **Edit** opens the plan file (edits count, since the plan is read when you decide), and **Set aside** records that you passed on it. A plan you asked for with `@planner` waits for your choice; one the chat asked for offers the same choices while the chat carries on. In plain `pi` the same is `/agent <name> <task>`, and a definition with `model_invocable: false` can be started only this way. Switch individual agents off globally in Settings → Agents to block new launches without interrupting ongoing work, and set delegation, concurrency and access limits in Settings → Subagents: with access set to read-only, no subagent can change files, and its shell runs only read-only commands; with Read and run checks it may also run the project's checks, which ThinkRail detects from `package.json` once you trust the project and you can edit under **Settings → Subagents → Checks**. With **Own worktree only** (or `access: "isolated"` on a call or an agent) a subagent edits in its own git worktree — a copy of your workspace, uncommitted files included, with its `node_modules` and `.env` files copied in copy-on-write (or your setup command run) — instead of yours: its card, tab and Resources row show what it changed (`+120 −30 · 5 files`), **Review changes** opens them in Changes, **Apply** merges them into your working tree without touching what you staged (a conflict lists the files, with **Apply with conflict markers** or **Discard**), and **Undo** takes an apply back. Only you apply by default; **Settings → Subagents → Chat applies clean changes** lets the chat apply clean merges itself, marked as applied by the agent. It keeps agents' work apart and reviewable, but it is not a sandbox: their shell can still reach any path you can. **Best of N** runs one task as 2–4 candidates side by side, each in its own worktree from the same starting point: type `/best-of` with the task, or pick **Best of N…** on a plan card, then choose the agent, a model per candidate (the chat's by default) and which of the project's checks to rank them by. The candidates start one after another (copying dependencies into each worktree takes a moment), and a **Compare** tab shows them blind as A–D — the labels are shuffled and the models stay hidden until you reveal them — with each one's checks (and their output), changes, cost, time and turns, a matrix of the files each touched, optional reviewer notes on each change on its own, **Review changes** and an A ↔ B diff in Changes. Ranking follows checks passed, then finished runs; no model picks the winner. **Apply** lands the one you choose (always your call, whatever the chat-applies setting says) and only then discards the others; a conflict writes nothing and keeps them all. When every candidate fails a check the same way, the tab says it is more likely the environment. The chat gets a note of what you applied without being woken, and Resources groups the candidates under one "Best of 3" row. For a change that splits cleanly, the chat can propose **parallel parts**: 2–4 workers, each in its own worktree from the same starting point, each owning the files its globs match (its edit tools refuse the rest) and given the same contract word for word. A card shows the breakdown first — each part's agent, model and files, any two parts that would own the same file (fix them with **Edit** or remove a part), and the turns it needs against the request's budget — and nothing starts until you **Approve** (or **Approve and raise budget**, or **Reject** with a reason). An **Integration** tab lists the parts in order with their changes and any files a part changed outside its globs; **Apply all in order** merges them one by one onto your current files, stops at the first conflict, asks before a part that strayed, then runs the project's checks in your workspace and wakes the chat to integrate the parts. The Models group there picks the strongest, fast and advisor models, each automatic by default. Subagents can start their own subagents (two levels deep by default) and run background commands that stop when they finish; all subagents of one request share a turn budget (200 by default, with an optional cost cap), and when it runs out they wrap up and the chat can raise it up to the maximum you set and send a subagent back to finish. A planner or worker that cannot go on without a decision asks the agent that started it, which answers, declines or passes the question up; a question meant for you (or one passed up to you, or an approval) appears in the chat's question card as "worker › scout asks", lights the subagents bubble and the chat's dot, marks the subagent **Needs you** in Resources, and sends a notification, while the subagent waits. A subagent's tab lists its questions with who answered what, and **Override** replaces a parent's answer with yours. Stopping a subagent stops the ones it started. The agent can also start a **peer**: a chat of its own, opened unselected in the tab next to it with a peer mark ("Peer of …"), that you can talk to like any chat. A peer never has more rights than the chat that started it (a read-only peer gets no editing tools and its shell runs only read-only commands), keeps running after the chat's turn and across restarts, and reports back to that chat: the peer's header chip sets when — **Auto** after every run and whenever it needs you, **When stuck** only when it fails, is cut off or needs you, or **Off** — and opens the parent chat. Peers can start peers, within the subagent depth limit; the chat's Resources lists its peers with what they are doing and their last report, and **Settings → Subagents → Peer chats** turns them off globally or per workspace. Keep pasting the same instruction? Turn on **Settings → Chat → Suggest saving repeated prompts**: when you type text you already sent in three other sessions, ThinkRail offers to save it once as a skill, a prompt template or an `AGENTS.md` rule, shows the file it will write for you to edit, and swaps the long text for the one-line command. It never delays a send, ignores links, paths and short nudges like "continue", and "Don't suggest for this text" is remembered. The **Context** tool beside the TODO list shows what fills the active chat's context window as it works — system prompt, tools, skills, `AGENTS.md` files, messages and tool results, with the largest items in each, free space and how close auto-compaction is — and compacts it on demand; click the context figure in the chat header to open it. The **Resources** tool next to it lists the active chat's background commands and subagents, running and finished, as a tree: the subagents and commands a subagent started sit under it, a collapsed one shows how many more it holds and the worst outcome among them, a row's Stop says everything it will stop, and a nested item's tab shows the path back to the chat. A one-line bar for its MCP servers names any needing attention and opens a list to sign in, reconnect or switch a server off for the chat. Click an item to preview its log, transcript or server detail in a tab, double-click to keep the tab, and stop running work from its row. A command that serves a local address shows its port in its row; click it, or **Open** in the command's tab, to open the page in your browser.

  - Long image histories stay within the model's declared image count: the oldest images become notes in the outgoing context, while the saved conversation keeps every original. Claude-family models without a declared count send at most the newest 100. A custom gateway can declare its actual limit per model with `inputLimits.images.maxPerRequest` in `pi`'s `models.json`.

- **Insights.** One *Insights* tab per workspace shows how your past `pi` sessions went. Open it from the chart icon after the tools at the top of the left sidebar (`Ctrl+Alt+I`, `⌃⌥I` on macOS, rebindable) or from the palette, or choose *Insights* in a chat's `⋯` menu, next to its cost and context figures, to open that chat's session in it. It hides the side panels to make room; `⇧⌘F12` brings them back. It opens on an overview of the project in cards, each leading to its full view, and once it has read the project the icon and a chat's *Insights* menu row show how many findings are waiting. Its navigation keeps the project's views, the sessions you opened and your comparisons in one place, so opening a session never adds another tab (*Open in new tab* does, when you want one beside the chat). For the project it lists rule-based findings with their evidence under *What to do*, such as skills that never load or commands that keep failing, charts usage and cost, ranks file hotspots, shows patterns in what the agent does and compares slices (A/B), and you can search every prompt, call and result. Per session you get an overview, a trace of every turn, model call and tool call on a timeline, its subagents, how it recovered from errors, what filled its context and why it was expensive, with a jump to any call in the chat. Tick two sessions, or use *Compare with…*, to compare them step by step. Costs are what `pi` recorded, with subagent spend it missed on its own line. Every number says where it comes from, nothing is applied for you, and it all runs on your machine from your local session files; nothing leaves it. The same analysis is an `/insights` command for plain `pi` ([`@thinkrail/pi-session-insights`](pi-extensions/session-insights/README.md), not on npm yet).

- **Find anything from one box.** `⌘K` (or a double tap of Shift) opens a palette that finds chats and the messages inside them, workspaces and projects, files in the current workspace, specs, and plans, with a preview pane. It also runs the app's commands, including the active tab's layout commands (split, move to another group or pane, new or remove group, close), and opens Settings sections or an individual setting, and with nothing typed it lists the chats waiting for you and where you've been recently. In the desktop app, `⌃Tab` jumps back to your previous workspace; hold `⌃` and keep pressing `Tab` to pick from your recent workspaces. Type a task and press `⌘↵` to open Create workspace with it as the prompt. Press `⌘⇧F` to find text inside the workspace's files as you type: matches are grouped by file, with match-case and whole-word toggles and a code preview, and `↵` opens the file at that line.

- **Chats without a project.** Ask, plan, or draft without a repository. Each chat gets its own scratch folder under **Chats** for its files, terminal, and plan, with no branch, review, or pull request. Start one from the Welcome screen, the Create dialog, the palette, or the Chats section; deleting a chat moves its whole folder to the Trash. When a chat turns into work, **Continue in workspace** has the agent write a handoff summary and starts a new workspace chat with it.

- **Artifacts that stay.** By default, everything the agent makes for you, such as design notes, mockups, diagrams, screenshots, and reports, lands in the workspace's git-ignored `.thinkrail/context/` folder. If you explicitly choose another persistent directory, including one outside the workspace, the agent saves there and links the actual file; files outside the artifacts folder are not published to Outputs. The Artifacts tool opens on **Outputs**: just the finished files the agent published for you — the mockup, not its drafts and assets — the same files it hands you as clickable cards in the chat. Its Smart view groups everything it showed, linked or published, and the one you picked, with the scripts and scratch renders behind each folded away; List and Tree show every file, newest first or by folder. Each round in the chat lists the artifacts it made. It also names the chat that wrote each file and the ignored files its runs left behind. A dot on its rail icon tells you something new arrived. Nothing there disappears on its own: if the agent deletes a file, it stays listed, and opening it brings it back. The agent is steered away from leaving new files in `/tmp`. Mention an artifact in the chat, reveal it in Files or in Finder / Explorer / your file manager, rename it, or cut and paste it into your project.

- **Always up-to-date specifications.** A connected graph of `SPEC.md` files lives beside the code; the agent reads, searches, and maintains it through dedicated `spec_*` tools, so project intent persists across sessions. The read-only Specs tool renders the graph as a tree in its own view. Type `#` and a question in the palette to find the spec sections that answer it, in any word order and word form, ranked the way the agent's own `spec_search` ranks them. Press `↵` to open the spec at that heading, or `⌥↵` to ask the agent in a new chat when the specs phrase it differently.

- **Skills.** ThinkRail loads your `pi` skills and any already in your project, and ships built-in workflow and guide skills — including `/skill:about-thinkrail` (structured answers on ThinkRail's concepts, UI, shortcuts, settings, and troubleshooting) and `/skill:configuring-thinkrail` (an interactive post-wizard health check and tune-up), both also reachable from the Welcome screen and `⌘K`. It can also import skills from Claude, Codex, and other coding agents: switch them on in Settings → Skills, or per project in the Skills dialog, which also shows the size of your skill catalog. A large library is listed within a small prompt budget, and the agent finds the rest with a skill search.

- **Agent tools beyond the shell.** Thanks to the ThinkRail GUI, your AI agent can ask you structured multiple-choice questions in the chat instead of guessing, draw Mermaid diagrams, and show comparisons and file previews. Tall diagrams stay in a bounded viewport: zoom and drag to pan in place, or open them full screen. When the agent proposes a UI change, it shows a before/after mockup you can comment on like a diff; in a browser, the agent's mockups are clickable prototypes whose scripts run in a sandbox with no network access. Any HTML file, from a mockup to a generated report, opens in your browser from its tab, its preview or the Files menu. When a question's options come with mockups, open them full screen to flip through them, put two side by side (two HTML mockups scroll together and also compare with a swipe or an overlay), or see them all at once, and pick one right there. When it is done and waiting for you, it can suggest what you might send next as numbered one-click chips above the composer: `⌥1`–`⌥9` sends one from anywhere but the terminal, the code editor and dialogs, and Shift+click or `⇧⌥1`–`⇧⌥9` puts it in the input to edit first (both rebindable in Settings → Keyboard).

  - Settings → Extensions lists everything installed in one list — built in, community ThinkRail extensions and `pi` packages, each with a badge and what it adds in plain words — with failures and updates pinned on top under **Needs attention**. Open one to see what it adds, its settings and its version, and to update or remove it. **Add extension** opens the **Discover** tab, which lists community extensions with what each adds; its **Install from a link…** installs any ThinkRail extension or `pi` package by source (npm, git, a local folder or a pi.dev link). A ThinkRail extension always works in all your projects; a `pi` package can also be limited to the current project once you trust it. `pi`'s built-in MCP client and tool search are switched under Settings → MCP servers → Engine features.
  - **Install ThinkRail extensions** from the same page: pick one in **Discover**, the community catalog (listed automatically from npm, not reviewed) also shown at [thinkrail.ai/extensions](https://thinkrail.ai/extensions/), or paste an npm name, git URL or folder into **Install from a link…**. An extension adds agent tools, skills and on/off settings, and draws its own cards in the chat. To build and publish your own, follow the [guide](https://thinkrail.ai/docs/build-an-extension/), or ask the agent to make one: it writes the extension and installs it for you.
  - The tools behind the questions, diagrams, previews, and next-message suggestions are also published as plain `pi` packages: `pi install npm:@thinkrail/pi-ask-user-question` for the questions ([`@thinkrail/pi-ask-user-question`](https://www.npmjs.com/package/@thinkrail/pi-ask-user-question)), `pi install npm:@thinkrail/pi-visualize` for the diagrams and previews ([`@thinkrail/pi-visualize`](https://www.npmjs.com/package/@thinkrail/pi-visualize)), and `pi install npm:@thinkrail/pi-next-steps` for the next-message suggestions ([`@thinkrail/pi-next-steps`](https://www.npmjs.com/package/@thinkrail/pi-next-steps), sent with Alt+1…9 in the terminal), so a vanilla `pi` in the terminal gets the same tools.

- **MCP servers.** Connect the MCP servers in your `pi` `mcp.json`, or configure them in Settings → MCP servers. Your own servers, which apply to every project, can be added, switched on or off and removed there even with no project open. ThinkRail asks in the chat before calls that the server does not mark read-only, or always allows the tools you trust in a project. Servers a repository defines stay off until you approve them. ThinkRail signs you in to OAuth servers from Settings and shows each chat's servers next to its background commands and subagents, with each server's state and the chat's calls to it — how many failed, which tools it used, and a jump to any call in the chat.

- **Your providers, your credentials.** Sign in with [JetBrains AI](https://www.jetbrains.com/ai/) or connect any provider through `pi`'s own auth (except `pi`'s Google AI Ultra plan sign-in, which ThinkRail does not offer yet). ThinkRail has no accounts of its own.
  Model pickers open on your current choice; hover a row to read its full name and ID, or copy a model's canonical ID from its row.

- **Your `pi` setup.** ThinkRail reads your existing `pi` configuration (`~/.pi/agent`). To use another one (for example, a personal `~/.pi/agent-personal`), or to pass extra environment variables to the agent, terminals and MCP servers, set them in Settings → Environment. The configuration becomes active on the next start. Settings → Models also holds `pi`'s prompt-cache warming (off, only while a run is active, or also between runs); ThinkRail keeps it to active runs unless you choose otherwise, so idle chats don't spend in the background.

- **Your own model servers.** Go to Settings → Providers → Custom servers and connect a company LLM gateway or a model running on your own machine. Any OpenAI-compatible server fits: LiteLLM, sglang, vLLM, Ollama, LM Studio, or llama.cpp.

  - Choose the server's **API**: **Chat Completions** or **Responses**. The **Find models** button lists the models available on the server, together with their capabilities. The server is saved to `pi`'s `models.json`. Its models appear in the chat model picker, and in the `pi` CLI alike.

- **Desktop app or browser.** A native desktop app, or the `thinkrail` CLI that opens the same app in your browser. Both embed the same engine host. App state lives under `~/.thinkrail`; set `THINKRAIL_DATA_DIR` to keep it elsewhere (for example `~/.local/state/thinkrail`).

- **Your language.** ThinkRail uses your system language or a language you pick in Settings → Language: English, Japanese, Korean, Polish, Russian, Simplified Chinese, Spanish, Traditional Chinese (Taiwan), or Ukrainian. You can add a language ThinkRail doesn't ship yet by putting a translated locale file, for example `de.json`, in `~/.thinkrail/locales`. (Tell your AI agent to do it for you!)

- **Your themes.** In Settings → Appearance, you can choose from dark, light, minimal, and high-contrast themes. You can also make your own theme by copying a bundled `*.theme.json`, changing its id and colors, and saving it to `~/.thinkrail/themes`. (Again, tell your AI agent to do it for you!) A **Density** slider on the same page makes the rows and spacing of panes, menus, lists and settings denser or roomier in five steps without changing the text size; each computer and browser keeps its own.

- **Your fonts.** In Settings → Text & fonts, you can pick the interface and code fonts and set separate line widths for chat and for code. You can choose from the bundled Geist and JetBrains Mono, any font installed on your computer, and font files kept in `~/.thinkrail/fonts`, with fallback fonts for icon glyphs, a code size, a separate terminal size if you want one, ligatures, and a text-weight slider.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme-assets/specs-dark.png">
  <img src=".github/readme-assets/specs-light.png" alt="The Specs tool, opened from the right edge rail, listing the project's spec tree while the product goal spec is rendered in the editor" width="900">
</picture>
*The project's spec graph as a tree (on the right), with the spec itself rendered alongside in the center.*

## Installation details

### Desktop

Download the `thinkrail-desktop-*` asset for your platform:

- **macOS 14+ (Apple Silicon or Intel)**: open the DMG for your architecture: `thinkrail-desktop-darwin-arm64.dmg` or `thinkrail-desktop-darwin-x64.dmg`.
- **Windows x64**: extract the complete setup ZIP, then run the executable.
- **Linux x64 / ARM64**: extract the setup tarball and run `installer`. Desktop builds need glibc 2.38+ with GTK 3, WebKitGTK 4.1, Ayatana AppIndicator 3, librsvg 2, and Ubuntu 24.04 or newer, plus `libnotify-bin` for desktop notifications:
  
  ```bash
  sudo apt install libgtk-3-0 libwebkit2gtk-4.1-0 libayatana-appindicator3-1 librsvg2-2 libnotify-bin
  ```

There are two update channels: stable and nightly. In the ThinkRail desktop app, you can check them in **Settings → Updates**: **Download** → **Install & Restart**.
### Command line

The installer downloads the right binary, verifies its SHA-256 checksum, and puts `thinkrail` on your PATH.

**macOS / Linux** (also Windows under Git Bash):

```bash
curl -fsSL https://raw.githubusercontent.com/JetBrains/thinkrail/main/install.sh | bash
```

**Windows**: the same command works from cmd and PowerShell:

```powershell
powershell -c "irm https://raw.githubusercontent.com/JetBrains/thinkrail/main/install.ps1 | iex"
```

Then run `thinkrail`, optionally with a git repo to open as a project:

```bash
thinkrail ~/code/my-repo
```

* `thinkrail` needs `git` on your PATH and a model provider. You can sign in with JetBrains AI from the app or use your own provider credentials. The first launch walks you through connecting a provider and picking a project; **Start a new project** creates an empty git repository (in your projects folder, `~/thinkrail` by default; change it in **Settings → Workspaces**), so you don't need one ready.
* **Add project → Clone repository…** clones a Git URL into a new folder on the computer running ThinkRail and opens it as a project. It starts in your projects folder; choose another parent folder or folder name, optionally limit the history depth, or cancel an in-progress clone.
* GitHub and other Git hosts work with the Git credentials and SSH keys already on your machine.
* `thinkrail --help` lists the flags, and `thinkrail --version` prints the build.

<details>
<summary><strong>Nightly builds, pinned versions, updates, and uninstall</strong></summary>
The installer takes `--channel stable|nightly` and `--version`; a pinned version must belong to the
selected channel:

```bash
curl -fsSL https://raw.githubusercontent.com/JetBrains/thinkrail/main/install.sh | bash -s -- --channel nightly
curl -fsSL https://raw.githubusercontent.com/JetBrains/thinkrail/main/install.sh | bash -s -- --channel stable --version 0.3.1
curl -fsSL https://raw.githubusercontent.com/JetBrains/thinkrail/main/install.sh | bash -s -- --channel nightly --version 0.4.0-nightly.2
```

On Windows the options are environment variables (`THINKRAIL_CHANNEL`, `THINKRAIL_VERSION`, `THINKRAIL_PREFIX`, `THINKRAIL_NO_MODIFY_PATH`):

```powershell
$env:THINKRAIL_CHANNEL='nightly'; irm https://raw.githubusercontent.com/JetBrains/thinkrail/main/install.ps1 | iex   # PowerShell
set "THINKRAIL_CHANNEL=stable" && set "THINKRAIL_VERSION=0.3.1" && powershell -c "irm https://raw.githubusercontent.com/JetBrains/thinkrail/main/install.ps1 | iex"   # cmd
```

If you keep ThinkRail running, it periodically checks for updates and, when it finds one, shows an "Update available" button in the GUI.

`thinkrail uninstall` removes the executable, the PATH entry the installer added, and the install metadata; it then asks whether to delete your app state (`~/.thinkrail`, or `THINKRAIL_DATA_DIR` when set) (kept by default; `--remove-data` deletes it, and `-y` skips the questions).

If you prefer a manual install, download a binary and the `SHA256SUMS` from the releases page, and verify the checksum. For self-update to work, rename it to `thinkrail` (`thinkrail.exe` on Windows) and place it at `<prefix>/bin/thinkrail[.exe]`; a binary kept under its release filename or elsewhere must be replaced manually or reinstalled with the script.

</details>

### Platform notes

| Platform | Desktop | CLI |
| --- | --- | --- |
| macOS Apple Silicon / Intel | DMG | signed binary |
| Windows x64 | signed setup executable and app binaries | signed `.exe` |
| Linux x64 / ARM64 | setup tarball, unsigned | unsigned |

JetBrains signs the Windows CLI, the desktop setup executable, and every executable and DLL the desktop app installs. The macOS CLI is signed but not yet notarized. Signed and notarized desktop DMGs must come from the coordinated JetBrains service pipeline; older published DMGs and locally built packages may still be unsigned and blocked by Gatekeeper. Linux artifacts are unsigned.

## Analytics & privacy

ThinkRail apps collect basic usage events: launches, chat creation, message sends, and provider connections. The data is tied to a random installation ID. Usage analytics never include prompts, code, files, credentials, or account identity. Error reports are always sent as well, tied to the same installation ID, so we can fix crashes: they include the error type and code, and where in ThinkRail's own code it happened. They never include error messages, file paths, names, URLs, or anything from your projects or extensions.

Fatal crashes also leave a local report in `~/.thinkrail/logs/crash.log`. Each record keeps error text and stack frames, masks common credential fields and formats, and is limited to 64 KiB. The directory and file use owner-only permissions on POSIX systems. These local records are not sent as analytics; they can still contain project text that automatic credential redaction cannot recognize.

Additional product usage is shared only while **Share additional usage data** is on; the switch is offered during first-run setup (or right after you skip it) and lives in **Settings → Privacy**. From the command line, `thinkrail --no-analytics` (or `THINKRAIL_NO_ANALYTICS=1`) turns additional sharing off for that launch. With additional sharing on, a packaged build may open the ThinkRail blog in your browser once to link your installation to the website visit that brought you here - only where you accepted marketing cookies on the website or no consent is required, and that link expires after 30 days.

Feedback surveys are separate from usage analytics. ThinkRail may invite you to a short survey, and you can also open it from **Settings → Share feedback**. Your answers, including anything you type, are sent to the ThinkRail team only when you press **Send**, and tied to the same random installation ID, not to your name or account. Please don't include secrets, code, or personal data. To have your answers deleted, email [info@thinkrail.ai](mailto:info@thinkrail.ai).

The ThinkRail apps and the ThinkRail website ([thinkrail.ai](https://thinkrail.ai/)) use PostHog Inc. services for analytics. The website also uses PostHog Surveys to collect feedback after a desktop download and, only if you choose to provide it, your email address, which is used to ask for further feedback and to send product updates. PostHog's privacy policy is at [posthog.com/privacy](https://posthog.com/privacy).

## Under the hood

ThinkRail is a thin host that runs `pi` in-process and bridges it to a web UI. `pi` owns models, skills, compaction, cost, and session state. ThinkRail owns workspace management, the GUI, and the contracts between the engine and the GUI.

* **Engine** (`packages/server` + `packages/shared`): a `Bun.serve` HTTP+WS host with one in-process `pi` session per chat, launched by `apps/cli` or `apps/desktop`.
* **Contracts** (`packages/contracts`): the typed, versioned protocol between the engine and the GUI.
* **GUI** (`apps/web`): React 19 + Zustand + Tailwind v4, shipped independently; it communicates with the engine through the contracts.

`goal-and-requirements.md` and `architecture.md` are the product and design specs. ThinkRail is developed spec-first: a `SPEC.md` sits beside every module, and when a change made by an AI agent moves a boundary or a contract, the spec is updated in the same change.

## Developing ThinkRail

You need **Bun** 1.4.4 (the pinned package manager and runtime), **Node.js** ≥ 22.23.4 (the in-process `pi`
engine needs ≥ 22.19; the website build and typecheck need ≥ 22.23.4 for Astro 7.4), and an AI provider for
agent work.

```bash
git clone https://github.com/JetBrains/thinkrail.git
cd thinkrail
bun install
bun run dev                          # host + web client together; Ctrl+C stops both
```

```bash
bun run --filter @thinkrail/cli dev  # browser launcher
bun run build:binary                 # standalone CLI artifact
bun run desktop:dev                  # package and open the Electrobun app
bun run desktop:build                # package without opening it
```

[`CONTRIBUTING.md`](CONTRIBUTING.md) covers the checks, the end-to-end suites, desktop packaging, and the repository layout.

## Contributing

Contributions are welcome. See [`CONTRIBUTING.md`](CONTRIBUTING.md). This project and community are governed by the [Code of Conduct](CODE_OF_CONDUCT.md).

## Community

Join us on [Discord](https://thinkrail.ai/discord) to ask questions, share what you're building, and talk to the team. Bugs and feature requests go to [GitHub issues](https://github.com/JetBrains/thinkrail/issues).

## License

Licensed under the [Apache License 2.0](LICENSE).
