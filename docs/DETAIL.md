# dsh-scheduled-message — design notes

Everything here was checked against the installed harness
(`DeepSeek Harness 0.2.2-rc.2`, `…/resources/app.asar/dsh/node_modules/@deepseek-ai/…`), not against
a remembered API. File and line references point at the shipped package sources inside that ASAR.
0.5.2 re-verified the plugin on `0.3.0-rc.1` with no code changes — see
[§7.5](#75-re-verified-on-dsh-030-rc1-052). 0.5.1 did the same for `0.2.2-rc.5` — see
[§7.4](#74-re-verified-on-dsh-022-rc5-051).
0.6.0's auto-continue API evidence was read from the installed `0.3.0-rc.3` sources — see §10.
The current testing build was re-verified on the installed `0.3.0-rc.5` on 2026-12-24 — see
[§13](#13-verified-on-dsh-030-rc5).

- [1. Scope](#1-scope)
- [2. Platform facts](#2-platform-facts)
- [3. Host design](#3-host-design)
- [4. Client design](#4-client-design)
- [5. Failure and edge behaviour](#5-failure-and-edge-behaviour)
- [6. Tests](#6-tests)
- [7. Verification](#7-verification)
- [8. Deviations from PLAN.md](#8-deviations-from-planmd)
- [9. The Scheduled tab (v2, 0.3.0)](#9-v2)
- [10. Auto-continue if AI disconnects (0.6.0)](#10-auto-continue)
- [13. Verified on DSH 0.3.0-rc.5 (0.0.1 testing build)](#13-verified-on-dsh-030-rc5)

---

<a id="1-scope"></a>
## 1. Scope

The feature is one thing: *this exact composer content, delivered later by the Host*.

In scope: a schedule button and dialog, a 12-hour picker, quick picks, an optional Repeat that
becomes an Automation task, a strip that lists and manages scheduled records, a keyboard shortcut,
English and Chinese copy, Host-side durable storage and delivery, and late/at-startup delivery.

Out of scope, deliberately: attachments on repeating messages (the Automation service delivers text
only), automatic delivery retries, polling, and any change to the normal send path. The optional
bounded continuation of a disconnected model turn arrived in 0.6.0 and is described in §10; it is
not a retry of failed message delivery.

<a id="2-platform-facts"></a>
## 2. Platform facts

### 2.1 A client plugin is a package export, not a URL

The Client half is not registered by naming a file. A package declares `dsh.client` with
`platform: 'web'` and exports `./client`; the Host turns that declaration into a served bundle under
`/plugins`.

- `dsh-client-modules/src/index.ts:203` — `clientExportOf` resolves `exports["./client"]`, accepting a
  string or one level of `default`.
- `dsh-client-modules/src/client/manifest.ts` — `WebBootEntry.id` is *the package name*; `inject`
  names package rows whose factories must arrive first; `external` adds non-baseline module requests.

The bundle itself is a lazy-CJS factory. Every shipped plugin ends with the same shape
(`dsh-ops/lib/client.js`, tail):

```js
window.__ModuleLoader__.load({ id: "<package>", factory: (require) => { … return load("client/index.js") } })
```

Executing the bundle only registers the factory; all side effects, including CSS injection, run when
the factory materializes. `require` resolves against the frozen platform table plus the factories
already registered, so a plugin bundle may only ask for baseline modules. The two this bundle uses —
`react` and `react-dom` — are both in that table (`react-dom` is used by `dsh-config-manager`, and
`react-dom/client` by `dsh-claude-style`).

### 2.2 Importable Host services

- `ctx.sessionController.prompt(request, signal)`
  `dsh-api-session-controller/src/index.ts:467`, request type `src/types.ts:324`:
  `{ requestId, sessionId, mode: 'queue' | 'steer', content: PromptContentPart[], clientTimeZone? }`.
  `requestId` is idempotent — the same id is never delivered twice, which is the crash-safety
  mechanism for retries. `resolveAgent(sessionId)` answers `{ agent }` or `{ error }`.
- `ctx.attachments` — `dsh-attachment/src/index.ts:116` `saveImages`, `:195` `readImage`,
  `:247` `readFileStream`; value shapes in `src/types.ts:127`/`:136`.
- `ctx.fileUploads` — `dsh-client-file-upload/src/index.ts:127` `uploadStream({ sessionId, data })`
  returns `{ receiptId, file }`; `:194` `resolve(agent, receiptId)` returns the staged attachment for
  that exact Agent.
- `ctx.schedule` — `dsh-schedule/src/index.ts:381` `create(request, actorSessionId?, signal?)`;
  timing union in `src/types.ts:335`, request in `src/types.ts:478`. Title ≤120 chars, prompt
  non-empty, both trimmed.
- `ctx.storageDomain` — `dsh-storage-domain/src/spec.ts:91` `domainTable`, `:107` `defineDomain`;
  `src/index.ts:126` calls `tableSpec.valueSchema.parse(raw)` on read. The service is provided as
  `storageDomain` (`dsh-storage-domain/lib/index.js`: `domainCtx.provide("storageDomain", facility)`),
  and unit names must match `UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/` exported by `@deepseek-ai/dsh-storage`.
- `ctx.connection.fetch` — `dsh-client-connection/src/rpc.ts:153` `ConnectionFetchRoute`,
  `:175` `register(route)`. Paths are absolute below `/api` (`dsh-client-file-upload/src/protocol.ts:2`
  uses `/api/session/uploadFileBinary`). Only owner peers reach an exact route.
- `ctx.timer.timeout(callback, delay)` — `cordis-plugin-timer/src/index.ts:29`.

### 2.3 Composer slots and their props

- `conversation.input.right` — list, session scope, **no owner values**
  (`dsh-client-ui-conversation/src/client/contract/slots.ts:327`). The composer renders it with an
  empty owner object: `renderSlot('conversation.input.right', {})`
  (`src/client/skeleton/InputBar.tsx:541`).
- `conversation.input.dock` — list, session scope, owner `InputZone` = `{ session, input }`
  (`contract/slots.ts:307`; the interface is at `:451`). This owner share exists on the dock only.
- A session-scoped entry receives the standard kit (`contract/slots.ts:397`):
  `useConversation`, `useInput`, **`inputActions`**, plus whatever `inject` returns, plus `t` when
  `locale` is given. There is no `input` prop on `conversation.input.right`: the live draft, phase
  and attachment ids are read with the `useInput` selector hook
  (`const input = props.useInput(state => state)`), which is how the composer's own `InputBar`
  reads them (`InputBar.tsx:57`).
- Registration form, as used by the shipped docks
  (`src/client/queue/QueueDock.tsx:393`, `src/client/skeleton/TodoPanel.tsx:116`):

  ```js
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'queue', order: 20, locale: NS,
    inject: sessionId => ({ … }),
  }, Component))
  ```

  `inject` receives the session id, so this bundle takes the conversation id from there and keeps a
  `session.sessionId` fallback.
- Attachment hand-off: `dsh-client-ui-conversation/src/client/service.ts:479`
  `serializeDraftAttachments(ids)`. It throws for a vanished id and for an upload that has not
  finished, which the dialog reports instead of scheduling a partial attachment.

### 2.4 Shortcuts, locale, layout

- `ctx.shortcuts.register(command)` — `dsh-client-shortcuts/src/client/types.ts:137`; binding type in
  `src/binding.ts` (`{ code, secondCode?, modifiers }`), profiles
  `desktop|web × macos|windows|linux`. Command ids must match
  `^[a-z][a-zA-Z0-9-]*(?:\.[a-zA-Z][a-zA-Z0-9-]*)+$`.
- `ctx.locale.register(ns, dicts)` / `ctx.locale.bind(ns)` —
  `dsh-client-locale/src/client/index.ts:403`, `:459`. A dictionary is `Record<string, string>` with
  `{name}` placeholders.
- `ctx.layout.selectPanel('schedules')` — the Automation tasks page id, exactly as
  `dsh-client-ui-schedule/src/client/index.ts:76` defines it (`const PANEL_ID = 'schedules'`). The call
  throws when that panel is not registered, so it is wrapped.

<a id="3-host-design"></a>
## 3. Host design

### 3.1 Shape

`index.js` exports `{ name, inject: ['storageDomain'], apply(ctx) }`. `apply` opens one
`ctx.inject(['storageDomain', 'sessionController', 'connection', 'attachments', 'fileUploads'])`
scope for the whole feature and a nested `ctx.inject(['schedule'])` for Repeat, so a profile without
the Automation service still loads and answers `repeat-unavailable` instead of failing.

`lib/core.js` holds all logic that is not I/O: 12-hour conversion, wall-clock→instant resolution per
IANA zone, request validation, RRULE text, timer chunking, retention, title summary. It has no
imports, so the same file is unit-tested and inlined into the browser bundle.

### 3.2 Durable record

Domain `dsh_scheduled_message` (storage unit names are matched against
`^[a-z][a-z0-9_]*$` by `@deepseek-ai/dsh-storage`, so the hyphenated package name is not a legal
domain name — the smoke test asserts the pattern), version 1, table `messages`, keyed by record id:

```ts
{
  id, sessionId, dueAt, timeZone,     // dueAt is one absolute instant
  text, images: ImageAttachmentRef[], files: FileAttachmentRef[],
  createdAt, updatedAt,
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled',
  sentAt?, late?: boolean, error?: string
}
```

Rules: at most 500 `pending` records; `sent`/`cancelled` records are pruned after 7 days (at open and
after each delivery pass); a record left in `sending` by a crash is retried at the next start, and its
`requestId` (`dsm-<id>`) makes the retry idempotent.

The table's `valueSchema` is a plain object with a `parse` method rather than a zod schema: the
storage layer only ever calls `parse` (`dsh-storage-domain/src/index.ts:126`), so this keeps the
bundle installable with no runtime dependency while still validating every record that crosses the
durable boundary.

### 3.3 Routes

| Path (below `/api`) | Method | Body | Purpose |
|---|---|---|---|
| `/dsh-scheduled-message/create` | POST | streaming, 64 MiB cap | validate, convert attachments, store, re-arm |
| `/dsh-scheduled-message/list` | GET | `?sessionId=` | pending + failed + sending + sent within 24 h |
| `/dsh-scheduled-message/cancel` | POST | `{ id }` | pending or failed → cancelled |
| `/dsh-scheduled-message/reschedule` | POST | `{ id, dueAt }` | pending only; the new instant must be ≥30 s ahead |
| `/dsh-scheduled-message/send-now` | POST | `{ id }` | deliver now, under the delivery lock |
| `/dsh-scheduled-message/retry` | POST | `{ id }` | failed → pending at `now`, then deliver |

Every route answers `200` with `{ ok: true, value }` or `{ ok: false, error: { code, message } }`;
domain refusals are not HTTP failures, and the carrier already answers `401`/`403` before a handler
runs. Codes: `invalid-request`, `too-soon`, `empty`, `invalid-due-at`, `invalid-time-zone`,
`invalid-repeat`, `repeat-with-attachments`, `repeat-with-new-conversation`, `too-many-images`,
`invalid-images`, `invalid-files`, `text-too-long`, `invalid-session`, `invalid-target`,
`unknown-session`, `unknown-workspace`, `unknown-receipt`, `repeat-unavailable`,
`too-many-pending`, `not-pending`, `not-found`, `internal`.

### 3.4 Create flow

1. **Validate** (`validateCreateRequest`, pure, clock injected): the body names exactly one
   destination — the v1 `sessionId` or a v2 `target`, never both and never neither — plus an instant
   at least 30 s ahead, an absolute ISO instant, a real IANA zone, text ≤200 000 chars, ≤10 images,
   not empty, and no attachments when Repeat is on. A `kind: 'new'` target also refuses Repeat, which
   the Automation service can only create against one conversation that already exists.
2. **Resolve the destination.** A session target is resolved with `sessionController.resolveAgent`;
   a missing conversation is refused before anything is stored. A new-conversation target checks that
   its workspace still exists (`unknown-workspace`) and, when it carries staged files, resolves the
   conversation that uploaded them (`sourceSessionId`; missing or unresolved → `unknown-session`),
   then converts each receipt to its durable `FileAttachmentRef` (`unknown-receipt`). A receipt is
   memory-only and belongs to the uploader, not to the conversation this message will open.
   `sessionController.create` is **not** called here — a record that is cancelled must not leave an
   empty conversation behind.
3. **Repeat branch**: `ctx.schedule.create({ title: summariseTitle(text), prompt: text,
   timing: { kind: 'rrule', rrule }, target: { kind: 'session', sessionId } })` and answer
   `{ kind: 'automation', taskId, rrule }`. No scheduled-message record is written.
4. **One-shot branch**: `saveImages` for the browser-encoded images, `fileUploads.resolve` for each
   staged file receipt (against the uploader's agent when the target is a new conversation), then one
   `pending` record carrying the validated target and only durable refs, and a re-armed timer.

### 3.5 Timer

One `ctx.timer.timeout`, armed for the earliest `pending` (or crash-left `sending`) record:

- delay = `min(dueAt − now, 2^31 − 1)`, so a wait longer than `setTimeout` can hold fires early and
  re-arms;
- re-armed after open, after every create/cancel/reschedule/retry, and after every delivery pass;
- an arm sequence number makes a slower, older re-arm a no-op;
- no polling, no interval.

### 3.6 Delivery

Delivery is serialized through one promise chain, so two due records never interleave:

1. mark `sending` (durably) before any I/O;
2. rebuild the content: `{ type: 'text' }`, then one re-read image per reference
   (`readImage` → base64), then one re-staged file per reference
   (`uploadStream({ sessionId, data: readFileStream(ref) })` → `{ type: 'file', receiptId }`);
3. `sessionController.prompt({ requestId: 'dsm-<id>', mode: 'queue', content, clientTimeZone })`
   under a 120 s `AbortSignal.timeout`;
4. success → `sent` with `sentAt` and `late` (true when it settled more than 60 s after `dueAt`);
   failure → `failed` with a ≤500-character reason. Never auto-retried;
5. prune, then re-arm.

`mode: 'queue'` is what Enter does while an agent is running, so a busy conversation is not an error.

**What `sent` means.** `sessionController.prompt` resolves when DSH accepts the prompt into the
conversation's queue; it reports nothing about when the turn carrying it starts or finishes, and the
services this plugin injects expose no per-turn event to wait for. `sent` therefore records
acceptance — the last fact the plugin can observe — and the UI says **Accepted**, never Sent, Running
or Completed. Two messages due at the same instant are both accepted and run one turn after the other,
so the create and edit dialogs say so inline when another pending record targets the same conversation
within `CONFLICT_WINDOW_MS` (120 s, `lib/core.js`). No status value was added: a record written by an
earlier version keeps its stored status and still lists, edits and retries.

### 3.7 Lifecycle

One `ctx.effect` owns the timer and the domain handle: disabling the plugin stops the timer, removes
the routes, closes the domain and leaves every record on disk. Re-enabling re-arms from storage.

<a id="4-client-design"></a>
## 4. Client design

### 4.1 Bundle

`client.js` is generated by `scripts/build-client.mjs` from three sources: `client.src.js` (the
factory body), `lib/core.js` (inlined as a closure-scoped `core`) and `locale/*.json` (inlined as
`EN`/`ZH`). The artifact is committed, and both a unit test and `npm run check` fail when it is
stale, so the shared date logic really is one implementation instead of two.

The factory returns `{ name, inject: ['slots', 'locale'], apply }`. Everything registered in `apply`
is owned by `ctx.effect`, so a disabled plugin removes its styles, slots and shortcut.

### 4.2 Button and dialog

`ScheduleButton` registers into `conversation.input.right` (order 900). It reads the draft, the
attachment ids and the phase through the standard `useInput` selector hook, is disabled when there
is nothing to send or the composer is busy, and keeps the editor focus by cancelling `mousedown`.
A seat mounted without the hook (no composer context) falls back to an inert snapshot instead of
throwing.

The dialog is a `ReactDOM.createPortal` into `document.body` — the composer card clips fixed
overlays, so a portal is required, not cosmetic. It holds:

- header, and a message preview (first two lines plus an attachment count);
- quick picks: *In 1 hour*, *This evening 8:00 PM* (hidden once past), *Tomorrow 9:00 AM*,
  *Next Monday 9:00 AM*;
- `<input type="date">` with `min` = today in the browser zone, hour 1–12, minute in 5-minute steps,
  and an **AM / PM** segmented control;
- a **New conversation / This conversation** control styled like AM / PM, landing on *New conversation*.
  *New conversation* sends a `kind: 'new'` target built by `newConversationTarget` from the workspace
  that owns the conversation, so it is the same target shape the editor persists; the conversation is
  opened at delivery, exactly once, and reused on retry. *This conversation* is one click away and keeps
  the v1 request byte-identical (`sessionId`) — that is now the deliberate choice rather than the
  default. When the workspace cannot be named the option is disabled and the dialog says why — a path is
  never guessed — and the control falls back to *This conversation*. Attachments do not change the
  choice: images travel as base64, and a staged file travels with the `sourceSessionId` that names the
  conversation which uploaded it, so a new conversation can carry both;
- one quiet line when another pending message targets the same conversation within
  `core.CONFLICT_WINDOW_MS`. It is informational: the primary action stays enabled, because a second
  message simply queues behind the first turn;
- a summary line, red when the selection is in the past or under 30 s away, and red for a wall clock
  a DST gap removed (that case is refused rather than shifted);
- a **Repeat** checkbox with the frequency and a rule-specific note; the day-29–31 case notes that
  shorter months are skipped;
- footer with Cancel and the primary action, which becomes **Create automation** when Repeat is on.

**Peak-price notice.** The dialog also reads the Session's model selection —
`ctx.modelDirectories.directoryFor(sessionId).store`, the per-session directory the composer's model
seat and the `/model` popup already share — and, when that model id contains `deepseek` *and* the
chosen instant falls inside DeepSeek's published peak window, adds one orange line naming both
windows in the reader's zone. The published rule (`api-docs.deepseek.com/quick_start/pricing`, read
2026-11-14) is: off-peak rates are half the peak rates, peak hours are 01:00–04:00 and 06:00–10:00
UTC Monday to Friday excluding Chinese public holidays, and every other hour is off-peak. The
decision is `core.deepSeekPeakNotice` — model family, instant, zone in, notice or `null` out — so it
is unit-tested without a browser; the seat only renders what it returns. Two honest limits: Chinese
public holidays are not modelled (the copy speaks about the weekday clock rather than promising a
price), and a scheduled message carries no model of its own, so the note reflects the model selected
when the time was chosen.

Escape, the backdrop and the header button close it; Tab is trapped; focus returns to whatever was
focused before it opened. Submitting converts the selection with `core.wallClockToInstant` in the
browser's zone and sends one absolute instant, so the Host never has to guess a zone.

Success clears the draft and its attachments with `inputActions.setDraft('')` /
`removeAttachment(id)`, shows a self-clearing flash in this conversation's strip, refreshes the list, and
for Repeat opens the Automation task page. No session notice is pushed: a notice handed to the platform
cannot be retracted, so it stayed on screen after the record it described was deleted (§7.3). Failure keeps the draft, keeps the dialog open and shows the reason inline.

### 4.3 Shortcut

`dsh-scheduled-message.open`, label "Schedule message", aliases `schedule`/`later`/`deliver`,
`{ code: 'Enter', modifiers: ['alt'] }` as the default on all six profiles, `regions: ['editable']`,
`modals: []`. DSH's own Enter handler swallows Alt+Enter without a line break and without submitting
(`ui-conversation/src/client/input/editor/keymap.ts`), so the chord was free.

`resolve()` returns `pass` outside an editor, `blocked` with a localized reason when no composer is
mounted or when the draft is empty or mid-send, and otherwise `handled` with the mounted composer's
opener. Mounted composers register themselves while mounted; the last one that received text wins, so
a split view picks the conversation the user was last typing in.

### 4.4 Strip

`conversation.input.dock` (order 30). Collapsed it shows the count and the next due time; expanded it
lists rows with the preview, attachment icons, the time, and **Send now** / **Change time** /
**Cancel** (cancel asks once inline). Failed rows show the stored reason and **Retry**; rows settled in
the last 24 h are dimmed and read **accepted** (or **accepted late**) — the strip never claims the turn
finished. It refreshes on mount, after
each action, on window `focus`, and once about 2 s after the next due instant. No polling.

### 4.5 Styling and copy

All classes are prefixed `dsm-`; surfaces and text use `--dsw-alias-bg-*`, `--dsw-alias-border-*`,
`--dsw-alias-label-*` and `--dsw-alias-state-*`, so light and dark both work. `#F97316` (hover
`#EA6A0C`) is the only literal colour. Under 640 px the dialog becomes a bottom sheet with
`padding-bottom: max(16px, env(safe-area-inset-bottom))`, 44 px targets and 16 px inputs;
`prefers-reduced-motion: reduce` removes the sheet and button transitions. Every visible string goes
through the `dsh-scheduled-message` namespace, and times are formatted with
`Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone })`.

<a id="5-failure-and-edge-behaviour"></a>
## 5. Failure and edge behaviour

| Case | Behaviour |
|---|---|
| Composer busy (`phase !== 'plain'`) | Button disabled; shortcut reports "Wait for the message to finish sending". |
| Empty draft | Button disabled; shortcut reports "Type a message first". |
| File still uploading | `serializeDraftAttachments` throws → "Wait for uploads to finish"; draft kept. |
| Attachment vanished | Same path, distinct message; nothing is scheduled. |
| Agent running at due time | Delivered with `mode: 'queue'`, exactly like Enter. The record still reports acceptance, never a running state. |
| Two messages to one conversation, same instant | Both are accepted and run one turn after the other. Create and edit say so inline; nothing is refused. |
| A settled record | Reads **Accepted** (or **accepted late**). The plugin cannot observe the turn, so no row claims Sent, Running or Completed. |
| New conversation with attached files | Carried: each staged file is resolved to a durable ref at create time and re-uploaded into the conversation delivery opens. |
| New conversation whose uploader conversation is gone | Refused at create time (`unknown-session`): a receipt can only be resolved while its conversation exists. |
| Staged receipt missing, or uploaded in another conversation | Refused at create time (`unknown-receipt`); attach the file again. |
| New conversation with receipts but no `sourceSessionId` | Refused at create time (`invalid-request`). No shipped client sends this. |
| New conversation for a workspace that is gone | Refused at create time (`unknown-workspace`) instead of failing at the due instant. |
| Conversation archived or deleted | `resolveAgent`/`prompt` fails → `failed` with the reason; Cancel still works. |
| Model rejects images | `prompt` fails → `failed` with the host diagnostic. |
| Two tabs act on one record | The Host serializes; the stale call gets `not-pending` and the UI refreshes. |
| Browser and Host in different zones | Only one absolute instant is stored; the zone is kept for display and for `DTSTART`. |
| DST gap in the picker | The selection is refused with a red summary instead of being silently shifted. |
| DST/Host zone change | One-shots are unaffected; RRULE keeps wall-clock time through `DTSTART;TZID`. |
| Monthly repeat on the 29th–31st | `BYMONTHDAY`, with a note that shorter months are skipped. |
| Repeat with attachments | Blocked in the UI and in the Host validator. |
| DSH closed over a due time | Delivered at the next start, `late: true`. |
| Crash mid-delivery | The record stays `sending`; the next start retries it; `requestId` prevents a duplicate. |
| Plugin disabled | Timer and routes stop; records stay; enabling resumes. |

<a id="6-tests"></a>
## 6. Tests

`npm test` (90 tests):

- `test/core.test.mjs` — 64 tests. 12↔24-hour conversion including 12 AM/PM, a fixed-zone instant
  (09:00 in `Asia/Hong_Kong` → `01:00Z`), a round-trip across five zones and three dates, a DST gap
  refused, an ambiguous hour resolved, every validator rejection (past, <30 s, empty, >10 images,
  repeat with attachments, oversized text, bad zone, bad instant), the session form normalizing with
  no new field, `sourceSessionId` accepted only for a new target with files (missing, empty,
  non-string and session-form cases refused), RRULE text for all four frequencies including
  `DTSTART;TZID=`, `WKST`, `BYMONTHDAY`, nearest-due selection, timer chunking past 2^31−1,
  retention, the storage-unit-name pattern and the 120-character title summary.
- `test/client.test.mjs` — 25 tests. The committed bundle equals a fresh build; both dictionaries
  declare one key set; executing `client.js` through a `window.__ModuleLoader__` facade yields the
  documented plugin; `apply` registers exactly the button (`conversation.input.right`, order 900) and
  the strip (`conversation.input.dock`, order 30) and one shortcut with Alt+Enter on all six
  profiles, `pass` outside an editor and a `blocked` reason inside one with no composer; the
  registered button mounts with a fake input machine and is clickable exactly when `useInput`
  reports text or an attachment and the phase is `plain`; the create destination helper keeps the
  session form field-free, adds `sourceSessionId` only for a new target with staged files and never
  for an image-only draft; the bundle requires nothing outside the baseline table.
- `test/host.test.mjs` → `test/support/host-smoke.mjs` — 329 assertions against in-memory services:
  the six routes, six refusals that write nothing, a text create/list/deliver round trip with the
  derived request id and queued mode, a failed delivery plus retry with the same id, send-now,
  cancel and `not-pending`/`not-found`, reschedule and the 30 s guard, crash recovery from
  `sending`, an image and a file surviving to delivery, a file scheduled to a new conversation
  (create stores the ref and opens no session; delivery uploads it into the conversation it opens),
  `unknown-session`/`unknown-receipt`/`invalid-request` refusals for that path, an image-only new
  target staying accepted, a source id without files resolving no agent, the editor adding a file to
  a new-conversation record and moving it to a conversation and back, Repeat producing an Automation
  task with the expected title/target/RRULE and no local record, and a profile without the Automation
  service refusing Repeat while one-shots still work.

`npm run check` re-checks the bundle freshness, parses all four JS files, verifies the manifest
exports, the dictionary parity, that every `t('…')` key exists in both dictionaries, that promised
files exist, and that `lib/core.js` stays dependency-free.

<a id="7-verification"></a>
## 7. Verification

In 0.5.0, `npm test` reports **95 tests passing** (65 core, 29 client, 1 Host wrapper that runs
329 assertions), `npm run check` passes, and `node test/support/host-smoke.mjs` reports 329 assertions.
The 0.4.1 numbers were 90 tests (64 core, 25 client, 277 assertions); 0.4.0 was 87 (62 core, 24 client,
239 assertions); 0.3.1 was 81 (60 core, 20 client, 206 assertions); 0.2.x was 32 (26 core, 5 client, a
66-assertion Host wrapper).

### 7.1 Automated

- `node --check` on all four JavaScript files; both JSON dictionaries and the patch YAML parse.
- The bundle-freshness gate, the dictionary-parity gate and the `t('…')` key-coverage gate.
- The Host end-to-end smoke test (329 assertions) described in [§6](#6-tests).

### 7.2 Live, on an isolated DSH 0.2.2-rc.2 instance

A throwaway `web` profile was materialised under a temporary `DSH_HOME` (never the running profile,
never the user's data) and booted with the CLI:

```sh
DSH_HOME=<tmp> dsh --profile web --dump-config      # composition
DSH_HOME=<tmp> dsh --profile web --no-open --port 0 # real boot
```

Observed, in order:

1. `--dump-config` printed the `dsh-scheduled-message` layer and its inserted row, so the package was
   resolution-visible and `dsh.bundle.patch` composed without error.
2. The booted instance's `window.__DSH_BOOT__` contained
   `plugins/??dsh-scheduled-message/client.js&rev=3921005a625d`, which only happens when the Host
   entry activated and the module scanner resolved `exports["./client"]`.
3. `GET /plugins/??dsh-scheduled-message/client.js&rev=…` answered `200` with this bundle (71 956
   bytes).
4. `GET /api/dsh-scheduled-message/list?sessionId=…` answered `{"ok":true,"value":{"items":[]…}}`.
5. `POST /api/dsh-scheduled-message/create` with a real session answered
   `{"ok":true,"value":{"kind":"once",…,"status":"pending"}}`, and the real JSON storage backend wrote
   `storages/dsh_scheduled_message.json` with a record in the expected shape.
6. The real timer fired at the due instant: due `05:42:41.945Z`, sent `05:42:41.955Z`, `late:false`.
   The delivered text became that session's title, so the prompt really entered the conversation
   rather than only updating the record.
7. `POST create` with `repeat: "weekdays"` answered
   `{"kind":"automation","taskId":"schedule-…","rrule":"DTSTART;TZID=Asia/Hong_Kong:…T134500\nRRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;WKST=MO"}`,
   so the real `RRule.parse` accepted the generated rule and a task was stored.
8. Startup delivery: a message due `05:44:05.839Z` while the Host was stopped was delivered at
   `05:44:35.698Z` on the next start; a second cycle with the Host down for over a minute (due
   `05:46:17.931Z`, sent `05:48:22.534Z`) recorded `late: true`.

That run found two real defects, both fixed and now covered by tests:

- the Host reached `ctx.timer` without declaring it, which cordis refuses
  (`cannot get property "timer" without inject`); `timer` is now in the inject list, and the Client
  half likewise takes `sessions` and `layout` from their own optional scopes instead of reading them
  off `ctx`;
- the storage domain was named `dsh-scheduled-message`, which `@deepseek-ai/dsh-storage`'s
  `UNIT_NAME_RE` (`/^[a-z][a-z0-9_]*$/`) rejects; the domain is now `dsh_scheduled_message` and
  `test/core.test.mjs` asserts the pattern.

`rearm()` was also made non-throwing: a re-arm failure must not fail a create whose record is already
durable.

A third defect came from the running app after 0.1.0 shipped: the composer button rendered but never
became clickable, even with a message typed. The cause was the contract misreading in §8 — the seat
read `props.input`, which `conversation.input.right` never passes, so `draft` stayed `''` and
`disabled` stayed `true`. 0.1.1 reads the state with `props.useInput(state => state)` and mounts the
registered component in `test/client.test.mjs` to assert the enabled/disabled and tooltip outcome for
typed, empty, attachment-only and sending states. The live dialog, strip and shortcut are still not
observed (§7.3).

### 7.3 Not verified

1. **The dialog has never been rendered in a browser.** No screenshot, no focus-trap check, no
   light/dark visual check, no 375 px sheet check. The layout is CSS-only reasoning.
2. **Alt+Enter has not been pressed in a real editor**, and the strip has not been seen expanded.
   Their registrations are asserted structurally, and the shortcut's `resolve()` paths are unit
   tested, but no real keystroke was delivered.
3. **The session-notice path** (`conversation.input.for(scope).notify(...)`) was never observed, and is no
   longer used: a pushed notice is not something the plugin can retract, and the composer kept saying
   "Scheduled for …" after that record had been deleted. The strip and its scoped flash carry the message
   instead. `layout.selectPanel('schedules')` still runs only from browser interactions.
4. **A message with images or files has not been delivered by a real Host.** The re-read, re-upload
   and re-stage paths are covered by the smoke test's stand-ins only.
5. **A file scheduled to a new conversation has not completed a live round trip.** The stub proves the
   receipt is resolved against `sourceSessionId`, the stored ref survives, and `uploadStream` is
   called with the new session id; only a GUI run can show that `uploadStream` succeeds against a
   session `ensureSession` created seconds earlier, that `prompt` accepts the resulting
   `{type:'file', receiptId}` part there, and that a stored ref stays readable after its source
   conversation is disposed. The manual check: schedule +30 s to **New conversation** with one file,
   close the source tab, wait, then open the new conversation and confirm the file arrived.
6. **A physical phone** was never used.

### 7.4 Re-verified on DSH 0.2.2-rc.5 (0.5.1)

2026-11-19, against the running Desktop install: `@deepseek-ai/dsh-desktop-runtime` reports
`0.2.2-rc.5` in `…/resources/app.asar/dsh/package.json`. No code changed for this release;
`engines.dsh` (`>=0.2.2-rc.2`) already admits RC5 by semver prerelease ordering.

Observed:

1. `npm test` — 95 tests passing (65 core, 29 client, 1 Host wrapper running 329 assertions);
   `npm run check` — passes (117 literal locale keys of 167 defined, 229 216 bundle bytes).
2. The Desktop profile lists `dsh-scheduled-message` in `dsh.profile.bundles`, and the loaded copy
   under `profiles/desktop/node_modules/dsh-scheduled-message` is byte-identical to this repository
   for `index.js`, `client.js`, `lib/core.js` and `package.json` (`diff -q`, four SAME).
3. The RC5 Host booted 2026-11-19 09:06 (Asia/Hong_Kong) and re-wrote the plugin's storage unit
   `storages/dsh_scheduled_message.json` at 12:05 the same day, so the Host half activated and ran
   under RC5. The unit still holds the 2026-11-18 delivered records — inside the 7-day retention,
   so their presence is expected, not a prune failure.

Not re-done in this pass: the authenticated live round trips of §7.2 (the Desktop GUI's API answers
`401` without its session token, and the bundle URL needs the boot config's `rev`), so no fresh
end-to-end delivery was performed on RC5 here. Every item in §7.3 still stands. The 0.5.1 claim is
"loads and runs on RC5, full suite green", not "re-delivered live on RC5".

<a id="75-re-verified-on-dsh-030-rc1-052"></a>
### 7.5 Re-verified on DSH 0.3.0-rc.1 (0.5.2)

2026-12-13, against the installed harness: `dsh --version` reports `0.3.0-rc.1`, and the ASAR's
`dsh/desktop-runtime.json` and `dsh/package.json` both carry `"version": "0.3.0-rc.1"`. No code
changed for this release; `engines.dsh` (`>=0.2.2-rc.2`) already admits 0.3.0.

Observed:

1. `npm test` — 95 tests passing (65 core, 29 client, 1 Host wrapper running 329 assertions);
   `npm run check` — passes (117 literal locale keys of 167 defined, 229 216 bundle bytes).
2. The running Desktop GUI's composer shows the plugin's orange **Schedule** button, so the Client
   half registers and renders under 0.3.0-rc.1.
3. A throwaway `web` profile under a temporary `DSH_HOME` was given a real copy of the package (a
   symlinked local install resolves imports from the source tree and cannot see DSH's shared
   packages, so it is not a valid compatibility test). With the `dsh-desktop-host` bundle added:
   `dsh --profile web --dump-config` composes the `dsh-scheduled-message` layer and its inserted
   patch row; the served boot config lists `dsh-scheduled-message/client.js`.
4. The Host half's `apply` and its `ctx.inject` callback both fired in that boot. After loading the
   page with its session token, `GET /api/dsh-scheduled-message/list-all`, `/targets` and
   `/repeating` each answered HTTP 200 with the documented `{ ok: true, value }` envelope.
5. The service methods the plugin calls were checked against the shipped 0.3.0 sources:
   `sessionController.create/prompt/list/resolveAgent`, `attachments.saveImages/readImage/
   saveFileStream/readFileStream/imageLimits`, `fileUploads.uploadStream/resolve`, and
   `defineDomain/domainTable` from `dsh-storage-domain`. All signatures still match.

Not re-done in this pass: the authenticated live delivery round trips of §7.2 and the GUI actions of
§7.3 (dialog, tab, editor) — CUA observation was available but system input was disabled, so
only the rendered button could be seen. Every item in §7.3 still stands. The 0.5.2 claim is "loads,
registers and answers on 0.3.0-rc.1, full suite green", not "re-delivered live on 0.3.0-rc.1".

<a id="8-deviations-from-planmd"></a>
## 8. Deviations from PLAN.md

| Plan | Here | Why |
|---|---|---|
| `client.js` hand-written in one file | `client.src.js` + `scripts/build-client.mjs` → `client.js` | The bundle is lazy-CJS and cannot import `lib/core.js` or read JSON. Generating it keeps one implementation of the date/clock/RRULE logic, with a test that fails on drift. |
| `dependencies: { zod: 4.6.6 }` | no dependency; the table's `valueSchema` is a plain `{ parse }` | The storage layer only calls `parse` (`dsh-storage-domain/src/index.ts:126`), and the package then installs with nothing to resolve. |
| Button reads `useInput(s => s.draft)` | reads `props.useInput(state => state)` | 0.1.0 read `props.input`, which `conversation.input.right` never passes — its `renderSlot` owner is `{}` (`InputBar.tsx:541`) and only `conversation.input.dock` carries `InputZone`. That left the button permanently disabled; 0.1.1 restores the documented hook. |
| Six routes with mixed HTTP status codes | all six answer `200` and carry `{ ok: false, error }` | Domain refusals are not transport failures, and the carrier owns `401`/`403`. |
| `test/core.test.mjs` only | `core`, `client` and `host` suites plus `test/support/host-smoke.mjs` | The Host half had no execution coverage otherwise, and the generated bundle needed a freshness gate. |
| `list` returns "pending + failed + sent in the last 24 h" | same, plus `sending` | A record mid-delivery should stay visible in the strip instead of vanishing for a moment. |
| `version: 2` domain, migrated in place on open | `version: 2` **plus** `compatibleVersions: [1]` | The backend refuses a bare version mismatch, so a plain bump would have made the three stored v1 records unreadable. The unit is backed up under `.backup/` before the first v2 run. |
| "Change workspace" = existing conversation only, if creation is unavailable | also `kind:'new'` (new conversation at send time) | `@Remote('create')` and `SessionCreateRequest.workspaceId` are both present in this build, so D1's preferred branch was buildable. |
| A `/targets` route serving its own workspace data | `/targets` exists, but a conversation title is reported only when the build exposes one | `SessionSummary` carries no title and the title plugin is optional; short ids are shown instead of invented names. |
| Editor uploads "files" through `/upload` | images still travel as base64 in `/update`; only non-image files stream through `/upload` | The image limits, the 40 px thumbnail path and the v1 dialog all speak base64 images; mixing both would have doubled that code. |
| Repeating rows listed with a count | listed read-only when `ctx.schedule.list()` reports session targets, hidden when the service is absent | The plugin never stored the task ids v1 created, so claiming ownership would be a lie; `/repeating` reports what the service says. |
| Success "shows a notice" (§4.2) | a scoped, self-clearing flash in the strip, no session notice | A notice pushed into the composer cannot be retracted, so it outlived the record it described. |
<a id="9-v2"></a>
## 9. The Scheduled tab (v2, 0.3.0)

v1 schedules *this* composer's message. v2 adds one place to see and edit **every** scheduled
message: a **Scheduled** sidebar tab over all conversations, a full editor (time, text, images,
files, destination), moves between conversations, delivery into a conversation that does not exist
yet, and read-only repeating rows that point at Automation tasks.

### 9.1 Platform facts checked for v2

| Fact | Evidence in the shipped build |
|---|---|
| A sidebar tab is two registrations sharing one id: keyed `main` + `sidebar.panellist` (id, order, label) | `dsh-client-ui-schedule/src/client/index.ts:218-246`; order 10 is Automation tasks, so this plugin takes 11 |
| `ctx.layout.selectPanel(id)` selects a registered `main` key and throws for an absent one | `dsh-client-ui-layout/README.md:36,63` |
| A plugin may create an ordinary conversation on the Host | `dsh-api-session-controller/src/index.ts:306-309` (`@Remote('create')`), request `types.ts:268-277` (`workspaceId?` exclusive with `cwd?`, `sessionId?`, `agentPreset?`), value `:280-285` |
| Verbatim file storage with no admission cap | `dsh-attachment/src/index.ts:231`; the local provider implements it at `dsh-attachment-local/src/index.ts:240-241`; "Files carry no admission limits: any byte content and length is accepted" at `dsh-attachment/src/index.ts:208-212`; input type `types.ts:64-71` |
| Attachment refs are durable and session-free | `dsh-attachment/src/types.ts:11-32` (image: id, mediaType, bytes, width, height, name) and `:39-46` (file: id = sha256 of the exact bytes, name, bytes) |
| A domain may bump its version **and** still open older stored records | `dsh-storage-domain/src/spec.ts:49-56` (`compatibleVersions`), validated `:111-117`, forwarded to the unit descriptor `:157-161`; the backend rejects a bare version mismatch at `index.ts:85-93`, so `version: 2` alone would have stranded the v1 file |
| Session summaries carry **no title** | `dsh-api-session-controller/src/types.ts:154-167`; the only title producer is the optional `dsh-session-title-all-prompts-llm` plugin (`dsh-experimental-session-titles-bundle/cordis.patch.yml`) |
| Workspaces and their sessions | `dsh-workspace/src/index.ts:308` (`list()`), `types.ts:69-99` (`id`, `path`, `title`, ordered `sessionIds`), `:360` (`archivedSessionIds`) |

### 9.2 Record v2 and the upgrade

```ts
interface ScheduledMessageRecordV2 {
  id: string
  target: { kind: 'session'; sessionId: string } | { kind: 'new'; cwd: string; workspaceId?: string; title?: string }
  sessionId?: string   // the created conversation for kind 'new', written before the prompt
  dueAt: string; timeZone: string; text: string
  images: ImageAttachmentRef[]; files: FileAttachmentRef[]
  createdAt: string; updatedAt: string
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled'
  sentAt?: string; late?: boolean; error?: string
}
```

- The domain is `version: 2` with `compatibleVersions: [1]`; `parseRecord` migrates a v1 record
  (`sessionId` only) to `target: {kind:'session'}` on the way in, so nothing is rewritten on disk and
  an older build still reads the file.
- `updatedAt` is the optimistic-concurrency token and strictly increases on every write
  (`nextUpdatedAt`), so two tabs cannot silently overwrite each other: the second save gets `conflict`.
- **Backup before the first v2 run.** The live unit was `~/.dsh/storages/dsh_scheduled_message.json`
  with descriptor `{"name":"dsh_scheduled_message","version":1}` and three settled v1 records
  (2096 bytes). It was copied — not moved — to `.backup/dsh_scheduled_message-v1-20261115-124303.json`
  before the new bundle was installed.

### 9.3 Routes

Fourteen, all under `/api/dsh-scheduled-message`, owner-only, all answering HTTP 200 with
`{ok:true,value}` or `{ok:false,error:{code,message}}` (only `/thumb` answers a real 404, because the
browser loads it as an image).

| Route | Method | Purpose |
|---|---|---|
| `/create`, `/list`, `/cancel`, `/reschedule`, `/send-now`, `/retry` | as v1 | the composer strip is unchanged; `/list` now selects by the *resolved* session, so a moved record leaves the old strip |
| `/list-all` | GET | every message the tab shows, `scope=all\|workspace&workspaceId=`, plus `finished` (what Clear history would delete); day grouping stays in the browser |
| `/get` | GET | one record for the editor, whatever its status |
| `/update` | POST | merge time/text/target/attachments under `expectedUpdatedAt`; `conflict`, `not-pending`, `empty`, `unknown-file` |
| `/upload` | POST | raw body → `ctx.attachments.saveFileStream` → `{fileId,name,bytes}`, staged 24 h / 200 files |
| `/thumb` | GET | one stored image's bytes, `cache-control: private, max-age=3600` |
| `/targets` | GET | workspaces with their non-archived conversations, newest first |
| `/repeating` | GET | session-targeted Automation tasks, read-only; `available:false` when the service is absent |
| `/clear-history` | POST | delete every settled record (accepted or cancelled) in the same `scope=all\|workspace&workspaceId=` the list is showing, and answer `{removed}`; waiting, crash-left, failed and repeat work is never touched |

Clear history deletes list entries, nothing else. `historyTargets` in `lib/core.js` selects only
`sent` and `cancelled` records, the handler deletes those ids under the delivery lock and no timer is
re-armed because a settled record never held one. A conversation keeps every message it already
received, an Automation task is a rule in another service, and a waiting, `sending` or failed record
keeps its row — so clearing the tab can neither cancel a delivery nor hide work that still needs
attention. The button follows the `finished` count `/list-all` reports, so it also appears for settled
entries the 24 h window keeps off the list — the rows a user most wants to clear. It asks through the
same blocking `alertdialog` the editor uses, reports the Host's own `removed` count, and clears only
the scope the filter is showing, so `scopeQuery` feeds both endpoints.

### 9.4 Delivery into a new conversation

`kind:'new'` calls `ctx.sessionController.create({workspaceId})` (or `{cwd}` when only a directory is
known), **persists the new `sessionId` and a fresh `updatedAt` before prompting**, and then delivers
with the same `requestId: 'dsm-' + id`. A crash between creating and prompting therefore leaves a
record that already names its conversation: the next attempt reuses it instead of opening a second
one, and the repeated request id is refused by the Session inbox.

### 9.5 Known limits

1. **Conversation names.** `SessionSummary` has no title, so `/targets` and `targetLabel` show a short
   session id unless a title projection is actually present. The tab never invents a name.
2. **"This workspace".** The control appears only when a conversation open in this page maps to a
   workspace through `/targets`; without that mapping the tab stays on All.
3. **Removing an attachment** drops the stored reference; the bytes follow DSH's own retention — this
   build has no attachment delete API.
4. **Repeating rows** are what `ctx.schedule.list()` reports for session targets. The plugin does not
   claim ownership (it does not remember the task ids v1 created), lists at most 50, and derives
   `enabled` from the task's `status`.
5. **Images in the editor** travel as base64 through `/update` under the provider's image limits; only
   non-image files use `/upload`.

### 9.6 Verification status for v2

All automated gates pass: 65 core tests, 29 client tests, the Host wrapper (329 assertions), the
static gates in `scripts/check.mjs`, and `test/support/host-smoke.mjs` (329 assertions, including a v1
record opening under the v2 schema, a `kind:'new'` delivery that creates exactly one session, and
`/clear-history` removing only settled rows in the selected scope).

Clear history was also checked against a real Host, not only a stand-in. A throwaway `web` profile
under a temporary `DSH_HOME` was booted with the built package, seeded with a copy of the live store
(12 settled rows) plus one waiting and one failed record. `GET /list-all` answered
`finished:12` with 6 rows listed, the served bundle carried the button class and its copy,
`POST /clear-history?scope=all` answered `{removed:12}`, the store afterwards held exactly the two
unfinished records, and the live profile's own data was never opened (its file mtime was unchanged).
Two deployment facts came out of that run and are worth remembering: the profile loads a *copy* of
the package, so a rebuild here is invisible until it is copied there, and the Host half registers its
routes at boot, so a page refresh alone serves the new bundle while the old routes keep answering
`404` until DSH is fully restarted. The tab now names that case instead of showing a generic error.

The tab was rendered in the live desktop GUI straight after the build: the sidebar entry, the page
and its day groups appeared. Opening a message then blanked the panel, and the cause was the
editor's first paint: with no record loaded yet there is no instant, and `describeDue` fell through
to `new Date(NaN).toISOString()`, which throws `RangeError: Invalid time value` inside a render and
takes the whole panel down. 0.3.1 fixes it at both levels — `describeDue` answers an empty string
for a non-finite instant (the fallback now has its own `try`), the editor formats a summary only
when it has one, and `test/client.test.mjs` renders the editor's first paint so it cannot come
back. A human look is still owed for the sheet/dialog/bottom-sheet layouts, the destination picker
against a real workspace list, and the phone layout on a real device.

### 9.7 Tests added for v2

- `test/core.test.mjs` — migration v1→v2 and its idempotence, `parseRecord` rejections, monotonic
  `updatedAt`, both target kinds, every validation code, `nothing-to-update`, day labels across a
  midnight boundary and a DST transition, group ordering, the 24 h sent window, pending counts, and
  the clear-history selection (settled rows of any age, never waiting, sending or failed ones).
- `test/client.test.mjs` — bundle freshness, dictionary parity and key coverage, both panel
  registrations, icon/badge, grouping and headings, card model, destinations, `buildUpdate`, the
  workspace→filter resolution and its scope URLs, repeating-group visibility, the bundled
  clear-history decision.
- `test/host.test.mjs` + `test/support/host-smoke.mjs` — `/list-all` order and scope, `/get`, `/update`
  happy path + `conflict` + `not-pending` + `unknown-file` + empty-after-removal, `/upload` staging and
  pruning, `/targets`, `/repeating` availability and filtering, `kind:'new'` delivery including the
  crash-after-creation cycle, and `/clear-history` deleting only the settled rows while a waiting
  message keeps its instant, a failed one keeps its Retry and a crash-left `sending` record survives.

<a id="10-auto-continue"></a>
## 10. Auto-continue if AI disconnects (0.6.0)

### 10.1 Product shape

One optional tick box in the create dialog and in the pending-record editor. Off is the absence of
the field. Ticked, a select offers `Once` (1, the default initial value), 2, 3 or 5 automatic
continuations; the Host also validates the same set. A record stores:

```js
autoContinue: {
  max: 1,                 // 1..10; manual "Continue once more" raises it by one, capped at 10
  attempts: 0,            // automatic continuations already reserved/sent
  state: 'armed',         // armed | waiting | sending | done | exhausted | stopped
  nextAttemptAt?: ISO,    // only while waiting
  failureCode?: string,   // last model failure code, when relevant
  detail?: string,        // clamped diagnostic (at most 500 chars)
}
```

The field is optional and additive; `DOMAIN_VERSION` stays 2 and old records need no migration. A
cancelled record drops the guard. Repeat + auto-continue is refused (`auto-continue-with-repeat`):
Automation owns repeating delivery, so this plugin cannot see or guard those turns.

The fixed prompt lives in `lib/core.js` as `CONTINUE_PROMPT`, is not localized and is sent verbatim
with `type: 'text'`. The UI shows it in full before the user ticks the box. The default is not user
editable in 0.6.0.

### 10.2 API evidence in installed DSH 0.3.0-rc.3

These are the shipped sources under `resources/app.asar`, package `dsh/node_modules/@deepseek-ai`:

- `dsh-llm/src/retry-policy.ts:15-26` — default normal retry policy: five retries, 500 ms initial,
  10 s maximum, 10 % jitter, eligible codes `EMPTY_RESPONSE`, `INVALID_TOOL_ARGUMENTS`, `RATE_LIMIT`,
  `SERVER`, `TIMEOUT`, `TRANSPORT`. A provider profile can change this or choose `always`; in
  `always` mode a request failure never ends the turn on its own, so this guard has nothing to act on.
- `dsh-llm-retry/src/index.ts:121-253` — the mounted `llm-retry` executor runs on the
  `agent/request-error` waterfall and re-runs the failed step in the same open turn. It does not add
  a user message. Its README says each retry is another billed provider request.
- `dsh-llm-deepseek/src/adapter.ts:70-93,151-190` and `src/translate.ts:180-192` — DeepSeek stream
  idle watchdog maps to `TIMEOUT`; transport failures map to `TRANSPORT`; a stream ending before
  `message_stop` maps to `STREAM_CLOSED`; an empty completion to `EMPTY_RESPONSE`. `translate.ts`
  throws `STREAM_CLOSED`, which is a retry choice but not in the default normal retry set.
- `dsh-llm-deepseek/src/transport.ts:34-54` — HTTP 5xx, `api_error`, `overloaded_error`, and an
  in-band error without a status classify as `SERVER`; auth/quota/rate/context/invalid get their
  own codes. `dsh-llm-deepseek/src/defaults.ts:6` — default stream idle timeout is 300,000 ms.
- `dsh-agent-loop/src/agent.ts:385-414` — a failed step reaches the turn catch and closes with
  `turn/end { reason: { kind: 'error', error: LlmFailure } }`; a normal finish closes `completed`;
  cancellation closes `aborted`. `dsh-session/src/types.ts:201-233` lists the durable reason union.
- `dsh-agent-loop/src/inbox.ts:201-206,310-315` — `agent/inbox/claimed` carries the `UserMessage`
  and the exact `turn` it was claimed for; `agent/inbox/discarded` fires when a queued prompt is
  removed. Both are dispatched through the agent event bus.
- `dsh-api-session-controller/src/index.ts:282-305` and `src/commands.ts:346-411` — a non-empty
  `prompt()` becomes `createUserMessage({ content, source })` with `source.kind = 'user'` and
  `rpcId = requestId`, then `agent.followup(message)` in `queue` mode. Empty content is the separate
  manual-retry path (`source.kind = 'retry'`). Acceptance means the prompt entered the inbox, not
  that a turn ran or succeeded.
- `dsh-api-session-controller/src/continuation.ts:9-49` — DSH already has a manual regeneration
  eligibility projection: after admitted human/empty-retry input, the last request step failed
  with one of seven codes, and the turn ended error. It sends no visible continuation text, so it
  is not the same feature.
- `dsh-session-auto-resume/README.md:12,51-53` — the optional official bundle continues only turns
  left open/interrupted by a Host restart, and forgets a turn that ended completed, failed, blocked
  or cancelled by the user. It does not cover a live turn whose provider retries were exhausted.

### 10.3 Host state machine

Detection is event-driven; there is no polling or provider connectivity probe.

1. `deliver()` creates the original watch before `prompt()` when the record has an `armed` guard.
   The watch is keyed by request id `dsm-<recordId>`, and later by `(sessionId, turn)` once
   `agent/inbox/claimed` names the turn. Clearing the toast/cancelling the record drops the watch.
2. `session/event` with `turn/end` finds the watch by `(sessionId, turn)`. Only a `kind:'error'`
   ending with code in `TRANSPORT`, `TIMEOUT`, `STREAM_CLOSED`, `SERVER` is a disconnect. All other
   errors — auth, quota, rate limit, invalid request, context overflow, unknown — are terminal for
   this guard (`stopped`). `completed` → `done`; `max-tokens`, `blocked`, `aborted`,
   `interrupted`, `forked` → `stopped`. No continuation is sent for those.
3. A disconnect with `attempts < max` writes `waiting` and `nextAttemptAt = now + delay(attempts)`.
   `AUTO_CONTINUE_DELAYS_MS = [15 s, 45 s, 2 min, 5 min, 10 min]`, the last value repeating for
   long manual budgets. With `attempts === max` it writes `exhausted`, with no timer; the record
   remains visible for **Continue once more** or **Turn off auto-continue**.
4. The one `ctx.timer.timeout` in `Scheduler` is armed for the earlier of the next pending delivery
   and the earliest `waiting` guard. `runDue()` delivers due scheduled messages, then processes due
   guards in order. `sendAutoContinue()` reserves the attempt and request id
   `dsm-auto-<recordId>-<attempt>` durably (`sending`, `attempts + 1`) before calling `prompt()`.
   A rejected prompt consumes the reserved attempt; it retries on the next backoff if budget
   remains, otherwise becomes `exhausted`, with the rejection detail shown.
5. A newer claimed user message, manual retry, DSH auto-resume continuation or goal continuation in
   the same conversation cancels other `waiting` guards there (`another message entered the
   conversation`). A removed queued original/continuation prompt cancels its own watch
   (`... removed from the queue`). While waiting, no prompt is queued, so cancellation costs no
   model turn.

`autoContinueUnresolved(record)` is true for a delivered (`sent`) record in `armed`, `waiting`,
`sending` or `exhausted`. Those records:

- always appear in `/list-all` and `/list` regardless of the 24 h Accepted window;
- are excluded from `historyTargets` / `/clear-history` and from age pruning;
- are grouped first under **Auto-continue** in the Scheduled tab;
- never count as `finished` history until `done` or `stopped`.

`POST /continue-more {id}` is accepted only for `exhausted`; it adds one to `max` (refused with
`auto-limit` at 10), keeps `attempts`, sets `waiting` with `nextAttemptAt = now`, and re-arms the
timer. `POST /auto-stop {id}` drops the watch and sets a delivered `armed`/`waiting`/`sending`/
`exhausted` guard to `stopped`; it does not cancel an already-running model turn. The client maps
`not-auto`, `not-exhausted`, `not-active`, `auto-limit`, `invalid-auto-continue` and
`auto-continue-with-repeat` to localized errors. The timed-message half owns 16 routes in total;
the separate follow-up routes in §11 live alongside them without changing these handlers.

### 10.4 Deliberate limits

- **Restart.** On the first open, `recoverInterruptedAuto()` parks a `sent` record left `armed`
  (prompt accepted, never claimed in this process) or `sending` as `stopped` with detail
  `interrupted by a host restart`. An in-memory `(sessionId, turn)` watch cannot be reconstructed
  safely from durable data alone, and guessing could double-send after DSH's own auto-resume. A
  `waiting` guard has no running turn: it keeps its durable `nextAttemptAt` and resumes through the
  timer. `pending`/`failed` deliveries keep their guard for their eventual prompt.
- **No literal disconnected flag.** `AgentStatus` is only `idle | running`; no provider connectivity
  state is exposed. Browser `offline` is unrelated to the Host agent. Classification uses the
  durable failure code, so a code such as `SERVER` or `TIMEOUT` may describe a brief outage or a
  service problem; the bounded budget and required opt-in cover that uncertainty.
- **Partial failed output is not replayed.** DSH records one `assistant/attempt` for a failed stream
  and does not surface its partial text as a model message. The continuation is a fresh normal turn
  with full retained history and completed tool results, which is why its prompt asks the model to
  review what is done and not repeat it.
- **UI refresh.** The client still has no interval polling. Returning focus/visibility, opening the
  tab, or acting refreshes `/list-all`; an unattended tab does not mirror each background state
  transition live.

### 10.5 Tests

`test/core.test.mjs` covers fixed copy/constants, create/update validation, schema normalization and
rejections, failure classification, backoff, retention/history exclusion and the first group.
`test/client.test.mjs` renders the shared `AutoContinueControl`, the Schedule dialog, the editor's
draft diff, card and strip attention buttons, all guard states and dictionary parity.
`test/support/host-smoke.mjs` drives the real Host module against an in-memory event bus: healthy
completion, exact prompt and request id, waiting timer, one-attempt exhaustion, extra attempt via
Continue once more, manual stop, auth termination, newer-input cancellation, removed queued prompt,
prompt rejection, aged visibility, history protection. These pass under the stubbed storage domain;
a live Desktop click-through and an authenticated real disconnect are still human checks.

<a id="11-followup-sessions"></a>
## 11. Follow-up sessions (post-0.6.0 working tree)

This section documents the delivered follow-up feature without changing the package version or the
timed-message domain. The source-verified Host facts that constrain it are in
[`FOLLOWUP-VERIFIED.md`](FOLLOWUP-VERIFIED.md).

### 11.1 Shape and persistence

- `lib/followup-host.js` is Host-only and dependency-free. `index.js` builds it inside the existing
  storage/controller/connection/attachments/fileUploads/timer scope, passes the pure core namespace,
  the follow-up domain spec, body reader and staged-upload resolver, registers eight routes and starts
  the observer. Its `dispose()` removes listeners, cancels timers, aborts observations/deliveries
  and closes its domain; the timed `Scheduler` is untouched.
- Domain `dsh_scheduled_message_followups`, version 1, table `followups`, is separate from the
  existing `dsh_scheduled_message` v2 `messages` table. Every read/write is normalized by
  `parseFollowupRecord` (durable attachment refs only, immutable IDs, status invariants, bounded
  error). `MAX_PENDING = 100` applies only to `waiting` + `firing`. Only `started` and `cancelled`
  are clearable or pruned after seven days; failed stays until resolved or dismissed.
- Routes under `/api/dsh-scheduled-message`: `GET /followups/sources` (optional exact `?sessionId=`),
  `POST /followups/create`, `POST /followups/update`, `GET /followups/list` (same
  `scope=all|workspace&workspaceId=` as the timed list, filtered by destination workspace),
  `GET /followups/thumb?id=&attachmentId=`, and `POST /followups/cancel`, `/retry`, `/dismiss`
  with `{id, updatedAt}`. Guarded conflicts include the actual fresh `error.current` row
  (`/followups/update` answers guard refusals with HTTP 409 and a missing row with 404; other
  follow-up routes keep their HTTP-200 envelopes).
  `POST /clear-history` keeps its old request/response exactly; `includeFollowups=true` explicitly
  opts into removing settled follow-ups in the same scope and returns `followupsRemoved` plus
  `followupsFailed` on partial failure.
- Shared pure helpers in `lib/core.js` cover create/edit validation, canonical SHA-256 submission
  digest, strict record parse/mint, guarded transitions, source eligibility/title/search/short-ID
  rules, history/clearable/prune predicates and attachment summaries. The browser bundle inlines
  the same core namespace.

### 11.2 Create and attachment flow

`validateFollowupCreate` requires a concrete source session ID, concrete destination workspace ID,
UUID submission ID and real IANA zone; text or at least one attachment suffices. The Host checks the
source against fresh Session summaries/archive/origin and the destination against workspace
membership. Concurrent/replayed saves are coalesced by `id` in memory before resolving attachments;
an existing row with the same digest is returned unchanged and conflicting reuse is refused. Staged
`fileIds` come from the existing session-independent `/upload` table and must still be live; images
are saved through `attachments.saveImages`. Only durable refs are stored. At delivery, text is
included if nonempty, images are re-read, and files are re-staged with `uploadStream` using the
**actual** destination session ID.

While a follow-up is `waiting`, `POST /followups/update` edits it in place: text, destination
workspace, newly added images/staged files and removals of existing refs (`removeAttachmentIds`
drops only refs; stored bytes remain). `validateFollowupEdit` normalizes the request and
`mergeFollowupEdit` validates the whole merged record, including the nonempty text-or-attachment
rule and image limits. The Host runs the edit in the same `serialize()` chain as claims, checks the
loaded `updatedAt` and `waiting` status, and commits with `guardedUpdate`; identity fields,
`submissionDigest`, timers, roots, waiting reasons, attempts and auto-open state are untouched.
Stale/non-waiting edits return the current row with 409 (`conflict` / `not-waiting`), and the
window after a claim conflict still reschedules the dirty root. The original create replay still
finds the record by its unchanged submission digest and returns that current edited record.
`GET /followups/thumb` serves stored image bytes only when the attachment id is in that
follow-up's `images`, with the same `private, max-age=3600` caching as the timed `/thumb`.
The client sends only changed fields and only new images as base64; waiting conflicts keep the
draft, adopt the returned version and need a deliberate second Save, while non-waiting conflicts
close and report that the row already changed.

### 11.3 Trigger: C1-C3 and the quiet window

One event-driven driver per watched root; signals only bump generation/cancel timers/coalesce a
check. No global polling. A shared `sessionQuery.observeSession` read is bounded and backwards from
`cursor + 1`; it ignores inherited history and non-append surface events. C1 requires the latest own
turn boundary to be `turn/end` with `reason.kind === 'completed'`, paired with its own
`turn/start`, and the turn's last appended assistant message to contain non-whitespace visible
`text` and not `interrupted`. Reasoning/tool blocks, earlier steps/turns, inherited text, synthetic
interrupted closers and replacements never count.

C2/C3 combine `sessionController.state` (`pendingInput`, `running`, `active`, `queue`) with exact
live Agents (`agents.get/list` + `subagents.rootOf`), live inboxes, `goals.get(agent)` and the
durable `inbox` projection for cold sources/reachable cold continuable children. Input requests
outrank generic activity. An armed active goal blocks between rounds. A service that is absent
means parent-only checks; a present but failing/unreadable branch is `unverified`, never quiet.
`waitForTreeWork(root)` runs outside all locks; `true` forces a fresh check. Cold revisions/cursors,
live `seq === cursor + 1`, exact Agent identity and changed membership must still match after every
await. Pending-input/unknown/armed-goal blocks use a cancellable per-root 2–30 s backoff because
silent clearance is not otherwise observable; real signals stop it.

Only after C1-C3 pass does an entry get a per-record quiet deadline `now + 3000 ms`. A second entry
neither resets nor inherits the first's deadline. Expiry triggers the full read again; generation
and live/cold facts are rechecked at the head of the follow-up write chain. Claim is one guarded
`waiting → firing` update (expected status + `updatedAt`), incrementing `attempts` and setting
`claimedAt`. Returning an existing firing row never wins. Ready entries for one root are claimed in
`createdAt`, then ID, order. Cancel uses the same guard; only waiting can cancel. No follow-up work
holds the timed-message `Scheduler.exclusive` lock.

### 11.4 Delivery, acceptance and recovery

1. A firing row without `newSessionId` reconciles the immutable proposal first: a verified blank
   already attached to the target workspace is adopted; an absent proposal is created with that
   proposal; an occupied/unexpected, changed-workspace or partial-attach session stops for Review.
   The returned actual ID is persisted before any prompt; if that write fails, nothing is prompted
   and the durable firing row is reconciled on reopen.
2. Before prompting (including on recovery) the Host searches the target's own suffix for
   `agent/inbox/spliced` insertions or `user/message` events whose `source.rpcId` equals
   `dsm-followup-<executionId>`. Existing acceptance marks `started` without another prompt, even if
   attachments are now missing. Copied history and text equality never count.
3. The target workspace/archive/membership and saved attachments are verified, content is rebuilt,
   and an acceptance listener is installed before `sessionController.prompt({sessionId, requestId,
   mode:'queue', content, clientTimeZone}, signal)`. Acceptance is recorded only for
   `{accepted:true}` or exact `rpcId` evidence; a repeated known request ID returns acceptance only
   in that target. Missing response, definite rejection and timeout are distinguished. If the
   optional `sessions.flush` is present it is asked to checkpoint the target after acceptance.
4. `started` is written only with `promptAcceptedAt` and an actual `newSessionId`; its UI means
   **message accepted**, not model completion. Definite pre-admission prompt rejection is safely
   retryable with the same execution/proposal/request IDs. Ambiguous ownership or unconfirmed
   delivery is failed for Review, never blind-resent. Dismiss deletes only a failed row. Started and
   cancelled rows never deliver again. Recovery is:
   `waiting` recheck from scratch; `firing` reconcile/create-or-verify the proposal or use only the
   stored actual target and same request ID; `failed` before claim Retry back to waiting and all gates;
   `failed` after claim only when Host reports `recoveryAction:'retry'`.

The honest guarantee is one winning claim per attempt and idempotent prompt admission in the same
surviving target log. Session creation, inbox acceptance and plugin writes are separate persistence
boundaries, so this is not global exactly-once creation or durable execution/task success. A crash
after creation but before saving a different returned ID can leave an unused blank.

### 11.5 Client, scoped page and guarded auto-open

The Scheduled page keeps every timed group and adds **+ Queue new session**, a compact active/failed
follow-up section above the day groups, destination-scoped counts and Clear history, and collapsed
**Recent follow-ups** for accepted/cancelled rows from the last 24 hours with **Open latest**.
Rows distinguish waiting reasons, firing, started (accepted), failed Retry/Review and cancelled.
Cancel is inline confirm; stale actions refresh to actual state. New acceptance shows a quiet
**Open** notice and never steals focus. Only a tab that queued the in-scope row and stayed visible,
focused and on the Scheduled panel with no dialog/draft/action may consume an in-memory intent and
open once when that row becomes started. Intent is dropped on blur/hide/navigation/scope change/edit/
failure/reconnect/unmount; no Host reveal endpoint or cross-tab intent exists. With no optional
`uiWorkspace`, Open becomes Copy session ID.

The dialog preselects only a uniquely retained non-blank main-view session validated by the Host.
Source selection uses the latest-five or exact-ID modes with loading/error+Retry/empty/no-match
states and stale-response protection. Text and attachments survive source/destination changes;
workspace follows the source until explicitly overridden; upload pending/failed/expired states
block partial submission. The bundle is generated from `client.src.js + lib/core.js + locale/*.json`;
both locales are complete. English/Chinese, light/dark, phone width, zoom and real screen-reader
passes that require a human/Desktop session are not claimed as executed here.

### 11.6 Tests and evidence

- `test/core.test.mjs`: existing 69 plus 25 follow-up tests (validation, digest, strict record,
  transitions, source rules, retention).
- `test/followup-host.test.mjs`: deterministic fake-clock Host smoke against the real `index.js`,
  covering passive source/title/filter/lookup and list failure, create replay/conflict/attachment-
  only/expiry, W−1/W boundaries and independent entry deadlines, completed/stopped/open/interrupted/
  inherited/replacement/empty/whitespace classification, later success, parked parent/child/cold
  inbox, approval silent clearance via backoff, armed goal/disarm, idle vs running vs unreadable
  subagent service, historical one-shot, accepted evidence vs lost response vs no evidence vs
  timeout, parent-only/unavailable profile, FIFO, destination-workspace scope, clear opt-in,
  returned-actual-ID persistence, reused blank, occupied proposal Review, archived target,
  pre-claim archive Retry, staged expiry, and reopen reconciliation from target `rpcId` evidence.
  Failure-injection coverage is in-process state injection; a real hard-crash profile is not claimed.
- `test/client.test.mjs`, `npm run build`, `npm run check`: see final handoff for exact counts.
- **Live desktop pass (executed after implementation):** the verified files were deployed into
  `~/.dsh/profiles/desktop/node_modules/dsh-scheduled-message` (old copy preserved under
  `.backup/desktop-plugin-before-followup-*`) and the plugin was reloaded via its enabled toggle.
  On the restarted Desktop, the Scheduled page showed **+ Queue new session**; the dialog
  preselected the unique current main-view session, expanded the source picker in place with
  published titles/workspaces/relative times, preserved the typed draft and explicit
  `default-workspace` override across a source change, and showed the already-answered timing hint.
  Submitting a completed source produced `Follow-up queued. Stay here to open it automatically.`,
  the active row with `Checking that work has finished…`, then **guarded auto-open** switched to
  the new conversation, which contained only the entered message and received the real model reply
  `follow-up live test ok`. Recent follow-ups then showed **New session · Message accepted** and
  manual **Open** returned to that same conversation without a second prompt. On-disk
  `dsh_scheduled_message_followups.json` recorded `started`, attempts 1, immutable actual/proposed
  ID, rpcId-derived acceptance time. A second entry watching the still-running test conversation
  stayed `Waiting for an answer`; **Cancel** expanded inline **Keep waiting** / **Cancel follow-up**,
  Keep waiting left it active, and confirmation wrote `cancelled` with attempts 0 and no claim.
  **Clear history** confirmed the explicit settled-follow-up wording, removed exactly 2 rows,
  displayed `Cleared 2 finished follow-ups`, and left zero follow-up rows; the created conversation
  remained. The test conversation remains in `default-workspace` as the intentional trace.
- Not manually exercised in this pass: dark theme, 320 px/phone keyboard, 200% zoom, actual screen
  reader announcements, attachments through the native file picker, two visible tabs, hard crash,
  and close-all-tabs background delivery. Those remain human checks.
- **Accent colour decision (user-requested):** filled accent controls (`.dsm-btn`, `.dsm-seg-on`)
  use the original `#F97316` with `#EA6A0C` hover and white labels in both colour schemes, restoring
  the pre-follow-up look. Darker adaptive accent values remain only on accent text, soft backgrounds
  and borders. This intentionally keeps the historical button contrast (white on `#F97316` is
  2.80:1; hover 3.20:1) instead of the 4.5:1 target for those filled buttons; the client test pin
  prevents the darker background tokens from returning accidentally.

## 12. Fresh destination resolution in the Schedule dialog

### 12.1 Defect and pre-fix diagnosis

The timed compose dialog resolved its destination from one module-level `targetCache` snapshot. The
cache was filled by the first successful `/targets` answer and never cleared, so a conversation
created later in the same renderer lifetime was absent forever. Worse, `destinationChoices` mapped
every non-ready answer — loading, a rejected request, an empty registry answer or a genuinely absent
session — to the same `unavailable` flag, and the dialog rendered the orange "workspace could not be
found" hint for all of them. `defaultChoice` was then easy to freeze on **This conversation**.

The live pre-fix pass in `plans/fix-new-conversation-unavailable/evidence/` found:

- an existing long-lived conversation (`Review new function without code edits`) and the task
  conversation `session-182ae387-2315-42c3-bed1-641fd44c16c0` both showed disabled **New
  conversation** plus the false hint when the page had been open longer than those sessions
  (`R1-existing-session-false-hint.png`, `R1-current-session-false-hint.png`);
- a brand-new conversation created without reloading, `session-8e033cc4-e449-4f2f-b5e8-e12dd7425585`
  ("R2 cache warm-up check"), showed the same false state (`R2-new-conversation-bug.png`), while
  `workspace.json` already listed it under workspace `752566b1-…` with the repo path;
- an immediate post-reload attempt was still grey (`R3-after-reload-still-false-hint.png`). A
  temporary response-only diagnostic in the installed bundle, removed before the fix, then showed a
  fresh successful `/targets` answer at 2026-12-23T04:20:47Z containing all five workspaces and all
  three checked ids (new, reported and current) under `dsh-scheduled-message`; after that reload the
  original client enabled **New conversation** (`R3-diagnostic-targets-response.png`).

**Diagnosis:** H1 (stale client cache) is the primary defect and is directly confirmed. H3-style
misreporting is also proven by the code path and is fixed for failures even though the instrumented
request did not fail. The one earlier grey post-reload observation was consistent with a transient
H2-like membership omission (the plan's verified `WorkspaceEntity.sessionIds` filter), but it was
not persistent in the instrumented answer; it is handled by the small Host hardening below.

### 12.2 Final fix

**Client (`client.src.js`, regenerated `client.js`).**

- `loadTargets(force, sessionId)` adds an optional targeted `?sessionId=…` lookup hint. A forced
  request always starts a distinct fetch (never joins an older in-flight one), carries a monotonic
  sequence, and only the newest started request may update `targetCache`. Non-forced callers keep
  their old cache/single-flight behaviour. Rejections and malformed answers set `targetCache.error`
  without replacing the last good snapshot or caching an empty success.
- Pure `targetsCheckState`, `destinationUiState` and `createDestinationMonitor` implement and expose
  the destination state machine. A monitor owns one forced attempt per start/session/retry, ignores
  stale generations, stops updating after unmount, keeps an explicit `session` or `new` pick sticky,
  and recomputes the auto-default from the latest fresh snapshot. Pending revalidation locks submit
  until coordinates are settled; an error leaves **This conversation** usable with **Retry**.
- `ScheduleDialog` mounts one monitor per session, starts it in an effect and reads snapshots through
  `useSyncExternalStore`. `ScheduleButton` no longer computes a destination from its own stale local
  state. The dialog renders **Checking destination…** while pending, a distinct
  **Couldn’t check this conversation’s workspace.** plus **Retry** for unavailability/fetch/parse
  errors, and the old `dialog.newUnavailable` copy only when a healthy, non-empty registry really does
  not contain the conversation. The New button's title exposes both refreshed workspace title and
  path. New locale keys `dialog.checkingDestination`, `dialog.targetsError` and
  `dialog.retryTargets` exist in both dictionaries; existing `dialog.newUnavailable` is unchanged.
- `destinationChoices` stays backward-compatible and now also returns `workspacePath`.

**Host (`index.js`).**

- `workspaceListing()` keeps registry failure distinct from an empty healthy registry. `/targets`
  still returns the same `workspaces` rows and fields, plus additive `registryAvailable` (`true` for
  a healthy list, `false` for missing/throwing/invalid registry).
- With `?sessionId=…`, `/targets` first reports `sessionResolution: "listed"` when already present.
  Otherwise it checks the live `sessions.get(id).header` and falls back to
  `sessionPersistence.list()` snapshots. A header whose verified `cwd` matches exactly one listed
  workspace path adds that session row to the response only. Archived, unknown, ambiguous,
  unavailable-lookup and already-listed cases fail closed with an additive `sessionResolution` code;
  no registry or persistence write occurs. Windows path comparison is slash-normalized and
  case-insensitive; other platforms stay case-sensitive.

**Verified installed-DSH facts used:** DSH 0.3.0-rc.4 `dsh-workspace` `WorkspaceEntity.sessionIds`
is a getter filtering the durable accounting through the startup/live `sessionPaths` and
`missingSessionPaths` maps; `dsh-session-store` exposes live sessions through `sessions.get/list()`
with each session's `header`; `sessionPersistence.list()` snapshots also carry `header`. The original
follow-up delivery, claiming and storage rules are untouched.

### 12.3 Verification and live evidence

- `npm run build`: passed, bundle regenerated.
- `npm test`: 94 core tests, 63 client tests, timed-message Host smoke with 449 assertions, and the
  deterministic follow-up Host smoke all passed (zero failures).
- `npm run check`: passed — fresh bundle `460253` bytes, 207 literal locale keys checked against 334
  complete keys in each dictionary.
- Client coverage now includes stale-cache refresh, fresh answer moving/removing a session, honest
  pending/error states and Retry, sticky picks across a late refresh and typing, no fetch loop,
  generation ordering across refresh/session switch/unmount, registry-empty distinctions, the
  existing happy path, actual fetch cache ordering, and a stateful `ScheduleDialog` wiring test.
- Host coverage adds healthy/empty/throwing/missing registry distinctions and targeted resolution
  for live, stored, already-listed, unknown, archived, ambiguous and unavailable cases.
- Live CUA pass (`plans/fix-new-conversation-unavailable/evidence/`):
  `T1-02-dialog-opening-check.png` → `T1-03-new-enabled-default.png` and reopened
  `T1-04-reopened-warm-dialog-settled.png` show checking then enabled/default New with
  `dsh-scheduled-message — C:\Users\fungk\Downloads\dsh-scheduled-message`;
  `T2-01-new-conversation-message-settled.png` shows the new post-deploy conversation
  (`session-1795f413-ae54-4b15-b238-d5e2b46904df`) with a real reply, and
  `T2-02-new-conversation-dialog-new-enabled.png` shows enabled/new-selected destination.
  `T3-01…` through `T3-04…` show a 12:50 PM **New conversation** schedule, confirmation, the new
  session `session-d53283e2-21c3-4d69-ab8e-9e578ca00e53` (title "Fresh scheduled delivery check")
  containing only the marker plus the model reply, and the newly created conversation's own dialog
  still enabled. On disk the row reached `sent` at 04:50:00Z, not late.
  `T4-01…` through `T4-03…` show explicit **This conversation** selected for 1:00 PM, confirmation,
  and the marker plus reply in the same existing session; the row reached `sent` at 05:00:00Z and
  workspace membership stayed at 51 sessions / 57 session directories, matching the pre-submit
  baseline. (T4 was rescheduled from 12:55 to 1:00 PM because its first dialog snapshot missed the
  30-second minimum lead; it still delivered in the same short real-time pass.)
  `T5-01…` through `T5-06…` cover reload with the dialog open, reopening on the same session
  (checking then settled enabled), a cross-workspace conversation in `default-workspace` resolving
  its own title/path, six rapid switches between it and the repo conversation with draft retained,
  and explicit **This conversation** remaining selected. `T5-07-narrow-window-dialog.png` is the
  minimum-width Desktop window (911 px; requested 760 px, OS clamped) showing the dialog fits and
  scrolls with **New conversation** enabled. `T6-01…`/`T6-02…` show the Scheduled page with the
  pending T4 row and the follow-up **Queue new session** dialog with source/title/path and destination
  intact; it was cancelled without creating a row. `cleanup-01-scheduled-accepted-history.png` shows
  zero waiting and accepted history only. Light theme was the live theme throughout. T7 (live
  `/targets` failure) was not forced against the running Host and remains covered by automated tests.
- Deployment backed up the installed plugin to
  `.backup/desktop-plugin-before-new-conversation-unavailable-20261223-123304`, copied the verified
  runtime files, and reloaded the plugin. The desktop plugin `package.json` still reports `0.6.0`.
  Accepted test rows are read-only in the UI; because **Clear history** would also remove two
  pre-existing user rows, it was not pressed. Earlier user rows and conversations were not deleted.

<a id="13-verified-on-dsh-030-rc5"></a>
## 13. Verified on DSH 0.3.0-rc.5 (0.0.1 testing build)

On 2026-12-24 the current repository build (HEAD `3f3c15d`, package version `0.0.1`) was checked
against the installed **DeepSeek Harness `0.3.0-rc.5`**. `dsh --version` reports `0.3.0-rc.5`, and
`resources/app/dsh/package.json` also carries `"version": "0.3.0-rc.5"`. No product code change was
needed for this pass. The check ran under a throwaway `DSH_HOME` with a fresh `web` profile; the
desktop profile and its stored messages were not modified.

### 13.1 Automated gates

- `npm test` passed: 97 core tests, 69 client tests, the timed-message Host smoke with 453
  assertions, and 6 follow-up Host tests.
- `npm run check` passed: committed `client.js` equals a fresh build; 208 literal locale keys were
  checked against 347 keys in each dictionary; the fresh bundle is 485,881 bytes.

### 13.2 Load, client and routes

- A physical copy of the package (not a symlink) was placed in the throwaway profile, declared in
  its dependencies and listed in `dsh.profile.bundles`. `dsh --profile web --dump-config` exited 0
  and printed the `dsh-scheduled-message` layer.
- `dsh --profile web --no-open --port 0` booted. The HTML boot payload listed
  `plugins/??dsh-scheduled-message/client.js&rev=…`; fetching it returned HTTP 200. The served
  bytes were `client.js` from this repository plus DSH's appended source-map comment and included
  this build's `followups/update` route and `followups.editTitle` copy.
- After the launch-token login, `GET /api/dsh-scheduled-message/list-all`, `/targets`, `/repeating`,
  `/followups/sources` and `/followups/list` each returned HTTP 200 with the documented
  `{ ok: true, value }` envelope.
- Headless Microsoft Edge rendered the booted UI. **Scheduled** appeared in the sidebar and opened
  the plugin page with **+ Queue new session**, **Clear history**, and the **ACCEPTED (1)** row for
  the delivery below, populated from the Host. Both isolated Host runs left stderr empty.

### 13.3 Timed delivery, restart and mutations

- `POST /create` stored a text-only message for `target: { kind: 'new', cwd: <temp workspace>,
  title: 'RC5 compatibility probe' }` at `dueAt: 2026-12-24T01:42:04.355Z`. It returned `pending`.
  The plugin's timer marked it `sent` at `2026-12-24T01:42:04.467Z` (112 ms after due),
  `late: false`, and persisted both the marker and the new
  `sessionId: session-633862c9-6da4-4250-841b-72295e25765d` in
  `storages/dsh_scheduled_message.json` (unit `dsh_scheduled_message`, version 2). That status
  means DSH accepted the prompt; the isolated profile had no model credentials, so this check did
  not wait for a model reply.
- A second record was saved at `dueAt: 2026-12-24T01:44:26.283Z`. The isolated Host was stopped
  before that instant and restarted after it, on a new port. At startup the record was delivered
  at `2026-12-24T01:44:41.255Z` with a new session id. The 14.972 s delay is below the plugin's
  one-minute `late` threshold, so it stored `late: false` as designed.
- On a pending record, `POST /update` changed the text and advanced `updatedAt`;
  `POST /reschedule` changed `dueAt`; `POST /cancel` moved it to `cancelled`. Creating with
  `repeat: 'daily'` against the delivered record's live session returned
  `{ kind: 'automation', taskId, rrule }` with `FREQ=DAILY`, and `GET /repeating` listed that task.

Not repeated in this pass: a model-backed reply, authenticated image/file upload delivery,
follow-up finishing and edit round trips against a live model, auto-continue after a real
provider disconnect, or native Desktop input. The automated suites cover those state machines
against their stand-ins; this pass establishes compatibility of the current Host and browser
halves with the installed 0.3.0-rc.5 runtime.

<a id="14-verified-on-dsh-040-rc1"></a>
## 14. Verified on DSH 0.4.0-rc.1 (0.7.2 patch release)

On 2026-12-28 the current build was checked against installed **DeepSeek Harness `0.4.0-rc.1`**.
`resources/app/dsh/package.json` reports `"version": "0.4.0-rc.1"`. Two defects appeared after
the runtime update; both were fixed with no product change left outstanding.

### 14.1 Renamed timer service (404 on all plugin routes)

- DSH `0.4.0-rc.1`'s `@deepseek-ai/cordis-plugin-timer` registers `std:timer` and mixes `timeout`
  onto Context; Cordis 4.3 throws `cannot get property "timer" without inject` on undeclared reads.
- `ctx.inject([... 'timer'])` in `index.js` never fired, so no `/api/dsh-scheduled-message/*`
  route registered. The browser got `404 not found` for `/list-all` and `/followups/list`, mapping
  to `error.generic` and `followups.error.generic` while the tab showed `0 messages waiting`.
- Fix: `lib/core.js` exports `timerOf(ctx)`, preferring legacy `ctx.timer`, then `ctx.timeout`,
  then a disposable `setTimeout` bound to `ctx.effect`; `index.js` dropped `'timer'` from its
  required injection and `lib/followup-host.js` uses `core.timerOf(ctx)`.
- Isolated real DSH `0.4.0-rc.1` web profile: all four probed routes returned `200 {"ok":true,...}`
  with empty stderr; `POST /create` with a 32 s lead moved `pending` → `sent` at due +94 ms and
  created the target session.

### 14.2 Orphaned `sending` row could not be deleted

- A plugin reload/toggle during an in-flight delivery left a record in `sending` with no live
  delivery promise; `/cancel` accepted only `pending` or `failed`, so Delete returned `not-pending`.
- Fix: `Scheduler.delivering` tracks active `deliver()` calls, and `/cancel` permits cancelling a
  `sending` record when it is not in that set. Isolated real Host confirmed `POST /cancel` on a
  stored orphan returned `ok:true` with `status:"cancelled"` and issued no prompt.

### 14.3 Gates and live Desktop check

- `npm run build`, `npm test` (99 core, 69 client, 455 Host assertions, 6 follow-up Host tests)
  and `npm run check` passed.
- Desktop plugin deployed and DSH restarted: the previously stuck row was delivered at startup
  (`status:"sent"`), the Scheduled tab showed `0 messages waiting`, `ACCEPTED (1)`, and no error
  notices. Isolated verification homes were removed; no commit or push was made in this run.

## 15. Re-verified on DSH 0.4.0-rc.2 (no code change)

On 2026-12-30 the same 0.7.2 build was checked against the installed **DeepSeek Harness
`0.4.0-rc.2`** after a DSH update. The only upgrade guide published for rc.2 concerns POSIX file
modes (`0644` for new text files); no API used by this plugin changed.

- `npm run check` passed; `npm test` passed (99 core, 69 client, timed-message Host smoke with
  455 assertions, 6 follow-up Host tests).
- Isolated real DSH `0.4.0-rc.2` web profile (temporary DSH_HOME, plugin installed as a profile
  bundle): `GET /list-all`, `/targets`, `/repeating`, `/followups/list` and `/followups/sources`
  all returned `200 {"ok":true,...}`. The served page preloaded `dsh-scheduled-message/client.js`,
  and that bundle returned 200 and contained the Scheduled UI and the follow-up edit keys.
- `POST /create` with a 36 s lead and a `kind:"new"` target moved `pending` → `sent` at the due
  instant and created the target session. Host stderr held only Node's SQLite experimental warning.
- Live Desktop on DSH `0.4.0-rc.2` (GUI `http://127.0.0.1:6407`): the sidebar shows **Scheduled**;
  opening it showed `0 messages waiting`, `Nothing scheduled` and `+ Queue new session` with no
  error notices. The composer showed the plugin's **Schedule** button (disabled, `Type a message
  first`) on an empty draft.
- The installed Desktop plugin copy had runtime files identical to the repo but stale
  `locale/*.json` (334 of 347 keys), `package.json`, README, docs and scripts. The full package was
  synced from the repo; runtime code did not change. Backup:
  `.backup/desktop-plugin-before-rc2-sync-20261230-121555`.
