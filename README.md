<p align="center">
  <img src="packages/shared/assets/icon.svg" alt="OMT — oh-my-thinkrail" width="160" height="160" />
</p>

# oh-my-thinkrail

[简体中文入门指南](README.zh-CN.md)

A fork of [ThinkRail](https://github.com/JetBrains/thinkrail), adapted for the **Tomato workflow** and
issue-centered development collaboration.

The goal is to use **GitHub and GitLab Issues as durable records of key session decisions and
summaries**, so people and agents can resume work without depending on a single chat history or
machine. Issues capture goals, design decisions, progress, verification results, and handoffs—not full
chat transcripts or private reasoning.

This fork explores more efficient ways to collaborate across design, implementation, and review,
while retaining ThinkRail's [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)-based
sessions and isolated Git worktrees.

## Current scope

Issues integration is experimental and covers GitLab and GitHub repositories. The provider follows the
repository address — only `github.com` is GitHub, every other host is GitLab. Connections use access tokens. It includes:

- HTTP(S) project association from the Issues panel or after opening or cloning a repository. Configure the source address and token first, then trust the project to load Issues. Existing project-resource or skill trust is recognized, without another grant. Only open, trusted repositories are offered for linking; operation-lock contention appears beside the Issue title without granting unlock authority.
- Personal access tokens stored in the host's OS credential vault, with explicit consent for non-local
  HTTP connections and no plaintext storage fallback.
- An issue list with one **Implement** action. Sessions use the Issue title; implementation
  creates or reuses an owned `.worktrees/issue-<IID>` workspace. If that workspace is removed, the Issues
  tool offers explicit recovery only after its checkout, Git registration, and ThinkRail workspace record
  are all absent. Recovery preserves the old branch and starts a separate chat; archived Issue chats remain
  independently readable as read-only history. Deleted uncommitted files and transcripts already removed
  by earlier versions cannot be recovered. Each new implementation session starts with design, reuses
  accepted decisions, and announces the handoff to implementation in chat. Problems found during the
  build can return it to design in the same session and worktrees.
  The issue card shows startup and chat-opening feedback immediately, with stage actions disabled until
  navigation finishes or an error is reported.
- **Linked repositories**: an issue can name other open projects it also touches. Implementation
  prepares a worktree in each of those repositories before its design phase, under its own
  `.worktrees/`. New standalone associated checkouts use `issue-<IID>-<binding digest>-<primary HEAD prefix>`:
  the primary main checkout's HEAD is frozen at first implementation preparation, so later joins and
  retries keep the same version identity. Existing checkouts and project-group layouts keep their paths.
  Implementation starts a single session only when every checkout is ready, and tags each worktree in the
  project rail with the issue number (`#23`, and `#23(master)` for the issue's primary worktree).
  Single-repository workspaces show no issue tag. The Issues list reads linked-repository indicators
  automatically on initial load and refresh. Changes, review and commits stay attributed per repository; commits
  across repositories are not atomic, so a failure keeps the successful ones and is reported. Build
  and integration paths between the worktrees are the agent's normal reviewed work, not automatic.
- **Project groups**: "Import folder as project group…" scans a folder (the folder itself may be a
  repository or not) for nested Git repositories up to six levels deep, skipping hidden, dependency
  and build folders and never following symlinks, lets you untick any, and opens the rest as projects.
  The outer folder is usually a plain folder (as with Google `repo` or `west`) and never has to be a
  repository. The project rail lists the members flat under the group header, sorted and labelled by
  relative path (a folder that is itself a repository is just another member, `.`). Clicking the
  group name opens its Default workbench; the group overview button opens the group's Issues as a
  collapsed-by-default list (each row shows
  how many repositories the Issue touches, how many changed, its commits and uncommitted files; expand
  it for every repository's Issue branch, commits since its start, commits behind the default branch
  and uncommitted files), a warning only when a repository's main directory has uncommitted changes or
  is far behind, and Rescan, Fetch all and Remove
  group (which only ungroups or closes the projects; nothing on disk changes). An Issue started from a
  group member begins with only its own repository; the other members are read-only references until
  you or the agent (with your confirmation) join one, which creates its worktree from a fresh
  `origin/<default>` in the same `.worktrees/issue-<n>…/` folder that mirrors the original layout, so
  relative paths between repositories keep working. Unchanged joined repositories can be cleaned up in
  one step. Submodules are not imported as separate repositories.
- New Issue sessions load the built-in Tomato workflow extension's skill and start once with the Issue body and
  complete comments, using the effective interface language. Manage the built-in Tomato Issue workflow
  in Settings → Extensions & skills. Reopening a session only opens its history.
  Session-bound tools read current Issue context, create explicitly requested follow-up Issues in the same
  repository and tracker, and publish deliberate summaries without exposing tokens.
  Implementation sessions can also read the bound provider's current MR state, target SHA and CI/readiness facts, including failed GitLab jobs and bounded log excerpts; this inspection is read-only and does not change MR state.
  Summary publication is best-effort: missing tools or failed/uncertain posting do not block work or ending
  the session. The chat handoff reports work results and publication status separately; automatic turn-end
  posting is not enforced.
  Referenced design documents and implementation plans are included in full as Issue comments; long documents
  use ordered, individually confirmed parts. Background specs are not attached merely because they were read.
  Publication stops on failure or uncertainty, including remaining document parts, without forcing a
  recovery questionnaire just to end the session. For explicitly requested recovery, reuse the original
  operation ID and exact summary with
  `issue_record_summary`'s `recovery: "reconcile"` to recover a unique matching published comment.
  Both recovery modes require explicit **human confirmation**; selecting the recovery enum represents
  that confirmation, never an agent inference. For `reconcile`, the human confirms adopting the exact-body
  receipt, which does not prove original authorship. `retry-confirmed-unpublished` requires human
  confirmation that the original request/process ended and remote publication did not happen, plus
  authorization to retry. Absence, errors and timeouts are not proof. Legacy intents can retry once
  with that confirmation, fresh zero exact matches and a durable exclusive retry fence; uncertainty
  after retry can only be reconciled, including after restart.

- Cross-repository dependency preflight requires explicit repository delivery registration and a
  provider-verified upstream MR identity. It does not infer compatibility from an MR link or independent
  CI. Configure `.thinkrail/issue-compatibility.json` in the trusted downstream worktree with
  `version: 1`, an argv `command` array, `timeoutMs` (1–300000), and `coverage` containing `api`, `abi`,
  `protocol`, `conflict` and `checks`, each `checked` or explicitly `not-applicable` (at least one checked).
  The command must validate that coverage against the exact versions supplied as JSON in
  `THINKRAIL_ISSUE_COMPATIBILITY_CONTEXT`; only exit zero on an unchanged clean checkout produces
  host-observed evidence. Missing configuration, timeout, failed checks or changed versions block pairing.
  Configuration is executable project code: review it before trusting/running it, and keep local-only
  configuration gitignored. Passing preflight never authorizes a push or merge.

Starting an implementation session does not require a separate design approval. It designs first and
continues into implementation once the requirements are agreed. Completing design and implementation stage
reports advances the workflow label to `workflow::in-progress` and `workflow::in-review`; a host-verified
PR/MR merge or explicitly requested, host-verified Issue closure advances it to `workflow::done`.
These transitions replace stale or duplicate workflow labels
and preserve unrelated labels. Label updates do not create, ready or merge requests, or close the Issue;
those remain separate provider operations. Read-only MR/CI inspection is available; automated
push/MR/CI/merge delivery is not implemented.

- **Isolated workspaces.** Open any git repo as a project and create `git worktree` workspaces from it, each with its own branch and working directory. Agents can then work in parallel without touching your original codebase; when they finish, merge the results you want to keep and delete the rest. Ask a chat to do something "in a side workspace" and the agent starts that workspace and its chat itself, then checks how its chats and pull requests are doing. That works for a repository you don't have yet, too: after you approve, the agent clones it into your projects folder (`~/thinkrail` by default) and opens it as a project, for example to fix a good first issue it found for you. You can also attach existing git worktrees or explicitly work in the project folder.

Issue listing, confirmed stage reports and per-repository Draft PR/MR delivery are available on GitHub
and GitLab with the same label transitions. Provider-specific approval receipts and merge remain outside
this confirmation workflow. GitHub Enterprise Server and complete cross-machine handoffs remain project
goals. Existing upstream GitHub pull-request features are separate from Issues integration.

## GitHub and GitLab Issues

Each group has its own Default workspace in the project tree from host protocol v148. Click the group
name or its Default row to enter the full workbench directly: start group conversations, open terminals
at the group root, read group Specs and connect group Issues without choosing a primary repository.
New conversations start with an empty input and belong to the group. Conversations and terminals work in the original folders. Member repositories retain their own isolated
workspaces and repository delivery tools.

In **Group Home → Group Issues**, paste a GitLab group URL such as
`https://gitlab.example/groups/engineering/platform/-/issues`, confirm the instance (including any
installation prefix), and supply an access token that can read the group. Owned projects and nested subgroups
are included; each Issue shows its project namespace so equal per-project numbers remain distinct.
Filter by assignee or author using a display name or username; filters combine and apply to the complete
loaded list. From host protocol v149, use the same Issue links, previews, repository association,
single **Implement** control as repository Issues. Bound sessions belong to the group;
implementation prepares worktrees for linked member repositories. Returning to the panel reuses its
loaded list; use Refresh Issues to fetch updates.
Group connections belong to the group; repository Issues forms connect individual repositories.

Repository connections on both providers support listing Issues, reading their descriptions and comments, starting **Design**
and **Implement** sessions, reopening those sessions, and publishing session summaries as comments.
After each stage, the complete report is published and the workflow label advances. Design sets
`workflow::in-progress`; implementation sets `workflow::in-review`; a host-verified PR/MR merge or
explicitly requested Issue closure sets `workflow::done`. The closure path requires a completed host
receipt matching the current closure time; it does not verify outstanding acceptance criteria.
Missing, stale or duplicate workflow labels are normalized, preserving unrelated labels.
Delivery is another
separate confirmation per repository and creates only Draft PRs/MRs after an ordinary non-force push. Existing opened same-repository requests
may instead receive an explicitly confirmed exact `force-with-lease` update; autonomous policy and
unconditional force never authorize history replacement. Delivery
reviews the current committed version and PR/MR content directly; it does not require historical design or
implementation stage-confirmation records. Local uncommitted files are not pushed and do not block the
card: the agent verifies necessary changes are committed and asks about doubtful files, leaving private
configuration and unrelated edits intact.
With host protocol v114 or newer, the existing eye-button preview shows the complete Issue:
its description followed by all ordinary comments, authors, timestamps and Markdown attachments.
The title remains an external link, and the preview keeps its original expand/collapse layout.
Incomplete reads report an error rather than silently truncating comments. Comment writing/editing
is not included. Hosts on v113 retain the description-only eye preview.

Issue cards, labels and Tomato stage grouping use the same presentation on both providers; GitHub pull
requests are excluded from the Issue list. On host protocol v113 or newer, the eye button previews
an Issue's Markdown body and images in place, including closed Issues. Only one body is expanded at a
time; refresh collapses it. The preview does not include comments; use the title link for the full
provider page. Private attachment images may require access through the provider website.

- **Review a pull request.** Type `/skill:reviewing-a-pr` in the New Workspace prompt (`⌘N`) or a project's chat (or run **Review a pull request…** from `⌘K`), and the prompt offers the repository's open pull requests as you type — filter by those waiting for your review, your own, drafts or author (the filter is remembered per project), or paste a number or link. Pick one, add an optional note on what to focus on, and send. The agent puts the pull request's code in a fresh workspace (starting a new one when the chat's own workspace already has work), measures it, maps what changed, hunts for defects and tries to reproduce or refute each one, then shows you a one-page brief and asks for your decisions. It drafts a GitHub review and posts it through your `gh` only after you confirm the text.

  For plan-step reviews with Automatic fix cycle enabled, Settings → Models → Review lets you choose 1–10 automatic fix rounds per step (default 3).

- **An IDE around the agent.** ThinkRail comes with Monaco editor tabs, a file tree integrated with git to show code changes as they happen, terminals, and document support. Reveal a file in Finder / Explorer / your file manager from its editor or diff tab menu or the Active tab commands. In Settings → Terminal, turn on **Copy on select** to copy terminal text when you finish selecting it; it is off by default and applies to open tabs too. `⌘`-click (`Ctrl`-click elsewhere) a URL, path or `file:line` location a terminal printed to open it: a URL in your browser, a file at that line in an editor tab, a folder in Files. Diff tabs use Inline in narrow panes and Split when there is room for two readable columns, following your code font; choosing either layout yourself keeps that choice for the tab. A **Wrap lines** toggle in the diff toolbar wraps long lines in either layout and is remembered on this client. Rendered Markdown previews have a heading outline that follows the section you're reading; hide it or move it to either side. The pane you're typing in carries an accent line, a frame briefly lights the pane the keyboard takes you to, and VS Code-style keys move you around: `F6` steps between panes, `⌘L` jumps to the chat input, `⌘0` to Projects, `⌘1`–`⌘9` to an editor group, and `` ⌃` `` to the terminal; `⌘\` splits the editor and `⌃⌘←` / `⌃⌘→` move a tab between groups; `⇧⌘F12` hides every side and bottom pane and brings back the ones it hid, as in JetBrains IDEs. In a chat, `⌘↑` steps from the input into the conversation, where arrows or `j`/`k` walk messages, tool calls and thinking blocks — a long message scrolls a line at a time until you have read its end — `Space` pages, `g`/`G` reach the ends, `→`/`←` unfold them, `C` copies and `O` opens the file a tool touched. Tab enters and leaves a panel's header toolbar as one stop, and arrows and Home/End move between its buttons. Enter on a file in the Files tree opens it with the keyboard inside: arrows or `j`/`k` scroll code, Markdown, tables, JSON, notebooks and PDFs a line, `Space` a page, `g`/`G` to the ends, and Esc goes back to the file's row. When the agent asks a question, `F6` (or `⇧Tab` from the input) lands on its options, `←`/`→` page its questions and `→` past the last one reaches Submit, `D` marks it for discussion, `I` steps into an HTML mockup and `⌘↵` answers. Review comments need no mouse either: Tab onto a diff and a line cursor moves with arrows or `j`/`k` (`h`/`l` switch sides, Shift extends), Enter comments, and rendered Markdown blocks, image regions and the swipe divider take the same keys. Press `F` outside a text field (a read-only code file counts) or `⌘;` anywhere for hint mode: every button, tab, row and field gets a short label — buttons that only show on hover, like a tab's ×, appear and get one too — and typing it presses that element (Shift on the last letter only focuses it); Esc leaves a text field, so `F` works from anywhere, and repeated Esc climbs back to the main area; a waiting agent question takes focus unless you're typing. Switch hint mode off in Settings → Extensions & skills. In the sidebar trees `S` searches the visible rows and `h`/`j`/`k`/`l` move like the arrows. `⌘?` opens a filterable, near-fullscreen cheatsheet of every shortcut in columns, with the pane you're in highlighted (a Mac browser keeps `⌘?` for its Help menu, so use the keyboard icon at the bottom of the left tool rail or the palette there); tooltips show a button's shortcut. Settings works from the keyboard too: arrows move through the sections and from setting to setting without changing anything, Enter edits a setting (arrows then change it, Esc keeps it) and `→` reaches its buttons, Space flips a switch, Delete resets a setting to its default, and `S` or `/` searches every individual setting. Rebind shortcuts in Settings → Keyboard, a tree of shortcuts by area that you can filter by name or by keys — the global chords and the keys a tree, tab strip, chat, review or palette takes while focused (letters like `S`, `C` or `j`/`k`, and chords like `⌘↵`); arrows, Enter, Esc, Tab, Space, Home/End and PgUp/PgDn stay fixed. Bindings are saved on the host, so every window and browser follows, and export or import as a JSON file; extensions bring their own shortcuts, which you can rebind too.

To connect, enter a **Repository address** and a personal access token in the Issues tool:

- `https://github.com/owner/repository.git` selects GitHub automatically. Classic and fine-grained PATs
  are accepted; the token needs access to the repository and Issues read/write permission to publish
  comments. GitHub Issues requires host protocol v110 or newer.
- GitLab addresses select GitLab, including self-hosted instances with a confirmed instance URL.
- Each local project has at most one Issue association: GitHub, GitLab, or none. Disconnect the current
  association before switching trackers in the UI.

The connection token remains in the host OS credential vault, never in agent prompts. GitHub Enterprise
Server and SSH/SCP repository addresses are not supported by this association flow. Stage confirmation
and draft delivery require the current host capability; older hosts do not perform these writes.

## Matrix mobile integration

Settings → Integrations → Matrix can connect a dedicated bot account using either a one-time password login or an existing
access token. The access token is stored in the host OS credential vault; the password is not retained.
ThinkRail creates a private `OMT` Space, project Spaces and active session rooms for open trusted projects,
invites the single configured controller MXID, and mirrors readable user/assistant transcript text for use
from standard Matrix clients. Assistant text streams through standard message edits at approximately
one-second intervals, then finalizes in the same message. Thinking and raw tool output are not mirrored. Only that exact controller MXID
can send ThinkRail commands; room membership alone does not grant control. Other invited room members can
read mirrored history, and they cannot post in the rooms. The initial bridge does not support encrypted
rooms, so the homeserver can read message contents. Disconnecting removes the local token and stops the
bridge but leaves Spaces, rooms and message history on the homeserver. Matrix command delivery is fail-closed
when the host was offline or the acceptance result is uncertain: resend only after checking the room's
ThinkRail status/transcript. Homeserver access defaults to HTTPS/public DNS. Settings can explicitly acknowledge HTTP/private-network access for one exact homeserver address; this sends credentials and content without transport encryption. Loopback, link-local and metadata destinations remain blocked.

## Inherited IDE capabilities

- **Powerful chat features.** You can open several concurrent work sessions per workspace, each with its own model. Use the menu beside **Send review** or **Send all** to send review drafts to a particular open chat. Each chat tab shows the same attention dot as Projects when its session needs input or has an unread completion. Send a prompt, or queue it as a follow-up, delegate to subagents, and work together on a shared plan: the agent updates it, and you review and edit. When ThinkRail restarts while a chat's background commands or subagents are still running, the agent learns which of them were interrupted the next time you write to it or answer its question, so it doesn't wait for results that will never come. Attach any file with the paperclip, paste or drag and drop: images go to the model, and other files (PDFs, videos, text) are copied into the workspace's `.thinkrail/context/attachments/` folder for the agent to read. On Linux, use the paperclip or paste, since drag and drop of files isn't available there. Settings → Subagents lists built-in, personal, and trusted workspace agents with their model policies. Switch individual agents off globally to block new launches without interrupting ongoing work, and set delegation and concurrency limits there. Keep pasting the same instruction? Turn on **Settings → Chat → Suggest saving repeated prompts**: when you type text you already sent in three other sessions, ThinkRail offers to save it once as a skill, a prompt template or an `AGENTS.md` rule, shows the file it will write for you to edit, and swaps the long text for the one-line command. It never delays a send, ignores links, paths and short nudges like "continue", and "Don't suggest for this text" is remembered.

  - Long image histories stay within the model's declared image count: the oldest images become notes in the outgoing context, while the saved conversation keeps every original. Claude-family models without a declared count send at most the newest 100. A custom gateway can declare its actual limit per model with `inputLimits.images.maxPerRequest` in `pi`'s `models.json`.

- **Insights.** One *Insights* tab per workspace shows how your past `pi` sessions went. Open it from the chart icon after the tools at the top of the left sidebar (`Ctrl+Alt+I`, `⌃⌥I` on macOS, rebindable) or from the palette, or press *Insights* beside a chat's token and cost figures to open that chat's session in it. It hides the side panels to make room; `⇧⌘F12` brings them back. It opens on an overview of the project in cards, each leading to its full view, and once it has read the project the icon and a chat's *Insights* link show how many findings are waiting. Its navigation keeps the project's views, the sessions you opened and your comparisons in one place, so opening a session never adds another tab (*Open in new tab* does, when you want one beside the chat). For the project it lists rule-based findings with their evidence under *What to do*, such as skills that never load or commands that keep failing, charts usage and cost, ranks file hotspots, shows patterns in what the agent does and compares slices (A/B), and you can search every prompt, call and result. Per session you get an overview, a trace of every turn, model call and tool call on a timeline, its subagents, how it recovered from errors, what filled its context and why it was expensive, with a jump to any call in the chat. Tick two sessions, or use *Compare with…*, to compare them step by step. Costs are what `pi` recorded, with subagent spend it missed on its own line. Every number says where it comes from, nothing is applied for you, and it all runs on your machine from your local session files; nothing leaves it. The same analysis is an `/insights` command for plain `pi` ([`@thinkrail/pi-session-insights`](pi-extensions/session-insights/README.md), not on npm yet).

- **Find anything from one box.** `⌘K` (or a double tap of Shift) opens a palette that finds chats and the messages inside them, workspaces and projects, files in the current workspace, specs, and plans, with a preview pane. It also runs the app's commands, including the active tab's layout commands (split, move to another group or pane, new or remove group, close), and opens Settings sections or an individual setting, and with nothing typed it lists the chats waiting for you and where you've been recently. In the desktop app, `⌃Tab` jumps back to your previous workspace; hold `⌃` and keep pressing `Tab` to pick from your recent workspaces. Type a task and press `⌘↵` to open Create workspace with it as the prompt. Press `⌘⇧F` to find text inside the workspace's files as you type: matches are grouped by file, with match-case and whole-word toggles and a code preview, and `↵` opens the file at that line.

- **Chats without a project.** Ask, plan, or draft without a repository. Each chat gets its own scratch folder under **Chats** for its files, terminal, and plan, with no branch, review, or pull request. Start one from the Welcome screen, the Create dialog, the palette, or the Chats section; deleting a chat moves its whole folder to the Trash. When a chat turns into work, **Continue in workspace** has the agent write a handoff summary and starts a new workspace chat with it.

- **Artifacts that stay.** By default, everything the agent makes for you, such as design notes, mockups, diagrams, screenshots, and reports, lands in the workspace's git-ignored `.thinkrail/context/` folder. If you explicitly choose another persistent directory, including one outside the workspace, the agent saves there and links the actual file; files outside the artifacts folder are not published to Outputs. The Artifacts tool opens on **Outputs**: just the finished files the agent published for you — the mockup, not its drafts and assets — the same files it hands you as clickable cards in the chat. Its Smart view groups everything it showed, linked or published, and the one you picked, with the scripts and scratch renders behind each folded away; List and Tree show every file, newest first or by folder. Each round in the chat lists the artifacts it made. It also names the chat that wrote each file and the ignored files its runs left behind. A dot on its rail icon tells you something new arrived. Nothing there disappears on its own: if the agent deletes a file, it stays listed, and opening it brings it back. The agent is steered away from leaving new files in `/tmp`. Mention an artifact in the chat, reveal it in Files or in Finder / Explorer / your file manager, rename it, or cut and paste it into your project.

- **Always up-to-date specifications.** A connected graph of `SPEC.md` files lives beside the code; the agent reads, searches, and maintains it through dedicated `spec_*` tools, so project intent persists across sessions. The read-only Specs tool renders the graph as a tree in its own view. Type `#` and a question in the palette to find the spec sections that answer it, in any word order and word form, ranked the way the agent's own `spec_search` ranks them. Press `↵` to open the spec at that heading, or `⌥↵` to ask the agent in a new chat when the specs phrase it differently.

- **Skills.** ThinkRail loads your `pi` skills and any already in your project, and ships built-in workflow and guide skills — including `/skill:about-thinkrail` (structured answers on ThinkRail's concepts, UI, shortcuts, settings, and troubleshooting) and `/skill:configuring-thinkrail` (an interactive post-wizard health check and tune-up), both also reachable from the Welcome screen and `⌘K`. It can also import skills from Claude, Codex, and other coding agents: switch them on in Settings → Extensions & skills, or per project in the Skills dialog, which also shows the size of your skill catalog. A large library is listed within a small prompt budget, and the agent finds the rest with a skill search.

Workspaces use Git worktrees; managed checkout creation runs in the background with progress so large
repositories do not freeze the host. The shared IDE includes editor tabs, terminals, GitHub PR controls,
provider configuration, extension settings, and host-backed search across files, specs, plans and chats.
Local voice dictation can fill text fields without submitting them; recognition runs on the host with
an on-demand NVIDIA speech runtime and model download. Audio and transcripts are not sent to a cloud
speech service. Structured agent questions support rich previews,
per-option notes, and a Discuss action. These upstream capabilities remain separate from this fork's
Issue association and Tomato sessions.

- **Agent tools beyond the shell.** Thanks to the ThinkRail GUI, your AI agent can ask you structured multiple-choice questions in the chat instead of guessing, draw Mermaid diagrams in a bounded viewport you can zoom and pan, and show comparisons and file previews. When the agent proposes a UI change, it shows a before/after mockup you can comment on like a diff; in a browser, the agent's mockups are clickable prototypes whose scripts run in a sandbox with no network access. Any HTML file, from a mockup to a generated report, opens in your browser from its tab, its preview or the Files menu. When a question's options come with mockups, open them full screen to flip through them, put two side by side (two HTML mockups scroll together and also compare with a swipe or an overlay), or see them all at once, and pick one right there. When it is done and waiting for you, it can suggest what you might send next as numbered one-click chips above the composer: `⌥1`–`⌥9` sends one from anywhere but the terminal, the code editor and dialogs, and Shift+click or `⇧⌥1`–`⇧⌥9` puts it in the input to edit first (both rebindable in Settings → Keyboard).

  - Settings → Extensions & skills lists the ThinkRail extensions the agent may use. Under Web access, add trusted IPv4 or IPv6 CIDR ranges to let `fetch_content` reach private or reserved addresses in those networks; the list starts empty and rejects `/0`. Save the ranges to apply them; an active chat adopts changes after its current turn settles, and newly created subagents inherit the saved ranges. This setting does not sign into private websites or change other tools' network policies. It can also install any `pi` package by source (npm, git or a local folder), for you or for a repository, showing what each one adds and letting you switch individual packages, their extensions and skills, and `pi`'s built-ins on or off.
  - The tools behind the questions, diagrams, previews, and next-message suggestions are also published as plain `pi` packages: `pi install npm:@thinkrail/pi-ask-user-question` for the questions ([`@thinkrail/pi-ask-user-question`](https://www.npmjs.com/package/@thinkrail/pi-ask-user-question)), `pi install npm:@thinkrail/pi-visualize` for the diagrams and previews ([`@thinkrail/pi-visualize`](https://www.npmjs.com/package/@thinkrail/pi-visualize)), and `pi install npm:@thinkrail/pi-next-steps` for the next-message suggestions ([`@thinkrail/pi-next-steps`](https://www.npmjs.com/package/@thinkrail/pi-next-steps), sent with Alt+1…9 in the terminal), so a vanilla `pi` in the terminal gets the same tools.

- **MCP servers.** Connect the MCP servers in your `pi` `mcp.json`, or configure them in Settings → MCP servers. Your own servers, which apply to every project, can be added, switched on or off and removed there even with no project open. ThinkRail asks in the chat before calls that the server does not mark read-only, or always allows the tools you trust in a project. Servers a repository defines stay off until you approve them. ThinkRail signs you in to OAuth servers from Settings and shows each chat's servers next to its background commands and subagents, with each server's state and the chat's calls to it.

- **Your providers, your credentials.** Sign in with [JetBrains AI](https://www.jetbrains.com/ai/) or connect any provider through `pi`'s own auth. ThinkRail has no accounts of its own.

- **Your `pi` setup.** ThinkRail reads your existing `pi` configuration (`~/.pi/agent`). To use another one (for example, a personal `~/.pi/agent-personal`), or to pass extra environment variables to the agent, terminals and MCP servers, set them in Settings → Environment. The configuration becomes active on the next start. Settings → Models also holds `pi`'s prompt-cache warming (off, only while a run is active, or also between runs); ThinkRail keeps it to active runs unless you choose otherwise, so idle chats don't spend in the background.

- **Your language.** ThinkRail uses your system language or a language you pick in Settings → Language: English, Japanese, Korean, Polish, Russian, Simplified Chinese, Spanish, or Traditional Chinese (Taiwan). You can add a language ThinkRail doesn't ship yet by putting a translated locale file, for example `de.json`, in `~/.oh-my-thinkrail/locales`. (Tell your AI agent to do it for you!)

- **Your fonts.** In Settings → Text & fonts, you can pick the interface and code fonts and set separate line widths for chat and for code. You can choose from the bundled Geist and JetBrains Mono, any font installed on your computer, and font files kept in `~/.oh-my-thinkrail/fonts`, with fallback fonts for icon glyphs, a code size, a separate terminal size if you want one, ligatures, and a text-weight slider.
- Custom model servers can use **Chat Completions** or **Responses**. **Find models** lists the server's available models and capabilities; saved models appear in ThinkRail and the `pi` CLI.

## Releases

Run **Actions → Release (Windows desktop + Linux CLI) → Run workflow** and select the branch to build
(the workflow must first be merged into the default branch to appear there). It builds Windows x64
Desktop and the Linux CLI for x64 and arm64 from the same commit, then publishes one **Latest**
Release to this repository's [Releases](https://github.com/caozisheng/oh-my-thinkrail/releases)
after desktop and CLI smoke checks pass. If either side fails, nothing is published.

Versions use the latest official `JetBrains/thinkrail` Release plus the first eight characters of
this fork's build commit, for example `0.3.2.abcdef01`. The Release title is
`oh-my-thinkrail <version> (Windows x64 + Linux x64/arm64)`. Assets are
`oh-my-thinkrail-<version>-windows-x64.zip`, a native Windows update manifest and full archive,
`thinkrail-linux-x64`, `thinkrail-linux-arm64`, plus a
combined `SHA256SUMS` and `build-info.json` that record checksums, the full fork commit and upstream
version provenance. The upstream version is a label, not a guarantee that this fork contains every
change in that upstream release. Existing tags/releases are never overwritten.


These are **unsigned, independent fork builds**, not JetBrains-signed distributions. Windows
SmartScreen may warn. Extract the complete ZIP and keep the setup EXE beside its payload when running
setup. Automatic desktop updates stay disabled; instead the packaged app checks this repository's
latest Release at launch, notifies you once per new version, and Settings → Software updates links to
the release page so you install subsequent releases manually. The desktop check only reads the release
tag, so the added Linux CLI assets do not affect it. The native self-update implementation is gated
until real Windows upgrade qualification passes. Qualified builds automatically download and prepare;
you choose when to install and restart, with a warning before ending agents or terminals. Older builds
need one manual installation over the existing app, without uninstalling first. Release builds
carry no upstream PostHog project key. Source-run privacy behavior is unchanged below.



## Linux CLI-only releases

The standalone **Actions → Release Linux CLI → Run workflow** path (merged into the default branch
first) still builds the single-file `thinkrail` CLI for Linux x64 and arm64 on native runners,
smoke-boots each binary, and publishes `thinkrail-linux-x64`, `thinkrail-linux-arm64`, `SHA256SUMS`
and `build-info.json` under a `cli-v<version>` tag, using the same version scheme as the combined
releases. Choose one `arch`, or `dry_run` to build and smoke without publishing. These CLI-only
releases are never marked **Latest**, so they do not displace the combined Windows+Linux Release.

**Auto-release switch (off by default).** The workflow also listens to pushes to `main` (docs-only
pushes such as `*.md` changes are ignored), but a push only releases when the repository variable
`LINUX_CLI_AUTO_RELEASE` is `true`; unset or anything else skips the run. Manual runs always work.
Enable it under **Settings → Secrets and variables → Actions → Variables**, or:

```bash
gh variable set LINUX_CLI_AUTO_RELEASE --body true -R caozisheng/oh-my-thinkrail
```

Set it to `false` (or delete it) to turn auto-release off again. An automatic run whose `cli-v<version>`
tag already exists is skipped instead of failing; runs are serialized and never overwrite a release.

The upstream `install.sh` and `thinkrail update` only know `JetBrains/thinkrail` releases, so install the
fork CLI by hand and do not run `thinkrail update` on it (that would install upstream ThinkRail):

```bash
tag=v0.3.2.abcdef01       # Latest combined release, or cli-v0.3.2.abcdef01
arch=x64                  # or arm64
base=https://github.com/caozisheng/oh-my-thinkrail/releases/download/$tag
curl -fL -O "$base/thinkrail-linux-$arch" -O "$base/SHA256SUMS"
sha256sum --check --ignore-missing SHA256SUMS
install -Dm755 "thinkrail-linux-$arch" ~/.local/bin/thinkrail
thinkrail --no-open
```

* `thinkrail` needs `git` on your PATH and a model provider. You can sign in with JetBrains AI from the app or use your own provider credentials. The first launch walks you through connecting a provider and picking a project; **Start a new project** creates an empty git repository in your projects folder (`~/thinkrail` by default; change it in **Settings → Workspaces**).
* **Add project → Clone repository…** clones a Git URL into a new folder on the computer running ThinkRail and opens it as a project. It starts in your projects folder; choose another parent folder or folder name, optionally limit the history depth, or cancel an in-progress clone.
* GitHub and other Git hosts work with the Git credentials and SSH keys already on your machine.
* `thinkrail --help` lists the flags, and `thinkrail --version` prints the build.

On a remote Linux machine keep the default `localhost` bind and connect through an SSH tunnel:
`ssh -L 24242:127.0.0.1:24242 user@host`, then open `http://127.0.0.1:24242` locally.

## Development

Use the Bun version pinned in `package.json`, Node.js **22.23.4+**, and Git. The website build and
typecheck require Node.js 22.23.4+ for Astro 7.4; the in-process `pi` engine itself needs 22.19+.
Agent sessions also need a configured model provider.

```bash
git clone https://github.com/caozisheng/oh-my-thinkrail.git
cd oh-my-thinkrail
bun install
bun run dev
```

Fork application state defaults to **`~/.oh-my-thinkrail`**, separate from upstream's `~/.thinkrail`.
Existing upstream state is not automatically migrated. `THINKRAIL_DATA_DIR` overrides this location.
Pi configuration still defaults to `~/.pi/agent`; use `PI_CODING_AGENT_DIR` to isolate it as well.

Unsigned Windows preview builds are available from successful
[Preview artifacts workflow runs](https://github.com/caozisheng/oh-my-thinkrail/actions/workflows/build-preview.yml).
These are CI artifacts, not signed releases.

See [CONTRIBUTING.md](CONTRIBUTING.md) for development details and
[architecture.md](architecture.md) for module boundaries and design decisions.

## Privacy

Issues are intended for deliberate summaries and handoffs, never credentials or full conversation
exports. Upstream telemetry behavior has not been removed: basic usage analytics and classifier-only
error reporting remain enabled; additional sharing is controlled in **Settings → Privacy**.

Fatal crashes also leave a local report in `~/.oh-my-thinkrail/logs/crash.log`. Each record keeps error text and stack frames, masks common credential fields and formats, and is limited to 64 KiB. The directory and file use owner-only permissions on POSIX systems. These local records are not sent as analytics; they can still contain project text that automatic credential redaction cannot recognize.

## Acknowledgments and license

Built on [ThinkRail](https://github.com/JetBrains/thinkrail) and the pi coding agent. This fork is an
independent project, not an official JetBrains distribution.

Licensed under the [Apache License 2.0](LICENSE).
