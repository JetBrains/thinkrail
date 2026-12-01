---
id: submodule-web-issues
type: submodule-design
status: active
title: issues — project issue summaries and connection
parent: module-web
depends-on: [module-contracts, module-locales, module-ui]
---

## Responsibility

Arrangement-agnostic repository connection form and compact kanban summary tool for the right workbench
rail, covering GitLab and GitHub repositories with identical issue and label presentation. `index.ts` is the public surface, and exports exactly: `IssuesTool`; `IssuesPanel` and `IssuesPanelProps`; `supportsIssues`; `supportsIssueAuth`; the skippable `IssueAssociationDialog` and `IssueAssociationDialogProps` used after a project opens; `ProjectOpenGesture`; the dual-entry rule `shouldPromptAssociation`; and the `notifyIssueAssociation` signal a successful post-open connect raises. `IssueAssociationForm.tsx` is internal: the one address/instance/consent/token form both the panel and the dialog render, so a second token path cannot drift into existence.

## Boundary

Depends on contracts (credential-free summary/connection DTOs, the `IssueSessionLaunch` DTO with
`isIssueSessionLaunch`, the read, auth, action, approval, design-approval, implementation and localized-startup protocol
floors, `canonicalIssueInstanceUrl`, `requiresIssueHttpConsent`, `isIssueConnectionInput`), locales, UI
controls
(including the shared dialog primitive), React, the transport barrel, store selectors for connection
capability/lifetime only, and QuietScrollArea. It dispatches host-side actions but creates no session and
no workspace: navigation is the shell's job through the one launch callback.
Never imports server code or the layout engine. Shell injects project identity; no provider credentials
enter the app store or browser persistence. Token state is component-local to the form, cleared
synchronously before
submitting even on rejection, and the panel remounts with project/connection identity. The host owns the
credential: where `supportsIssueAuth` holds it writes the token to the operating system credential vault
and restores it after a restart, so the form says exactly that and never calls the token session-only. A
missing or locked vault shows a reconnect step instead of pretending the association is live. A v103/v104
host cannot write that vault, so it gets no vault-persistence hint and no reconnect invitation.

## Inline body preview

At v113 a title-row eye button precedes the stage action and lazily reads `issues.content`.
At v114 the same eye, title link, card and bounded preview layout remain unchanged; opening reads
`issues.detail` and appends all ordinary comments after the description, oldest first, with author
and time. Body and comments share the same Markdown/attachment renderer. Empty descriptions do not
hide comments. No separate detail navigation or Back control exists. A failed complete read offers
Retry, never partial comments. Earlier v113 hosts retain description-only previews.
Folded uses the open eye; expanded uses the closed eye and soft-primary styling. Closed issues may
also be previewed. Older hosts keep a disabled eye with an upgrade tooltip. `IssuesTool` owns one
expanded item and its request, without global state, persistence or cross-item caching. Collapse,
switch, refresh, disconnect and project/connection changes invalidate pending replies. Loading may
be collapsed; failures offer local manual retry and empty bodies show localized copy.

The internal props-driven body renderer uses react-markdown and remark-gfm without chat rendering
dependencies, raw HTML execution, Mermaid or syntax highlighting. GitHub-generated HTML `img`
standalone HTML blocks are parsed inertly with parse5 and projected into ordinary image nodes using
only `src` and `alt`. Inline raw HTML remains skipped; complete Markdown HTML blocks preserve parser
context rather than joining separately tokenized inline fragments. Image event/style/dimension attributes and other HTML elements are discarded. Script/style/template,
iframe and noscript contents never supply images. The same resource URL guard applies to both syntaxes. Its bounded region scrolls internally,
images fit its width, and failed images retain alt text. Links open with noopener/noreferrer. Only
credential-free HTTP(S) resources are accepted; relative paths resolve against the host's validated
provider issue URL. Browser image requests carry no PAT and use no proxy; private attachments may fail.

## Behavior

A group's authenticated Issue reads do not execute local folder resources and require no repository
trust grant. Group conversation resource trust remains independent. Repository Issue reads retain
their existing trust requirement; closed group owners cannot read their saved remote association.

At v148 the group workbench association form accepts GitLab `groups/<namespace>/-/issues` and group-home URLs,
including nested groups and an explicitly confirmed instance installation prefix. Group scope is derived
from the address, never from a fixed host/group name. Earlier hosts cannot receive group submissions. Repository entry points reject group addresses; the group
workbench requires them. Group lists share the repository controls from v149; v148 group hosts retain reads only.
The existing form, HTTP consent and token clearing rules apply unchanged. Group cards show the owning
project namespace alongside the per-project Issue number; previews and actions use the full reference.
Connection/disclosure identity includes scope, so equal group and project ids cannot reuse panel state.

At v148 the group workbench connected, trusted list has separate assignee and author text filters. Matching is
case-insensitive substring matching against display name or username, accepting an optional leading
`@`; multiple assignees match by any member, and the two filters combine with AND. Filtering precedes
stage grouping/counts, preserves complete loaded data and preview/action identities, and sends no RPC.
The panel shows visible/total counts, an explicit no-match state and a clear action. Filters survive
refresh but reset when project/instance/association scope or target changes; earlier hosts omit them.

Host protocol v103 gates the read/connection RPCs (`issues.connection`, `issues.list`,
`issues.disconnect`); connection and credential configuration remain available while the local project is untrusted, but `issues.list`, preview, stage actions and repository-selection reads/writes remain gated until the shell reports a successful trust grant. Trust revocation hides loaded issue content and invalidates in-flight replies. `issues.connect` — the only token-bearing call — is gated at the v105 Issues auth
protocol and `supportsIssueAuth` is that floor. On a v103/v104 host the panel still reads and displays
existing connection metadata, but the connect/reconnect form is disabled and labelled as needing a newer
host, so no submission is dispatched from a form that cannot create a durable association and none is
reported as successful. That metadata-only view also omits the credential-vault guarantee and the
reconnect invitation; `issues.authUnsupported` is the only copy it adds. Offline/unsupported hosts render explanatory copy without requesting. Read
connection, then list only when connected and trusted; connect refreshes the list only when trusted. Refresh is explicit; no polling or
stage mutations.

**Associated repositories (v115).** Candidates are open, explicitly trusted repository projects other than the Issue's own project; a browser filter is only convenience because the host revalidates trust/open state under its lock. A server-classified active/unverifiable lock is shown as a lock glyph immediately after the Issue title, with an accessible keyed explanation and no unlock action; a normal read/network/trust error never implies a lock, and a successful read clears the marker. Each issue row carries an icon-only trigger on the title row,
right after the body-preview eye toggle: `RiLinkUnlink` with no repository linked and `RiLink`
(soft-primary) once one is, opening a popover multi-select listbox of the open
repository projects beside the issue's own project (`selectIssueRepositoryProjects`, never the synthetic Chats container). That project always participates and is never listed as a
candidate — exclusion compares **local** project ids, since `reference.projectId` is the remote provider
id and never matches a project id. Saved selections are read automatically after initial list loading
and every refresh (`issues.repositories`), and re-read on popover open for retry and fresh lock state.
Reads preserve the last confirmed indicator while pending or failed, but the popover blocks edits
until a fresh read succeeds; failed reads show an error rather than a confirmed empty selection. Superseded refreshes and earlier per-issue reads cannot overwrite newer
results, and displayed selections are scoped to the project/connection identity.
Selections are written whole per toggle (`issues.setRepositories`); the host owns validation
and locks the set once implementation preparation starts, so a locked list renders read-only with its
reason. `supportsIssueRepositories` is that floor, and an older host simply omits the control. A failed
list read shows one localized failure instead of rendering an empty selection as if it were saved, and a
rejected write leaves the last confirmed selection in place. Selection grants no trust, push or delivery
right.

**On-demand joins (v126).** With `supportsIssueRepositoryJoin`, a locked list stays interactive: joined
repositories render selected and disabled (`data-joined`), every other candidate joins on click through
`issues.addRepository` (which creates its Issue worktree, so the request allows 120 s), and a "remove
unchanged repositories" button calls `issues.cleanupRepositories` once something is joined. The
popover body is `IssueRepositoriesPanel`; it owns the in-flight and result notice, shows the host's
reason beside the localized failure only for `ISSUE_REPOSITORY_REFUSED`, and reports the removed count.
Joining is add-only; nothing in the UI removes a changed repository.

**Dual entry.** A project can be associated from the Issues tool (the panel form) or from the prompt the
A project holds at most one Issue association. `shouldOfferAssociation(gesture, associated)` gates the
post-open prompt: a create gesture never prompts, and an already-associated project never prompts again,
so switching between GitHub and GitLab goes through Disconnect in the Issues tool instead of a silent
second association. The connected state names the tracker (`issues.connectedTo` with a provider label)
next to the instance and remote project it is bound to.

The provider is derived, never chosen in the UI: `resolveIssueRepositoryAddress` keeps requiring an
explicit instance for every host except `github.com` and `gitlab.com`, and `associationFormState`
marks a GitHub target with `issues.githubUnsupported` — clearing `input` and blocking submit — when the
host protocol is below 110. Issue rows, labels and stage grouping do not branch on provider.

panels module opens right after a project is adopted. Both render `IssueAssociationForm.tsx`, so address,
instance/consent, prefill, token clearing and submit behavior exist once. `IssueAssociationDialog` is
that prompt: `{ projectId, initialRepositoryUrl?, onClose, onAssociated? }`. Its only dismissal is
Cancel/close (`issues.associateSkip`), which associates nothing, retries nothing, and changes no project
state; a successful connect calls `onAssociated(connection)` and then `onClose()`, and the panels caller
raises `notifyIssueAssociation(projectId)` from it so an already-mounted tool replaces the snapshot it
read before the association instead of keeping a stale one — no credential or connection state is
mirrored into the app store to achieve that. While a connect is pending the prompt is not dismissable at
all: the close control is hidden and `associationDismissal` answers `onOpenChange(false)`,
`onEscapeKeyDown` and `onInteractOutside` by ignoring or preventing them, while Skip stays present and
disabled. The dialog reads no
connection and fetches no hint of its own: the shell (panels) asks the host through
`issues.repositoryAddress` and passes the answer as `initialRepositoryUrl`, which only seeds the address
field. An unusable or absent hint (`null`) simply starts the form empty — the resolver still owns every
instance/project decision. The prompt only opens where `supportsIssueAuth` holds, and the form reports
its single connect error through `onError` as the `ISSUE_ERROR_KEY.connect` key. `shouldPromptAssociation`
encodes the trigger: opening, initializing or cloning an existing repository prompts; a project created
in this app does not, because it has no remote to associate yet.

The form takes one HTTP/HTTPS repository or GitLab group address and derives the association from it with
`resolveIssueConnectionAddress` (`repositoryAddress.ts`). The address may arrive prefilled from the
host-read `origin` hint (`issues.repositoryAddress`, v105); a prefill is never an association, never
grants HTTP consent, and never skips the confirmation described below. The standard gitlab.com root
selects its
instance without further input. A custom origin, or a path whose installation prefix is ambiguous,
returns `needs-instance`: the advanced disclosure opens prefilled with the address's own origin and the
project path derived from it, and the user confirms or corrects the instance so the split is explicit.
That forced opening hides the disclosure's own toggle (`associationFormState.advancedToggle`): a control
that cannot change the state it names is dead, so the toggle renders only where `advancedOpen` is the
only thing deciding the disclosure. The project path beside it is derived and read-only, because typing
a path the pasted address does not
describe would send coordinates nothing can corroborate; a wrong confirmation therefore fails at connect
and is reported as a connect failure, never as success. SSH/SCP addresses are classified before any
resolution and answered with HTTPS guidance; file and other schemes are refused as unsupported. Nothing
is probed, discovered, guessed or persisted while the form is being edited, and the Git remote is never
modified.

Non-local HTTP needs an explicit acknowledgment of the clear-text risk before a token is sent.
`requiresIssueHttpConsent` decides (HTTPS and literal loopback HTTP are exempt); the acknowledgment is
remembered as the canonical instance it was made for, so editing the address or the instance drops it and
the risk text, checkbox, and `httpConsent` field all name that exact canonical destination (scheme, host,
port and base path). `issueConnectionInput` refuses to build an input when consent is required but not
acknowledged, and it omits `httpConsent` entirely on HTTPS targets.

Reconnect reuses an existing connection: instance and remote project id are shown read-only and only a
new token is typed, because a clone URL cannot be derived backwards from a stored association. The token
field is never prefilled and is emptied before the request leaves the panel. A destination that still
requires clear-text acknowledgment asks for it again, since host-owned stored consent is not readable
here. The connect path reports its own success or failure to the panel: a successful reconnect closes the
form and returns to the connected view, while a failed one stays open under the keyed connect error and
the tool keeps the summaries it was reconnecting to, since its identity did not change and a failed
credential refresh cannot retract what a previous read already answered; the
list read that follows a successful connect keeps its separate list error. Cancelling that form abandons
the attempt altogether, so neither the panel's action error nor the snapshot-level connect error outlives
it — a connected view never keeps "could not connect" with no form to retry in. Disconnect is awaited;
failure keeps the metadata as last read, shows the disconnect error key and reports nothing removed.
Connect, disconnect, refresh, and open-issue failures render as i18n keys only (`ISSUE_ERROR_KEY`), never
raw transport text.

Connect and list failures stay distinct: a connect that succeeded and a list that then failed keeps the
live association and reports only the list failure, because a later read cannot deny the association it
follows. Local request sequencing and effect cleanup reject late replies after project, connection or
request changes; `loadIssueSnapshot` also stops between its own awaits once it is stale.

Summaries group all four stages — backlog, in-progress, in-review and closed. Each stage header is an
independent accessible disclosure button; its localized name, count and expanded state remain visible
when folded, including for empty groups. All groups start expanded. Fold state is stored locally by
transport endpoint, provider instance, local project id and remote repository id; it survives refreshes,
remounts and app restarts without including transient connection generation. Unavailable or malformed
storage falls back to expanded state for the current mount. Folding hides rows only and does not cancel
actions or previews.

Cards show labels verbatim (including blocked labels) as wrapping capsules. Optional `labelColors`
metadata is matched by exact label name and never participates in stage decisions. Only normalized RGB
hex colors are applied through the capsule's private CSS custom properties; supplied text colors must
meet 4.5:1 contrast, otherwise the renderer chooses black or white. Missing or malformed colors use
semantic neutral styling. Older hosts that omit metadata remain supported. Cards open http(s)-only
external title links with noopener/noreferrer. The read DTO carries no separate blocked
reason, so none is invented.

An optional generic `onOpenIssue(reference)` callback delegates navigation/session/workspace creation
entirely to the host. Without it, no open control renders.

**Stage actions.** Each open issue offers one Implementation action, computed by
the pure `issueActions(issue, capabilities)`. It prepares the existing multi-repository worktrees and
starts a session that designs first, announces its handoff to implementation and may return to design
as findings require. The panel stores no conversation phase, records no approval and renders no
accept/close control. An issue at any open stage can start implementation; in-review marks the icon
as completed. Closed issues offer none. Implementation needs the v108 start gate
(`supportsIssueImplementation`), and a missing floor leaves the control visible and disabled with
`needs-newer-host` instead of hiding it. MR creation and merge are not implemented in the
product and therefore appear nowhere: no control, menu entry, label or disabled placeholder is invented for
them. For v134 recovery, implementation first performs a read-only diagnosis. An eligible missing checkout opens a localized confirmation showing member checkout evidence and exact commit starts; a missing prior branch requires a second explicit restart confirmation. Cancel performs no mutation. Execution submits the frozen snapshot and locale, then navigates to the newly returned session. A separate read-only history dialog requests the recorded generation list and renders transcript availability by session id; unavailable transcripts are explicit and never represented as an empty conversation.

The Implementation control sits **on the issue title row, right-aligned** in a separate trailing group; the preview,
associated-repository and implementation-history icon buttons sit immediately after the title in its
left-side group. The title group reserves a readable width and stage controls wrap below it when space
is insufficient. History uses an icon-only button with a localized accessible name and tooltip. The lock indicator remains beside the title. The stage control is an icon-only
`IconButton` (`RiAuctionLine` = run implementation) inside its own `TooltipProvider`; it keeps its action name as
`aria-label`, a blocked one names its reason in the same tooltip plus `data-reason`, and a completed one is
rendered with the shared `soft-primary` button variant and `data-done`. A pending action disables every control. Its own card immediately shows a localized, live status with a reduced-motion-aware spinner: starting implementation during the RPC, then opening chat while awaiting shell navigation. No percentage, cancellation or automatic retry is implied. Progress and failures are local to the issue and current project/connection request; refresh, disconnect and identity changes invalidate old continuations, including navigation after workspace loading. Navigation failure is distinct from host launch failure; without a navigation callback, a valid launch simply ends waiting. Dispatch goes through the one
`onRunAction(issue, action)` prop, whose keyed result the tool turns into the `actionPending`/`actionError`
props the panel renders.

Stage actions also need an explicitly trusted project: the host refuses every launch otherwise. A connected untrusted project shows one panel-level "Trust project" entry (`project.setTrust` via the shell, then a store update and refresh), never stale cards or per-card trust controls. The pending grant disables repeated clicks; missing callbacks cannot bypass the gate. The pure action availability rule retains `needs-trust` for callers, yielding to `needs-newer-host` when the host is also too old.

At v109 (`ISSUES_SESSION_STARTUP_PROTOCOL_VERSION`), implementation calls
`issues.beginImplementation` with exactly `{projectId, reference, locale}`. Legacy design RPCs remain
host compatibility surfaces; the panel no longer dispatches them.
The locale is the current `useT()` translator's resolved language, normalized canonically against
available bundled/local locales, never the saved `system` preference or a host locale fallback.
The host owns starting the stage agent; the tool never sends a prompt or configures a provider.
Older hosts receive `issues.startImplementation` (v108), with no locale field and no automatic agent
startup; its tooltip explains that it opens a chat instead of claiming a run. Missing floors still
disable the control. No confirmation, approval read, version minting or label mutation occurs in the
panel. Design and implementation alternate within the current host's implementation conversation.

The host still exposes v106 `issues.approveDesign` / `issues.approveImplementation` and the v107
`issues.designApproval` read; this panel deliberately dispatches none of them. Related host-side actions
this panel does not consume are `issues.launchImplementation`, `issues.publishDesign`,
`issues.publishImplementation`, `issues.validateDesign` and `issues.validateImplementation`. The summary
read carries no approval state — `IssueSummary` has no receipt and no design version — and the panel no
longer reads, mints or forwards a design digest: no click-time `designApproval` call, no
`approvedDesignVersion` field. `IssueActionCall` holds only `startImplementation`, routing to the v109 begin method or legacy start method by host version. A host denial, a transport failure or a malformed `IssueSessionLaunch` becomes the
keyed `issues.error.action`, which acknowledges possible retained chats/files/prompts. Typed launch
contention and lock-release failure have distinct keyed notices; a transport `RequestTimeoutError`
says only that the browser stopped waiting, never that host execution stopped or its lock was released; `issues.error.unsupported` remains the catalog's keyed refusal for a host
below a control's floor, while the control itself stays disabled with `needs-newer-host`. Credentials and
transport text are never echoed in UI errors and the token never leaves the form. A successful launch is forwarded once to the optional
`onLaunchSession({ workspaceId, sessionId }, isCurrent)`; the callback may return a promise and must check request freshness before navigation after an await; the tool creates no session and sends no prompt, and re-reads
the summaries after a start; starting does not move stage labels. Without `onLaunchSession` the launch
still happens and navigates nowhere. The shell answers that callback by refreshing `workspace.list` for the
project, activating the returned workspace and opening its chat tab — again without creating or prompting a
session.

The shell registers the right-rail tool through the issues barrel; Balanced, Focus and Review include it
beside reference tools. The contracts LayoutToolId must include `issues` before these registrations
typecheck; the contracts owner owns host custom-preset validation and version compatibility.

## Repository address resolution

`repositoryAddress.ts` is a pure helper reached through the panel; it is not barrel-exported.
`resolveIssueRepositoryAddress(repositoryUrl, explicitInstanceUrl?)` returns a
`status`-discriminated `valid` result with canonical `instanceUrl` and decoded
namespace/project `projectId`, or `invalid` / `needs-instance` without echoing input.
Only HTTP/HTTPS repository addresses are supported; SSH/SCP and file addresses are rejected.
The shared public `canonicalIssueInstanceUrl` contract owns instance canonicalization.

Only the exact standard `https://gitlab.com` origin is known to be a root installation.
Every custom origin, including HTTP, loopback and nonstandard ports, needs an explicitly
user-confirmed instance URL before it can produce a valid association. This is not a host
allowlist: any valid same-origin instance can be supplied. The helper never guesses whether
leading path segments are an installation prefix or namespace. Advanced instance/project
fields remain the recommended confirmation fallback; a root-origin suggestion is not consent.
An explicit instance must match scheme, host, port and complete case-sensitive path segments;
the remaining path must contain at least namespace and repository. Root confirmation retains
all nested groups; subpath confirmation removes only the confirmed installation prefix.

`suggestIssueRepositoryAddress` returns that same origin and full path as prefill text for the
advanced fields. It is presentation only: it never marks an association confirmed, grants
HTTP consent, or reaches the wire on its own.

The host reads the project's read-only `origin` hint (local config fetch URL only) and answers it only
when there is exactly one remote and that remote is named `origin`. Several remotes, or a sole remote with
another name, are ambiguous and answer `null` rather than guessing which one to associate. The answer is
an already credential-free canonical HTTP(S) address; a `.git`-suffixed URL is parsed like any other
address, and the host's `null` means an empty first field rather than a guess. This module never asks for
a path, never inspects git, and never widens the host's answer.

Terminal slashes on repository and instance URLs are ignored; internal empty segments are
rejected. Only the terminal lowercase `.git` suffix is removed, never namespace suffixes.
Raw and decoded path segments reject dot/traversal, encoded separators, repeated encoding,
whitespace, controls, backslashes, query/fragment delimiters and userinfo. Validation happens
before URL parsing can normalize away traversal. Ordinary percent-encoded segment characters
are decoded once. This helper accepts no PAT and does no network access, discovery, persistence
or remote mutation. HTTP resolution does not grant HTTP consent: contracts/service/UI remain
responsible for credential transport risk and destination-scoped confirmation.

## Verification

`repositoryAddress.test.ts` pins known-root resolution, custom-root confirmation, explicit
subpath boundaries, ports, nested groups, suffix/trailing-slash semantics and unsafe inputs.
`issues.test.ts` also pins the dual-entry rule (`shouldPromptAssociation`), and the
`IssueAssociationBody` markup (rendered outside the client-only portal through the dialog root):
the host hint only prefills the editable address, exactly one shared form/token field/submit exist,
the skip control is present and stays present-but-disabled while a connect is pending, no
unsupported-host copy or fake connect error appears, and an SSH or
empty hint still opens the same skippable form. `associationDismissal` pins that pending dismissal is
refused on every channel, and `associationFormState.advancedToggle` plus the rendered form pin that the
disclosure's toggle exists only where it can change the disclosure.

`issues.test.ts` pins v103/v104 reads against the v105 auth floor (including a v103 panel that keeps
metadata with a disabled form yet shows no vault-persistence copy or reconnect invitation),
repository-address resolution and SSH/SCP guidance, the advanced instance prefill, consent
requirement, acknowledgment and its reset on instance change, the derived form-state gating
(`target`/`consentRequired`/`consentAcknowledged`/`canSubmit`/`authSupported`), input construction
refusing a missing token, token clearing before a failed submit, await-then-report disconnect
failure, the connect/list failure split, the reconnect state machine (success closes, failure keeps
the keyed error, a later list failure is not a connect failure, cancelling clears both the action and
the snapshot-level connect error), `issueSnapshotAfterLoad` keeping a same-identity snapshot's
summaries through a failed reconnect, stale-read dropping, and clearing a
stale action error when a fresh error-free snapshot lands. It also pins safe links, keyed panel
errors, reconnect coordinates rendered read-only, read-only summaries, the non-local HTTP risk
checkbox in both required and acknowledged states, and the supplied `onOpenIssue` launch control.

`issues.test.ts` pins label color validation/contrast, disclosure counts and ARIA relationships, empty
sections, local preference identity/storage failures, and the stage Actions surface too: the v108
implementation and v109 localized startup floors, the pure `issueActions` matrix across every stage,
closed issues and each host floor separately (an old host disables implementation; no Design control appears),
catalog text for every action and reason, the rendered row of controls on an in-progress issue with no
reason on a current host, no row at all for a closed issue or without a dispatch callback, a pending
action disabling every control, a tool-driven `actionError` rendering its key alone,
`runIssueAction` forwarding the host's `IssueSessionLaunch` once to the callback, the
call set carrying only `startImplementation` and no `designApproval`, a transport
failure and a malformed launch each becoming the keyed `issues.error.action` with zero launches, and a
guard that neither the action list nor the markup ever mentions merge or MR.
`shell/issueLaunch.test.ts` pins `openIssueSession`: it refreshes and stores the project's workspaces,
activates the returned workspace (also when the list omits it) with the session as the route chat target,
opens that chat tab, and — when the refresh fails — reports the keyed `shell.workbench.issueLaunchFailed`
toast and opens nothing.

Layout tests pin catalog/default rail placement. Existing color/spacing/typography adoption guards
cover this module.

## Shared Issue workflows and retained reads

From v149 group and repository panels share title links, previews, repository links, Design/Implement
and history. Group actions use the original host launch methods and open the returned bound session;
there is no separate Discuss action or pasted Issue-body draft. Group repository choices are trusted
open members. Read permission and execution permission remain distinct.
Successful connection/list snapshots live in the app store per owner and connection generation.
Remounting a panel restores its list immediately without another Issue list request; repository
selection metadata remains a local host read, with at most eight reads in flight; stale panel requests
stop dispatching queued reads. Explicit refresh, association
changes, disconnect and host reconnect invalidate or replace the snapshot; credentials are never
cached. Failed refreshes retain the previous list with an error instead of showing false emptiness.

A healthy implementation resumes through the coordinator after diagnosis; resources-remain alone
does not block reopening. The coordinator still refuses ambiguous ownership or incomplete resources.

## Shared Issue repository admission

Issue selectors use the shared admission predicates in contracts. Candidate visibility and owner
read permission therefore agree with the host. Effective permission changes invalidate retained reads
and in-flight replies; selecting a candidate never writes project trust.
