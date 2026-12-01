---
title: "ThinkRail 0.5.0: unplug the mouse, then build us an extension"
slug: thinkrail-0-5-0-release
date: 2026-11-27
author: rinat-s
excerpt: "Everything the agent makes now lands in one Artifacts tool, and Outputs shows only the files it made for you. The whole app runs from the keyboard. Anyone can build and install a ThinkRail extension. Mockups you can click, local session insights, and Polish and Korean."
draft: false
tags:
  - release
  - keyboard
  - extensions
  - artifacts
---

[ThinkRail](https://thinkrail.ai/?utm_source=blog&utm_medium=organic-social&utm_campaign=release-0-5-0) 0.5.0 is out. The new release of ThinkRail introduces a few new features that we've been working on for some time, as well as a number of fixes and other changes. Here's what I find the most important among them.

## Everything the agent made, in one place

The main thing I wanted fixed was losing what the agent made. Not the code: the other stuff. The design notes, HTML mockups, reports and screenshots. They ended up as greyed-out ignored files somewhere in the Files tree, or in `/tmp`, or they were just gone because the agent cleaned up after itself.

Now there's an **Artifacts** tool on the right rail. It lists everything in the workspace's `.thinkrail/context/` folder, which chat made each file, and whether it still exists.

<iframe src="https://www.youtube-nocookie.com/embed/lylnVLaP-OU" width="640" height="360" allowfullscreen></iframe>

It opens on **Outputs**: only the files the agent explicitly handed to you. One mockup run leaves a pile of drafts, variants and helper scripts. Outputs shows the one page you should open. **Smart**, **List** and **Tree** show the rest when you want it.

![Outputs next to the chat: the design note and the mockup the agent published](./images/02-outputs.png)

Each chat round now ends with an **"N artifacts"** chip next to "N files changed", so you see what a turn produced even though the folder is git-ignored.

And if the agent deletes something, the file doesn't vanish. The row turns into **"Deleted, not by you"**, and opening it restores the file. In the video I told the agent to delete the two mockups I didn't pick. Both were still one click away.

![The List view: a deleted mockup with Restore](./images/03-artifacts-deleted.png)

The row menu of any artifact, file or spec now has **Reveal in Finder** (Show in Explorer on Windows, Reveal in file manager on Linux).

Limits: Outputs only works if the agent actually calls the publishing tool. ThinkRail tells it to, but a model can still forget, which is why the other views exist. Kept copies of deleted files are capped at 100 MB per file and 1 GB per workspace.

## Put the mouse down

Every pane, tree, dialog and question card in ThinkRail now works from the keyboard.

<iframe src="https://www.youtube-nocookie.com/embed/Gn2eGVXW1lE" width="640" height="360" allowfullscreen></iframe>

- **F** (or `⌘;` / `Ctrl+;` inside a text field) is **hint mode**: every clickable thing gets a one- or two-letter label. Type it and you've clicked it. It's a built-in extension, so if you hate it, switch it off in Settings → Extensions & skills.
- **F6** / **Shift+F6** walk between panes. `⌘L` jumps to the chat input, `⌘0` to Projects, `⌘1`…`⌘9` to the editor groups, ``Ctrl+` `` to the terminal. On Windows and Linux it's Ctrl instead of ⌘, as always.
- `⌘↑` goes from the composer into the transcript. **j**/**k** (or the arrows) read it message by message, and long messages scroll instead of being skipped.
- Review from the keyboard too. Move along the diff lines with j/k and press Enter to comment. **J** jumps to the next unreviewed change and **V** marks a file viewed.
- When the agent asks a question, **F6** lands on the card, **C** opens the options full screen, and `⌘↵` submits.
- **Ctrl+Tab** switches between your recent workspaces. It's on by default only in the desktop app, because browsers keep Ctrl+Tab for themselves.

You don't have to memorise any of it. `⌘?` opens a cheatsheet with every shortcut. In a browser on macOS, `⌘⇧/` belongs to the browser, so use the keyboard icon at the bottom of the left rail or the search palette.

![The keyboard shortcuts cheatsheet](./images/04-shortcuts-cheatsheet.png)

Don't like a key? **Settings → Keyboard** lists all 227 shortcuts, including those added by extensions. Click one and press the new chord. Export the whole setup as JSON and import it on the next machine.

![Settings → Keyboard: click a shortcut to change it](./images/05-settings-keyboard.png)

## Build us an extension

Until now, ThinkRail extensions could only live in our repository. Now anyone can build one with [`@thinkrail/extension-sdk`](https://www.npmjs.com/package/@thinkrail/extension-sdk) 1.0 and install it from **Settings → Extensions & skills**. **Browse** lists what's on npm with the `thinkrail-extension` keyword, and **Install package…** takes an npm name, a git repo or a local folder.

![Settings → Extensions & skills: Browse and Install package](./images/06-extensions-browse.png)

An extension can give the agent tools and skills, add settings, ask you things through interactive tools, and draw its own cards in the chat. It can't add panels, shortcuts or overlays yet, and it can't ship its own UI translations yet ([#1423](https://github.com/JetBrains/thinkrail/issues/1423)).

Read this before you install anything: the listings are automatic and nobody reviews them, and an extension runs code on your machine and in the app. Same deal as any npm package.

As I write this, the catalog has exactly one entry: our own sample, Palette. That's embarrassing, so fix it. The guide is at [thinkrail.ai/docs/build-an-extension](https://thinkrail.ai/docs/build-an-extension/) and the showcase at [thinkrail.ai/extensions](https://thinkrail.ai/extensions/).

## Mockups you can actually click

Agents draw HTML mockups to show you options instead of describing them. Until now, every preview stripped the scripts out, so a mockup of a toggle couldn't be toggled. Now the agent's mockups run, in a sandbox with no network access.

<iframe src="https://www.youtube-nocookie.com/embed/vpmNMbHusLE" width="640" height="360" allowfullscreen></iframe>

When a question comes with mockups, press **C** (or click Compare) to see them full screen: one at a time, side by side, or all at once. You can click through each one, then choose right there.

![Three live mockups side by side; the middle one is switched to miles](./images/01-compare-mockups.png)

**Open in browser** puts any HTML file in a real browser tab, at its real size, with devtools.

Limit: scripts run in the browser version only. Inside the desktop window, mockups stay static for now.

## Where did the time and money go?

**Session insights** analyses your own agent sessions: where the time and money went, what failed and how it recovered, what filled the context, which skills loaded. It runs on your machine, with no LLM and no network.

Open it from the chart icon on the left rail (`⌃⌥I` / `Ctrl+Alt+I`), or click **Session analysis** in a chat's header to see the analysis next to the chat it's about.

![The Overview of one session: what happened, why it cost $0.44, findings and errors](./images/08-session-insights.png)

There's a list of sessions, a calendar of days and an Insights tab, and you can pick two sessions and compare them. The cost tab shows the most expensive moments of a session.

![Cost & context: spend per call and the costliest moments](./images/09-session-insights-cost.png)

## Smaller things that save clicks

**Next-step suggestions.** When a turn ends, the agent can offer a few likely next messages as chips above the composer. `⌥1`…`⌥9` (`Alt+1`…`Alt+9`) sends one, and Shift puts it in the input to edit first. You can see them at the end of the Artifacts video. They're on by default; switch them off in Settings → Extensions & skills.

**Review someone else's pull request.** Type `/skill:reviewing-a-pr ` and the rest of the line becomes a PR search with filters: Waiting for me, Mine, All open, Drafts, Author. The review runs as a fixed sequence of stages and ends with a short brief, and it never posts anything to GitHub without asking you first.

![The pull request picker after /skill:reviewing-a-pr](./images/10-review-pr-picker.png)

**Attach any file.** There's now a paperclip. Images go to the model as before. Any other file (a PDF, a log, a video) gets copied into `.thinkrail/context/attachments/` so the agent can read it, up to 100 MB per file. On Linux, paste works now; drag and drop still doesn't.

![An image, a PDF and a text file attached to one message](./images/11-attach-files.png)

**Decide which subagents exist.** Settings → Subagents lists every role the main agent can launch. Switch a role off and it stops being launched in any chat. Work already running finishes.

![Settings → Subagents: the available roles](./images/12-subagents.png)

## Polski and 한국어

ThinkRail now speaks Polish and Korean, both from first-time contributors. About half the strings are translated so far; the rest falls back to English. Russian got its terminology reworked too.

|  |  |
|---|---|
| [![Settings in Polish](./images/13-polish.png)](./images/13-polish.png) | [![Settings in Korean](./images/14-korean.png)](./images/14-korean.png) |

Missing your language? Settings → Language → Add a language, then send it to us.

## Smaller improvements

- New installs show chat at 80 columns, which is easier to read. Code, tables and diagrams can still grow wider. If you already use ThinkRail, you keep your 120.
- The dictation mic is always visible on the chat composer, not only after you click into it.
- If a proxy rejects Anthropic's server-side fallback, the error card offers **Turn off fallback and retry**. You no longer have to edit `models.json` by hand.
- `THINKRAIL_DATA_DIR` is now a documented way to keep app state somewhere other than `~/.thinkrail`.
- Every chat tab shows its own attention dot.

Thanks to everyone who sent PRs, and welcome to first-time contributors [@mayuriphad](https://github.com/mayuriphad), [@cpruijsen](https://github.com/cpruijsen), [@hilander](https://github.com/hilander) (Polish), [@LiangNiang](https://github.com/LiangNiang), [@Arav-Arun](https://github.com/Arav-Arun), [@aenerv7](https://github.com/aenerv7), [@orshih6](https://github.com/orshih6), [@wonjangcloud9](https://github.com/wonjangcloud9) (Korean), [@yuancjun](https://github.com/yuancjun) and [@lprsrts](https://github.com/lprsrts).

## Try it

Grab the desktop app below, or see the rest of what ThinkRail does on [**our main webpage**](https://thinkrail.ai/?utm_source=blog&utm_medium=organic-social&utm_campaign=release-0-5-0). The full list of changes is in the [**v0.5.0 release notes**](https://github.com/JetBrains/thinkrail/releases/tag/v0.5.0).

Find us on social media platforms: [**X/Twitter**](https://x.com/ThinkRailAI), [**YouTube**](https://www.youtube.com/@ThinkRailAI), and [**TikTok**](https://www.tiktok.com/@thinkrail). You can also browse [**our GitHub repository**](https://github.com/JetBrains/thinkrail), take [**our survey**](https://forms.gle/es1ksqAax6hnDWCP8), and join [**our Discord server**](https://thinkrail.ai/discord) to say “hi!” and let us know what you think. Your feedback is greatly appreciated.

Happy developing!
------



*ThinkRail is backed by JetBrains, leveraging their expertise in building developer tools that are both powerful and intuitive.*
