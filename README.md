# dsh-scheduled-message

[![dsh.so install verification and risk scan](https://cdn.dsh.so/badge/dsh-scheduled-message.svg)](https://www.dsh.so/artifact/dsh-scheduled-message/?ref=badge)

Schedule the message you are already writing in the DSH composer — text, images and files — to be
delivered later by the **Host**. Because the timer and the store live in the Host, closing the tab or
the window does not cancel anything, and a message whose time passed while DSH was closed is queued at
the next start and marked **accepted late**.

A **Scheduled** tab in the left sidebar then lists every scheduled message across all conversations,
in time order, and lets you edit the time, the text, the attachments and the destination, move a
message to another conversation (or to a new one), send it now, delete it, or retry a failed
delivery. Normal sending is untouched: Enter, Shift+Enter, Ctrl/Cmd+Enter and the Send button keep
exactly their current meaning.

An optional **Auto-continue if AI disconnects** tick box can also guard a one-off scheduled
message: if its turn ends on a lost connection, the Host sends a bounded continuation prompt.

![The Schedule message dialog: message preview, quick picks, date and 12-hour time, the "Sends …" summary and the Repeat row](docs/preview.png)

## What you get

| Surface | Behaviour |
|---|---|
| **Schedule** button | Orange pill beside Send in the composer tool row. Disabled while the draft is empty or the composer is busy. |
| **Alt+Enter** (Option+Enter on macOS) | Opens the same dialog. Registered as an editable-region shortcut, editable in Settings › Shortcuts. |
| **Dialog** | Date, hour 1–12, minute, AM/PM, quick picks, a destination that starts on **New conversation** (one click back to **This conversation**), a "Sends …" summary, and an optional **Repeat** row. The destination is revalidated fresh on every open and session change: a pending lookup says **Checking destination…**, a failure gets its own retryable message, explicit picks stay sticky, and only a fresh healthy answer without the session shows the old workspace-missing hint. Backdrop/Escape close, focus returns to the composer. |
| **Scheduled tab** | Every scheduled message, across every conversation, grouped by day. Hover actions: **Send now**, **Edit**, **Delete**. Failed rows show the reason plus **Retry**. |
| **+ Queue new session** | On the **Scheduled** page. Queue a fresh conversation to start after a chosen source session finishes and becomes idle; it receives only the message and attachments you enter. |
| **Editor** | Change the time, the text, images and files, and the destination — an existing conversation or a new one that is created when the message is due. Saves detect concurrent edits instead of overwriting them. |
| **Strip** | Above the composer: `2 scheduled · next Fri, 14 Nov, 9:00 am`, expandable to rows with **Send now**, **Change time**, **Cancel**, **Retry**, and a **View all** link to the tab. |
| **Status** | A settled record reads **Accepted**. DSH reports when it queues a prompt, not when the turn that carries it starts or finishes, so nothing claims the message was sent. Two messages to one conversation close together say so inline. |
| **Repeat** | Creates a task in DSH's own Automation service and opens its task page. Blocked when the draft has images or files. |
| **Auto-continue if AI disconnects** | Optional per-message guard in the Schedule dialog and pending editor. Off by default; once ticked, choose **Once** (default), **2 times**, **3 times** or **5 times**. Only a scheduled turn that ends with a transport failure, timeout, closed stream or server outage triggers it. Unavailable with Repeat. |
| **Peak-price hint** | When the chosen time lands in DeepSeek's peak window and the session runs a DeepSeek model, the dialog adds one orange line naming the window in your own time zone. Weekends and off-peak hours are half price. |
| **Phone** | Bottom sheet under 640 px, 44 px targets, 16 px inputs (no zoom-on-focus), safe-area padding. |
| **Theme** | Host tokens for every surface and text colour; filled accent buttons keep the original orange `#F97316` (hover `#EA6A0C`) in light and dark. English and Chinese dictionaries ship complete. |

## The Scheduled tab

The tab sits directly under **Automation tasks** in the sidebar and opens as a full page: one centred
column, a count under the title, then day groups — **Today**, **Tomorrow**, the weekday for the next
few days, then a full date. Grouping uses your browser zone, not the Host's.

- **Rows** show the send time, the message preview, the destination (`workspace › conversation`) and
  attachment chips — image thumbnails and file names with sizes. Hovering (or tapping, on a phone)
  reveals **Send now**, **Edit** and **Delete**; clicking the row opens the editor.
- **Failed** rows carry a red rule and the delivery reason, with **Retry** and **Edit**.
- **Settled** messages stay for 24 hours in a collapsed, dimmed group and read **Accepted** — or
  **accepted late** for one queued after its instant. The row never claims the turn finished.
- **Clear history** sits at the right of the header whenever the plugin still holds a finished entry
  — including accepted and cancelled rows the 24-hour window keeps off the list. It asks once, then
  removes them (under **This workspace**, only that workspace's rows). Messages still waiting, failed
  messages and **Repeating** tasks keep their places, and the conversations that already received a
  message are untouched — nothing is deleted from a session.
- **Repeating** messages are listed read-only with a link to **Automation tasks** — they belong to
  DSH's Automation service, which delivers text only.
- **All / This workspace**: when a conversation is open, one small control narrows the list to that
  workspace. Without that mapping the tab simply shows everything.

### Editing one message

The editor opens as a side sheet on wide screens (the list stays visible), a centred dialog in the
middle, and a full-height bottom sheet on a phone. Top to bottom: **When** (the same quick picks,
date and 12-hour clock as the dialog, with the "Sends …" summary and the peak-price note), **Message**
(an auto-growing textarea), **Attachments** (chips with a thumbnail or file glyph, size and ×; add
files, drop them on the editor, or paste an image), **Send to** (a searchable picker of workspaces and
their conversations, plus **+ New conversation** per workspace), and the footer: **Delete** on the
left, **Cancel** and **Save** on the right.

Save sends only what changed and carries the record's `updatedAt`. If the message changed in another
tab meanwhile, the save is refused: your text stays, the record is reloaded, and a notice asks you to
review and save again. If the message was sent while you were editing, the editor closes and tells you
so.

A message can be moved to another workspace's conversation — its attachments travel with it, because
stored attachments are not tied to a conversation — or to **a conversation that does not exist yet**,
which is created in the chosen workspace when the message is due. That creation is written to the
record before the message is sent, so a crash cannot produce two conversations or two copies.

The list refreshes when the panel opens, after every action, on window focus, when the tab becomes
visible again, and once shortly after the next due time. There is no interval polling.

## Install

Published on npm as `dsh-scheduled-message`. The package is a normal DSH plugin bundle: a Host half
(`index.js`), a browser half (`client.js`), and one patch entry.

```sh
dsh plugin --profile <profile> add dsh-scheduled-message
```

Replace `<profile>` with the profile your host runs — `web` for a plain `dsh web`. DSH Desktop keeps
its own profile, so install there from **Settings → Plugins** instead of the command line.

The command forwards to pnpm in the profile directory and, because the package declares `dsh.bundle`,
adds it to `dsh.profile.bundles` as well. Then restart DSH.

The market card does the same thing in one click: **Plugins** → **Discover**, search *scheduled
message*.

Needs DSH `0.2.2-rc.2` or newer (`engines.dsh`). The current `0.0.1` testing build is verified on
DSH `0.3.0-rc.5`; earlier compatibility passes covered `0.2.2-rc.5` and `0.3.0-rc.1` — see
[Status](#status).

### Without a package manager

Put the folder where the profile can resolve it, list it in that profile's `package.json`, and
restart:

```sh
cp -r dsh-scheduled-message ~/.dsh/profiles/<profile>/node_modules/dsh-scheduled-message
```

```jsonc
"dependencies": { "dsh-scheduled-message": "file:./node_modules/dsh-scheduled-message" },
"dsh": { "profile": { "bundles": [ …, "dsh-scheduled-message" ] } }
```

With the plugin manager available, `install_bundle` with this directory as the target does the same
thing and reports `application: applied`.

Registering the row directly, without touching `dsh.profile.bundles`, also works — the bundle ships
`cordis.patch.yml`:

```yaml
- insert:
    - id: dsh-scheduled-message
      name: dsh-scheduled-message
```

### Upgrading from 0.2.x

Nothing to do. The stored records are version 1; the plugin writes version 2 and reads both, so
messages scheduled before the upgrade still deliver. Before the first 0.3.0 run the v1 storage unit
was copied to `.backup/` in this repository if you want a copy of the old file.

## Using it

1. Type the message and attach anything you want.
2. Press **Alt+Enter**, or click **Schedule**.
3. Pick a date and a time on the 12-hour clock, or use a quick pick.
4. Press **Schedule**. The draft and its attachments are cleared and the message appears in the strip.
5. Close the tab whenever you like. Delivery is the Host's job.
6. Open **Scheduled** in the sidebar to see everything that is waiting, change it, or move it.

Tick **Repeat** instead to create an Automation task: daily, weekdays, weekly on the chosen weekday,
or monthly on the chosen day. Monthly rules on the 29th–31st skip months that are too short.

## Auto-continue if AI disconnects

Tick **Auto-continue if AI disconnects** while composing a one-off scheduled message, or in the
editor of a pending one. The default is **Once**; the selector can raise the budget to 2, 3 or 5
automatic continuations. The tick box is off on every new message, the budget is per record, and
Repeat is refused because the Automation service delivers repeating tasks itself.

The continuation prompt is fixed product copy, sent verbatim and not translated:

> Continue from where you left off. Review what you have already completed, identify what remains unfinished, and resume the task without repeating completed work. Make sure nothing is missed.

What triggers it, and what does not:

- DSH retries transient model-request failures first. The plugin only sees a failure that ended the
  turn. In this build those are the provider-neutral codes `TRANSPORT`, `TIMEOUT`, `STREAM_CLOSED`
  and `SERVER`.
- `AUTH`, missing credentials, quota, rate limit, invalid requests, context overflow, a user pressing
  Stop, cancellation or a tool error never trigger it.
- A browser tab losing its connection does **not** trigger it: the Host agent keeps working and DSH
  reconnects the browser. Detection is Host-side from DSH's own `agent/inbox/claimed` and
  `session/event` turn endings, not from `navigator.onLine`.
- After a qualifying failure the Host waits 15 s before the first continuation, then 45 s, 2 min,
  5 min and 10 min for later attempts. Each automatic try is a new model turn with the full retained
  history and may be billed. The original scheduled message does not count against the budget.
- A successful turn marks the guard done. A newer message from the user, pressing Stop, removing the
  queued prompt, clearing/editing the message or turning the guard off stops it. At the budget it
  becomes **needs attention** instead of looping.

In the Scheduled tab, delivered records with an unresolved guard stay in their own **Auto-continue**
group, even after the usual 24-hour Accepted window. They are not removed by **Clear history** or
age pruning. The card and composer strip show the state (`Auto-continue 1/2 scheduled`,
`Auto-continue 1/2 accepted`, `Auto-continue used 1/1 · needs attention`, and so on). An exhausted
guard offers **Continue once more**, which raises that record's budget by one (up to 10) and queues
the extra attempt immediately, plus **Turn off auto-continue** to dismiss it. An active guard can
also be turned off. Stopping the guard never cancels a model turn that is already running in the
conversation; use the conversation's own Stop for that.

Restart limits: a `waiting` guard keeps its retry instant and resumes through the Host timer after
the plugin reopens. A guard whose scheduled prompt was already accepted and was still `armed` or
`sending` when the Host stopped cannot be re-attached to its old turn; it is parked as stopped with
an "interrupted by a host restart" reason rather than risking a duplicate reply. DSH's optional
Session auto-resume bundle is the right tool for turns interrupted by quitting the app.

## Follow-up sessions

On **Scheduled**, press **+ Queue new session**. The dialog watches a source conversation — by
default the current ordinary, non-blank conversation when it can be validated — and queues a fresh
new conversation in the source workspace (or a workspace you explicitly choose). The source
determines **when**, not **what**: the new session receives only the message and attachments you
enter, never the source transcript, final answer, model choice, subagents or composer draft.

The Host declares the source finished only when all three gates hold for a full **3-second quiet
window**: the latest own turn ended `completed` with non-whitespace final assistant text and no
interruption; the live root and local descendants are idle with no child starting, executing or
settling; and both inboxes, forwarded approvals/questions and armed active goals leave no pending
work. A completed source can qualify right away but still waits the whole window. This is a one-shot
trigger, not a schedule or a promise that the work succeeded.

- **Source picker.** **Change** expands in place. **Latest sessions** lists up to five eligible
  non-blank conversations newest first; when more eligible sessions exist, the filter searches every
  eligible title, workspace and ID. **Session ID** resolves an exact pasted ID, including an older or
  explicitly blank conversation, with a preview before selection. Subagent and side conversations and
  archived conversations are excluded; ordinary and user-facing `rewind` sessions are accepted.
- **Content and destination.** Text or at least one valid attachment suffices. Attach, paste, drop,
  removable chips and upload progress reuse the editor's session-independent upload staging.
  Attachments and text survive source or destination changes. The destination follows the source
  until you explicitly pick one, then keeps your choice; an ungrouped source without an override
  shows **Choose workspace**. Same-named workspaces include their paths.
- **Timing and action.** The dialog explains which session is watched, whether it may start soon,
  where the new session goes and that no chat history is copied. **Queuing…** locks duplicate
  submits. A failed save keeps the full draft. Closing a dirty draft asks before discarding.
- **Edit while waiting.** A waiting row offers **Edit** beside **Cancel**. The edit dialog prefills
  the message, destination workspace and existing attachments; the watched source is shown
  read-only. Text, destination and attachments (remove existing refs, or add images/files through
  the same attach, paste, drop and upload paths) can change until the follow-up leaves `waiting`.
  Saving updates the same record in place with the same id, execution id and proposed session id,
  keeps the original create digest and observer/timer state, and never starts a session by itself.
  Base64 is sent only for newly added images. A stale edit returns the current row: if it is still
  waiting the draft stays visible with a higher version and requires a second deliberate **Save**;
  if it already fired or was cancelled the dialog closes and reports that it is no longer editable.
- **Rows and states.** Active and failed follow-ups sit above the existing day groups, filtered by
  **destination workspace**. **Open source** opens the watched conversation without changing it.
  **Cancel** asks inline (**Keep waiting** / **Cancel follow-up**) and never stops the source or
  deletes a conversation. Once claimed, the row reads **Starting the new session…** and cannot be
  edited or cancelled. **New session · Message accepted** means the destination accepted the prompt, not that
  its model turn finished. **Retry** appears only when replay is safe; an ambiguous delivery offers
  **Review** and never blindly resends. **Dismiss** removes only the failed list row.
- **Opening and history.** Accepted and cancelled follow-ups stay in a collapsed **Recent
  follow-ups** group for 24 hours, with **Open latest** and an **Open** action on each accepted row.
  If you queued it in this visible, focused page and stayed on **Scheduled** with no dialog, draft or
  pending action, a new acceptance can open automatically once; blur, hide, navigation, a scope
  change, failure or another edit drops that intent. Manual **Open** never sends another prompt. With
  no navigation service, use **Copy session ID**. There is no cross-tab reveal.

The Host stores follow-ups in the isolated domain `dsh_scheduled_message_followups` (version 1,
table `followups`); existing scheduled-message storage and old clients are untouched. Routes below
`/api/dsh-scheduled-message` are `GET /followups/sources`, `POST /followups/create`,
`GET /followups/list`, `POST /followups/update` (`{ id, updatedAt, text?, targetWorkspaceId?,
addImages?, addFileIds?, removeAttachmentIds? }`), `GET /followups/thumb?id=<recordId>&attachmentId=<id>`,
and `POST /followups/cancel`, `/followups/retry`, `/followups/dismiss`.
**Clear history** from this client explicitly opts in to removing settled follow-ups in the same
scope; old requests still clear only timed messages. Only `started` and `cancelled` follow-ups are
clearable or age-pruned after seven days; failed rows stay until resolved or dismissed.

Recovery is deliberately conservative. A winning claim is one durable `waiting → firing` row; the
new session is created with an immutable proposed identity, its returned ID is saved before any
prompt, and the prompt uses one request ID (`dsm-followup-<executionId>`) whose acceptance is checked
in that destination's own log through the target's `agent/inbox/spliced` or `user/message` `rpcId`.
An unexpected occupant, changed workspace or partial attach stops for review. Session creation,
inbox acceptance and plugin writes are separate durability boundaries: this is not global
exactly-once creation, durable model execution or task success. A crash after creation but before
saving a returned ID may leave an unused blank.

## What it does not do

- **No repeating messages with attachments.** The Automation service delivers text only, so the UI
  and the Host validator both refuse that combination. Repeating tasks are edited in Automation tasks,
  never in the Scheduled tab.
- **No auto-retry of a failed scheduled-message delivery.** That is reported with its reason and
  **Retry** is a user action. Auto-continue is different: it guards the model turn after a message
  was accepted, for the connection failures listed above.
- **No auto-continue for repeating tasks.** They belong to Automation and are listed read-only.
- **No guarantee that a continuation recovers.** Partial output from a failed attempt is not part of
  the model's durable history; the new turn relies on the continuation prompt and completed tool
  results. A silent stall may take DeepSeek's default five-minute stream-idle timeout to become a
  `TIMEOUT`. Automatic tries stop at the chosen budget and wait for the user.
- **No polling.** The strip and timed-message tab refresh on mount, after an action, on window focus,
  on becoming visible, and once shortly after the next due time. Only the visible **Scheduled** page
  with pending follow-ups adds one non-overlapping follow-up-only refresh after about 3 seconds,
  stopping when hidden, unmounted or idle and backing off on error.
- **No invented conversation names.** A title comes from DSH's title projection when present; a
  missing title or a duplicate uses a short ID, and workspace paths distinguish duplicate names.
- **No attachment deletion.** Removing a chip drops the reference to the stored file; the bytes
  follow DSH's own attachment retention, because this build has no delete API.
- **No claim that a message was delivered.** DSH accepts a prompt into a conversation's queue and
  says nothing about the turn behind it, so a settled record reads **Accepted** rather than Sent, and
  no row ever says Running or Completed.
- **No cross-zone surprise.** The browser's IANA zone is captured at create time and only used for
  display and for the 12-hour reading; the Host stores one absolute instant.
- **Disabling the plugin does not delete anything.** Pending records stay in storage and resume when
  the plugin is enabled again.

## Layout

```
index.js              Host half: timed store, sixteen timed-message /api routes, timer, delivery,
                      auto-continue guards and turn watchers
lib/followup-host.js  Host-only follow-up store/observer/window/claim/delivery/recovery helper
client.js             browser bundle (generated — see scripts/build-client.mjs)
client.src.js         browser half source: composer button, dialog, strip, Scheduled tab, editor
lib/core.js           dependency-free shared logic: 12-hour clock, zone resolution, validation,
                      record schema v1→v2 migration, day grouping, RRULE text, retention
locale/en.json        English dictionary
locale/zh.json        Chinese dictionary
scripts/build-client.mjs   inlines lib/core.js + locale/*.json into client.js
scripts/check.mjs     static gates (bundle freshness, locale coverage, exports, registrations)
test/support/host-smoke.mjs     timed-message Host test against in-memory services
test/followup-host.test.mjs     deterministic-clock follow-up Host smoke (gates, races, recovery)
test/*.test.mjs       node --test suites
docs/DETAIL.md        design notes, API evidence, and what is still unverified
```

## Development

```sh
npm run build     # regenerate client.js after editing client.src.js, lib/core.js or locale/*.json
npm test          # unit + bundle + Host smoke tests
npm run check     # static gates
```

## Status

**0.7.2 (patch release; not yet published to npm):** verified on **DSH `0.4.0-rc.1`** and
re-verified unchanged on **DSH `0.4.0-rc.2`** (2026-12-30, [`docs/DETAIL.md` §15](docs/DETAIL.md#15-re-verified-on-dsh-040-rc2-no-code-change)).
DSH `0.4.0-rc.1` renamed the Cordis timer service from `timer` to `std:timer` and Cordis 4.3
refuses undeclared service reads; the Host now resolves a disposable timer through `timerOf(ctx)`
(`ctx.timer`, `ctx.timeout` mixin, or a `ctx.effect`-bound `setTimeout`) instead of injecting the
legacy `timer` service, so all routes register again. `/cancel` also clears an orphaned `sending`
record left behind by an interrupted delivery. `npm test` passes 99 core tests, 69 client tests,
the timed-message Host smoke (455 assertions) and 6 follow-up Host tests; `npm run check` passes.
See [`docs/DETAIL.md` §14](docs/DETAIL.md#14-verified-on-dsh-040-rc1).

**0.0.1 (testing build):** waiting follow-ups can now be edited
in place — text, destination workspace, and attachments — without cancelling or recreating the
record. Existing refs can be removed, new images/files use the normal attach/paste/drop/upload
flows, and optimistic-concurrency conflicts preserve the draft for a deliberate retry. The source
session stays fixed. All automated core, client, timed-Host, follow-up-Host and static checks pass.
The current build is also verified on **DSH `0.3.0-rc.5`**: in a fresh throwaway `web` profile
the real CLI loaded the plugin, served the current browser bundle, rendered the Scheduled tab, and
completed live create → timer delivery → accepted-record plus update, reschedule, cancel and
Repeat checks. The pass is documented in [`docs/DETAIL.md` §13](docs/DETAIL.md#13-verified-on-dsh-030-rc5).

**0.7.1 (patch release):** the **Follow-up sessions** feature described
above remains implemented, and the timed **Schedule message** dialog now revalidates its destination
data on every open and session change. It never decides *New conversation* is unavailable from a
stale `/targets` cache: pending lookups say **Checking destination…**, lookup failures show a distinct
retryable message and leave **This conversation** usable, explicit destination picks stay sticky, and
only a fresh healthy answer without the session shows the old workspace-missing hint. The Host
`/targets` route adds `registryAvailable` and optional `sessionId` resolution metadata while keeping
every existing field and delivery rule unchanged. `npm test` passes 94 core tests, 63 client tests,
the timed-message Host smoke (449 assertions) and the deterministic follow-up Host smoke;
`npm run build` and `npm run check` pass with a fresh bundle and 334 complete keys in each dictionary.

The verified build was deployed into the desktop profile and exercised live in DeepSeek Harness on
DSH 0.3.0-rc.4: pre-fix stale-cache reproduction, two dialog opens in an existing conversation, a
brand-new conversation created without reloading, a marker scheduled to **New conversation** that
created one new session and received a real model reply, **This conversation** delivery into the
original session without creating another, reload while open, cross-workspace conversation switching,
and a **+ Queue new session** dialog smoke check (cancelled). The error path was covered by automated
tests but not forced against the live Host. Still not manually exercised in this pass: dark theme,
sub-640 px phone keyboard (the Desktop window clamps at 911 px), 200% zoom, screen reader, native
attachment picker, hard crash, and close-all-tabs delivery. The earlier follow-up pass remains
documented in [`docs/DETAIL.md` §11.6](docs/DETAIL.md#116-tests-and-evidence); this pass only
re-smoked its dialog. Details of the fix and evidence are in
[`docs/DETAIL.md` §12](docs/DETAIL.md#12-fresh-destination-resolution-in-the-schedule-dialog) and
[`plans/fix-new-conversation-unavailable/HANDOFF.md`](plans/fix-new-conversation-unavailable/HANDOFF.md).

`0.6.0`. 69 core tests, 33 client tests, one Host smoke scenario with 405 assertions, the static
gates and bundle freshness all pass. The 0.6.0 changes add automatic continuation; they have been
verified by those hermetic tests and against the installed DSH 0.3.0-rc.3 source API, not yet by a
hands-on click-through in the running desktop app.

0.6.0 adds the optional bounded **Auto-continue if AI disconnects** guard described above. Records
written by older versions still open; the new `autoContinue` field is optional. The Host now owns
16 routes (`continue-more` and `auto-stop` are new).

0.5.2 is a compatibility release: **verified on DSH `0.3.0-rc.1`**, with no code changes. The full
suite and the static gates pass, the Schedule button renders in the running Desktop GUI, and a
throwaway 0.3.0 profile composes the patch, serves the client bundle, activates the Host half and
answers its API routes with valid envelopes. The service signatures the plugin calls were checked
against the shipped 0.3.0 sources. `engines.dsh` (`>=0.2.2-rc.2`) already admits 0.3.0
([`docs/DETAIL.md` §7.5](docs/DETAIL.md#75-re-verified-on-dsh-030-rc1-052)). As before, this is a
"loads and answers" verification, not a fresh authenticated delivery round trip.

0.5.1 is a compatibility release: **verified on DSH `0.2.2-rc.5`**, with no code changes. The full
suite and the static gates pass on it, the copy the Desktop profile loads is byte-identical to this
repository, and the running RC5 Host re-wrote the plugin's storage unit on the day of the check
([`docs/DETAIL.md` §7.4](docs/DETAIL.md#74-re-verified-on-dsh-022-rc5-051)). `engines.dsh`
(`>=0.2.2-rc.2`) already admits RC5, so nothing needed widening.

0.5.0 adds **Clear history** to the Scheduled tab. One button in the header removes the finished rows —
accepted and cancelled — after a blocking confirmation that spells out exactly what stays. A message
still waiting keeps its instant, a failed message keeps its **Retry**, a crash-left `sending` record
stays visible, and **Repeating** tasks are untouched. Conversations keep every message they already
received, because the button deletes list entries in the plugin's own store and never a session. The
command is one new Host route, `POST /clear-history`, and the selection rule lives in `lib/core.js`
so the tab and the Host agree on what finished means. The button was then pressed in the running
desktop app: it cleared the finished rows in one go and left the waiting, failed and repeat entries
alone ([docs/DETAIL.md](docs/DETAIL.md#9-6-verification-status-for-v2)).

0.4.1 lets a message scheduled to **New conversation** carry attached files. The browser's upload
receipt is memory-only and belongs to the composer's conversation, so the create request now names
that conversation (`sourceSessionId`); the Host resolves each receipt to a durable file reference
before the record is stored, and delivery re-uploads it into the conversation it opens — the same
path that already worked for *This conversation*. An image-only draft is unchanged, the session-form
request is byte-identical, and the record schema stays v2. The dialog also loses a stale warning that
claimed a new conversation could not take files; it fired even for image-only drafts, where it was
wrong before this change.

The automated gates cover the request, the store and the delivery path against stand-ins. The live
round trip — a real file scheduled to a new conversation, with the source tab closed before delivery —
is still owed ([docs/DETAIL.md](docs/DETAIL.md#7-verification)).

0.4.0 makes the destination explicit and the status honest. The compose dialog now names where the
message goes: **New conversation** by default — opened at send time, exactly once, reused on retry —
or **This conversation**, one click away, which sends the same request an older client sends. A second
message to one conversation within two minutes is called out inline instead of surprising you at the
due instant. A settled record reads **Accepted**, because the queue is the last thing DSH tells this
plugin about: it never learns when the turn behind a message starts or ends. The stored schema and
every status value are unchanged, so records written by 0.3.0/0.3.1 keep working; the default
destination is the one behaviour that changed, and *This conversation* is one click away.

0.3.0 adds the **Scheduled** sidebar tab and its editor: every scheduled message in one list, with
the time, the text, the attachments and the destination editable, moves between conversations,
delivery into a newly created conversation, and read-only rows for repeating tasks. With it the
record schema moved to version 2 — the domain declares `compatibleVersions: [1]`, so records written
by 0.2.x still open and still deliver. 0.2.x added the DeepSeek peak-price hint; 0.1.1 fixed the
composer button so it enables as soon as you type.

0.3.1 fixes a blank panel: opening a scheduled message crashed the tab before its record had
loaded, because the editor tried to format a send time it did not have yet. `describeDue` now
answers an empty string instead of throwing, the editor only writes the summary once it has a real
instant, and `test/client.test.mjs` renders the editor's first paint so it cannot come back.

Verified: the two project gates, the Host end-to-end smoke test (including a v1 record opening
under the v2 schema, a `kind:'new'` delivery that creates exactly one conversation, and a staged file
carried into the conversation that delivery opens), the
bundle-freshness and dictionary-parity gates, the panel's two slot registrations structurally,
and the tab itself rendering in the live desktop GUI. Still a human look away: the editor's
sheet/dialog/bottom-sheet layouts, the destination picker against a real workspace list, and the
phone layout. Details are in [`docs/DETAIL.md`](docs/DETAIL.md#9-v2).
