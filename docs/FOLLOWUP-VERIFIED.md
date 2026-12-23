# Follow-up sessions — Mini 1 verification (Host signals & API facts)

**Build inspected:** installed DSH **0.3.0-rc.4**. The extracted, read-only copy used for this note is
`C:\Users\fungk\AppData\Local\Temp\dsh-asar-extract\@deepseek-ai` (21 packages, each
`package.json` version `0.3.0-rc.4`). Paths below are relative to that directory unless marked
**repo**.

**Evidence labels**

| Label | Meaning |
|---|---|
| **S** | **Source-verified**: read in the installed build's shipped `src/*.ts` (the implementation, not a guess from older docs). |
| **R** | **Runtime-tested in this session**: actually executed (`npm test`, a Node probe of the repo test stub). |
| **S-consumer** | Source-verified only through a consumer of the API because the owning package was not in the extracted set (noted explicitly). |

No throwaway DSH profile, Agent, scheduled task, or GUI action was started for this note. Therefore
every DSH API finding below is **S** unless it says **R**. Only the repo baseline and the storage
stub were executed. Line numbers are 1-based.

## Verdict table

| # | Item | Verdict | Kind | What later sessions can rely on | Fallback / condition |
|---|---|---|---|---|---|
| 1 | Passive log read via `sessionQuery.observeSession` | **verified** (minor wording caveats) | S | `observeSession(id, { signal, projectionMode: 'all' })` exists; live and cold; cursor is last included seq (`-1` empty), so the exclusive end is `cursor + 1`; `data.readEvents(from, toExclusive)` is half-open; dispose in `finally` | Treat `SESSION_QUERY_SESSION_NOT_FOUND` as absence only; other read failures are transient/unknown. No `sessionQuery` ⇒ disable follow-ups, keep timed scheduling. |
| 2 | C1 classification shapes | **verified**; fixture shapes pinned below | S | Only own (`seq >= inheritedEventCount`) appended `assistant/message` with non-whitespace `text` block, `interrupted !== true`, inside the latest own turn closed by `turn/end.reason.kind === 'completed'`; no later own `turn/start` | Any unknown reason/block/shape or unreadable tail ⇒ not eligible; recheck. Compaction payloads themselves were not inspected (package not extracted); classify via `surfaceOp`. |
| 3 | C2/C3 reads: `state`, live/durable inbox, tree | **verified** with one wire-view caveat | S | `state({sessionId}, signal)` = `{cursor, active, running, queue: …|null, pendingInput: …}`; live inbox on `agent.inbox.nextTurn/nextStep`; cold inbox on `observation.projections.values.inbox['next-turn'|'next-step']`; `waitForTreeWork(root)` returns a boolean "joined work, recheck root"; `listDescendants` rows carry diagnostics | `queue: null` = no live Agent, not empty. Wire `inbox` omits the internal `claim.pending/interrupted` (see decisions). Unreadable branch / missing projection ⇒ "can't verify", retry with backoff. |
| 4 | Goals | **verified**; disarm **is** observable in-process | S | `goals.get(agent)` exists, needs the exact live Agent, returns `GoalView` (`phase`, `activation`). Blocking predicate `phase === 'active' && activation === 'armed'` matches the shipped round driver | `goal/activation-changed` is process-local; never rely on it alone. Keep the 2–30 s recheck. |
| 5 | Signals list | **verified** (all exist and are observable at Host plugin scope) | S (+ existing repo listeners) | Exact event names, payloads, dispatch mode and root-attribution facts in §5 | `subagent/start|end` do not carry the root id; remember `runId`/`parentSessionId → root`; if ambiguous invalidate conservatively. |
| 6 | Storage + update guard | **verified**; stub differs from real store | S + R (stub only) | `table.update(id, fn)` runs `fn` at the domain write-chain slot, rejects missing key with `DomainError('missing-key')`, writes durably before memory/event; guarded transform must throw on a stale row or the caller must compare the returned row | Real `put/update` do **not** schema-validate; open-time validation only. At Mini 1's probe the repo stub returned `undefined` on missing key and lost records on reopen; a concurrent session has since been editing the stub (recheck the current file). |
| 7 | Prompt acceptance evidence | **verified** with durability caveat | S | `{accepted: true}` only after `agent.followup/steer` admitted the `UserMessage` with `source.rpcId === requestId`; durable evidence is own-suffix `agent/inbox/spliced` inserted messages or `user/message` with the same `rpcId`; repeated known `requestId` returns `{accepted: true}` for that target | Listener must be installed **before** calling `prompt` (idle targets emit insert/claim synchronously). `{accepted:true}` is not a crash-durability guarantee; flush if it must survive a hard crash; timeout alone is not success. |
| 8 | Client predicates | **verified** (layout via S-consumer only) | S | `sessions.list.getSnapshot().byId[id].retainedBy.mainView`; `sessions.retain(target, {source, …})`; `layout.panelInfo.getSnapshot().activePanelId`; this plugin's id is `'scheduled-messages'`; `uiWorkspace` is a `Service` with synchronous `openSession(id)` and is optional-injectable | If `uiWorkspace`/`layout` is absent, keep manual **Open**/Copy ID; never make it a mandatory dependency. |
| 9 | Session create identity | **verified**; retry hazard confirmed | S | `create({workspaceId, sessionId})` returns `{sessionId, agentPreset?}`; reuses only a reusable blank of that workspace; otherwise returns a **new minted** id (or throws for cwd/preset/ownership conflicts); attach is a separate step and its failure leaves a live session | A retry with an occupied non-reusable proposal silently mints another session. Reconcile before calling `create`; stop for review on ambiguous ownership/partial attach (plan §4.2 wording still holds). |

**No factual contradiction requiring an edit to `PLAN-followup-session.md` was found.** Clarifications
and implementation decisions that Mini 4/5 must not miss are collected under
**Errata / decisions needed** at the end. The master plan was not edited.

---

## 1. Passive log read — `sessionQuery.observeSession`

**Verdict: verified (source).** Exact API, signature, options, cursor, provenance fields, disposal.

Evidence:
- `dsh-session-query/src/index.ts:102-112,153-164` — `SessionQueryEngine` is the `sessionQuery`
  service (`static inject = ['sessions', 'sessionProjections']`); method:

  ```ts
  observeSession(
    sessionId: SessionId,
    options: SessionObservationOptions = {},
  ): Promise<SessionObservation>          // delegates to SessionObservationReader.read()
  ```

  `SessionObservationOptions = { signal?: AbortSignal; projectionMode?: 'all' | 'none' }`, default
  `'all'` (`observation.ts:55-60,110-114`). There is no other `projectionMode` value.
- `dsh-session-query/src/observation.ts:16-52` — `SessionObservation`:

  | Field | live (`source: 'live'`) | cold (`source: 'prepared'`) |
  |---|---|---|
  | `source` | `'live'` | `'prepared'` |
  | `header` | live `session.header` | loaded frozen header |
  | `inheritedEventCount` | `session.inheritedEventCount` (number) | `data.inheritedEventCount` |
  | `persistedEventCount` | **absent** | stored event count **before** in-memory interrupted-turn closers (`observation.ts:26-29,147,270`; `cold-read.ts:53-60`) |
  | `cursor` | `session.seq === 0 ? -1 : session.seq - 1` (`observation.ts:327`) | `entry.events.at(-1)?.seq ?? -1` (`observation.ts:273`); includes synthetic closers |
  | `revision` | **absent** | `SessionPersistenceRevision` from the `stat` that preceded the cold read (`observation.ts:72,149,274`) |
  | `projections` | `sessionProjections.getProjections(session)` at the cut, or omitted when `projectionMode: 'none'`/registry absent | `getProjections(entry.data)` similarly |
  | `data` | `session.readonlyView()` | cold read-only data opened by `sessionData.open(id, {mode:'read', signal})` |
  | `events` | deprecated lazy materialization of the full log; **do not use** | deprecated array (including synthetic closers) |
  | `retain()` / `[Symbol.dispose]()` | independent lease; safe/idempotent dispose | increments/decrements `entry.refs`; pins cached entry until all leases disposed |

  **Cursor meaning:** cursor is the **last included event seq** (inclusive), not the next index.
  `cursor + 1` equals `session.seq` / `data.seq` / exclusive end. For an empty log `cursor === -1`,
  so `cursor + 1 === 0`. This matches master plan §3.2.5. (The master plan's phrase "cursor + 1" is
  correct; `session.seq` is the next index.)
- **Reading events:** `dsh-session-data/src/data.ts:160-196` — `ReadonlySessionData.readEvents(fromSeq?:
  SessionLogOffset, toSeqExclusive?: SessionLogOffset): Promise<readonly SessionEvent[]>`; defaults
  `from = 0`, `toExclusive = seq`; half-open. Array live data resolves a frozen `slice`
  (`data-array.ts:80-97`). The slice clamps out-of-range arguments instead of throwing; the caller
  must keep `0 <= from <= toExclusive <= data.seq` (use `cursor + 1` as the end). `SESSION_QUERY_READ_WINDOW_MAX = 50`
  (`dsh-session-query/src/config.ts:6`; enforced in `src/index.ts:374-424`) limits
  `readEvent({before, after})`, **not** `data.readEvents` or the observation itself — choose your
  own bounded chunk size.
- Backwards tail pattern that matches the plan:

  ```js
  const obs = await sessionQuery.observeSession(id, { signal, projectionMode: 'all' })
  try {
    let end = obs.cursor + 1                      // exclusive, equals data.seq
    // for C1 ignore seq < obs.inheritedEventCount and stop once an own turn/start is found.
    while (end > obs.inheritedEventCount) {
      const from = Math.max(obs.inheritedEventCount, end - CHUNK)
      const chunk = await obs.data.readEvents(from, end)   // seqs [from, end)
      // inspect chunk backwards, then: end = from
      end = from
    }
  } finally {
    obs[Symbol.dispose]()                          // safe in finally on every path
  }
  ```
  `using obs = await …` is also used by the build itself (`commands.ts:250-266`; `history/controller.ts:169-197`).
- **Cold vs live resolution:** `observation.ts:110-171` first checks `ctx.sessions.get(id)` (live
  wins, never activates an Agent); else requires `sessionPersistence` (`stat`), then `sessionData`
  (`open(..., {mode:'read'})`), and re-checks for a Session attaching during the read (returns live).
  Cold observations are cached per id keyed by persistence instance identity + the `stat` revision;
  same revision reuses the opened data; the cache default is 5 unpinned entries
  (`config.ts:12`; `observation.ts:84-90,218-255`).
- **Disposal is required and safe:** every cold lease holds one ref; a pinned entry is never evicted
  (`observation.ts:248-255,257-291`). Not disposing leaks the pin/cache slot. Dispose is idempotent;
  calling `retain()` after dispose throws `session observation "<id>" is disposed`. For live
  observations dispose only flips the lease's local `disposed` flag (safe to call early).
- **Errors:** `SessionQueryError` code taxonomy `config.ts:29-46`. Not found is exactly
  `SESSION_QUERY_SESSION_NOT_FOUND` (`observation.ts:370-376`; also when there is no persistence
  service in the cold path). `SESSION_QUERY_ABORTED` on a signalled abort; `SESSION_QUERY_CORRUPT_SESSION`
  for stored corrupt data **or any client-visible projection failure** (`observation.ts:158-169,303-314`);
  `SESSION_QUERY_PERSISTENCE_FAILED` when cold data cannot be opened (including missing `sessionData`
  provider); `SESSION_QUERY_SOURCE_CONFLICT` if the stored header id disagrees. Only
  `SESSION_QUERY_SESSION_NOT_FOUND` supports "deleted/absent"; every other failure is "unknown".

**Fallback:** The plugin does not inject `sessionQuery` today (`repo index.js:1969` injects only
`storageDomain`). Wire follow-ups so the service is looked up optionally (`ctx.get('sessionQuery')`
or a nested `ctx.inject(['sessionQuery'], …)`); when missing, disable only follow-ups with a clear
message and leave timed scheduling/Repeat/Auto-continue working (master plan §6.1).

---

## 2. C1 classification — fixtures the classifier must match

**Verdict: verified.** The exact event vocabulary and required semantics are below; the fixture
atoms at the end are what Mini 4's classifier tests should consume.

### 2.1 Authoritative shapes (Session layer)

- `turn/start`: `{ type:'turn/start', seq, time, data:{ turn:number } }` (`dsh-session/src/types.ts:283-289`).
- `turn/end`: `{ type:'turn/end', seq, time, data:{ turn:number, reason:TurnEndReason } }` (`types.ts:290-298`).
  `TurnEndReason.kind` known values (`types.ts:201-230`): `completed`; `aborted` with
  `reason: {kind:'user'|'parent'|'hook'|'disposed'|'legacy'}`; `blocked`; `error` with structured
  `error`; `max-tokens`; `interrupted`; `forked`. The map is merge-extensible, so any unknown kind
  is **not** `completed`. The loop appends `turn/end` in a `finally` after its steps
  (`dsh-agent-loop/src/agent.ts:407-414`) and appends `turn/start` before claiming the first step
  (`agent.ts:314-330`). `turn/end.completed` means the loop finished the turn, not that the task
  succeeded (master plan §2 already says this).
- `assistant/message` (`types.ts:331-349`):

  ```jsonc
  { "type": "assistant/message", "seq": 7, "time": 1700000000000,
    "surfaceOp": "append",                       // or {"op":"replace","startSeq":s,"endSeq":e}
    "data": { "turn": 1, "step": 1,
      "message": { "id": "…", "role": "assistant",
        "source": { "kind": "model", "provider": "p", "model": "m" },
        "content": [ {"type":"text","text":"Done."} ] },
      "stream": [],                              // required by validation; exact wire stream not needed for C1
      "usage": { /* optional */ },
      "interrupted": true } }                    // optional; only `true` is allowed when present
  ```
  `interrupted: true` is appended by the live loop when cancellation settles a partially streamed
  assistant message (text/reasoning prefix preserved), lines `agent.ts:483-501`; normal completion
  appends `{surfaceOp:'append'}` with no `interrupted` field (`agent.ts:548-565`).
- **Message content blocks** (`dsh-llm/src/types.ts:68-119,144-157`): `text` (`{type:'text', text}`),
  `reasoning` (`{type:'reasoning', text}`), `image`, `file`, `tool-call` (`{id,name,arguments}`),
  plus developer-only tool blocks. **Visible answer text means at least one block with
  `type === 'text'` whose `text` has non-whitespace characters** (`text.trim().length > 0`).
  `reasoning` text does **not** count; `tool-call.arguments` does not count; an `assistant/attempt`
  (stream settlement with no surface message, `types.ts:350-355`) never counts. A message can have
  several text blocks; any non-whitespace one qualifies.
- **Surface placement:** `SurfaceOp` is `'append'` or `{op:'replace', startSeq, endSeq}`
  (`types.ts:452-478`; guards `dsh-session/src/surface.ts:50-106`). The latest appended message is
  found by `event.surfaceOp === 'append'` (string compare), not by "latest assistant/message event
  of any kind". `isAppendSurfaceEvent` / `isReplacementSurfaceEvent` are the shipped guards.
- **Replacement / compaction:** compaction writes surface replacement events and log-only
  `compaction/start`, `compaction/end`, `compaction/prune`, `compaction/summary` records;
  `image/offload` is a message-projection event (`dsh-session/src/known-event-types.ts:22-93`,
  especially 33-36,44,90-93; `surface.ts:22-47`). **Caveat:** the compaction package itself was not
  extracted, so exact payload fields of `compaction/*` were not inspected. C1 should classify a
  replacement purely by `surfaceOp` being a `replace` object (or any value other than `'append'`),
  and should ignore `compaction/*` / `image/offload` / `assistant/attempt` / step / tool / system /
  user events as final-answer candidates. A replacement `assistant/message` (if any producer writes
  one) must never become the final answer.
- **Inherited fork prefix:** `inheritedEventCount` = number of leading fork-inherited events; own
  events are `seq >= inheritedEventCount` (`dsh-session-data/src/data.ts:163-166`;
  `dsh-session/src/session.ts:43-44,109-114`). A fork child places `session/end-seed {inherited:true}`
  at its cut and may append synthetic closers after it with `turn/end.reason.kind === 'forked'`
  (`dsh-session/src/fork.ts:21-29`; `types.ts:223-229`). Do not treat inherited completed turns or
  marker/closers as this session's answer. `session/end-seed` is log-only.
- **Crash-interrupted tail:** when a stored log ends inside a turn, observation appends in-memory
  (not stored) synthetic closers: possibly synthetic error `tool/result`s, an open `step/end`, and
  `turn/end {turn, reason:{kind:'interrupted'}}` (`dsh-session/src/repair.ts:53-98`;
  `dsh-session-query/src/cold-read.ts:53-60`). Cold observation `cursor` includes those closers but
  `persistedEventCount` is the stored count before them (`observation.ts:26-29,146-154,269-274`).
  Live loop resume appends its own real `interrupted` closer via the same repair module. Reject both:
  `reason.kind !== 'completed'`, and for cold observations also reject a candidate `turn/end` with
  `seq >= persistedEventCount`.

### 2.2 Classifier algorithm (what Mini 4 should implement / test)

Inputs: `observation` pinned at one cut; `inherited = observation.inheritedEventCount`; read own
events via `observation.data.readEvents` backwards, bounded, `seq >= inherited`.

1. Scan own events backwards for the latest **turn boundary** (`turn/start` or `turn/end`). If there
   is none, C1 is false. If the latest boundary is a `turn/start`, the last turn is open ⇒ false.
2. The latest boundary must be `turn/end`. Let `turn = end.data.turn`. There must be a preceding own
   `turn/start` with `data.turn === turn` (match by turn number and order; do not pair with an
   inherited start). Any own `turn/start` after this `turn/end` ⇒ false (normally impossible if it is
   the latest boundary, but a later boundary check after reading more chunks must enforce it).
3. `end.data.reason?.kind === 'completed'` only. Reject `error`, `aborted`, `blocked`, `max-tokens`,
   `interrupted`, `forked`, any missing/unknown kind.
4. For a cold observation also treat a synthetic closer as rejected: if
   `persistedEventCount !== undefined && end.seq >= persistedEventCount` ⇒ false.
5. Among own events after that `turn/start` and before/equal `turn/end` with
   `type === 'assistant/message'`, `surfaceOp === 'append'`, `data.turn === turn`, take the one with
   the largest `seq` ("the turn's last appended assistant/message"). If none ⇒ false. (Replacement
   `assistant/message`s with a `replace` surfaceOp are skipped; so are `assistant/attempt`, user,
   tool, system, reasoning-only events.)
6. If that message's event has `data.interrupted === true` ⇒ false.
7. If `data.message.content` has no block `{type:'text', text:string}` with non-whitespace `text` ⇒
   false. Do not borrow an earlier step's message, the previous turn, tool output, reasoning text,
   an `assistant/attempt` stream, or inherited history.
8. C1 true only if all of the above hold for this exact observation cut. C2 and C3 are separate gates.

### 2.3 Fixture atoms (abridged; classifier input, not full replayable Session logs)

Full real logs add `request/header`, `request/context`, system/developer/runtime-context messages
and tool events. These atoms keep every field the classifier reads. `s(n)` is the seq; `t` is any
epoch ms. `AM` defaults `surfaceOp:'append'`, `stream:[]`, `source:{kind:'model',provider:'p',model:'m'}`,
`role:'assistant'`; `interrupted:true` is added only when stated.

```js
const TS = (s, turn) => ({ type:'turn/start', seq:s, time:s, data:{ turn } })
const TE = (s, turn, reason) => ({ type:'turn/end', seq:s, time:s, data:{ turn, reason } })
const SS = (s, turn, step) => ({ type:'step/start', seq:s, time:s, data:{ turn, step } })
const SE = (s, turn, step) => ({ type:'step/end', seq:s, time:s, data:{ turn, step } })
const UM = (s, text, source = { kind:'user' }) => ({
  type:'user/message', seq:s, time:s, surfaceOp:'append',
  data:{ id:'u'+s, role:'user', source, content:[{ type:'text', text }] } })
const textMsg = (content, extra = {}) => ({
  id:'a'+extra.seq, role:'assistant', source:{ kind:'model', provider:'p', model:'m' }, content })
const AM = (s, turn, step, content, opts = {}) => ({
  type:'assistant/message', seq:s, time:s, surfaceOp: opts.surfaceOp ?? 'append',
  data:{ turn, step, message:textMsg(content, {seq:s}), stream:[],
         ...(opts.interrupted ? { interrupted:true } : {}) } })
const T = (text) => ({ type:'text', text })
const R = (text) => ({ type:'reasoning', text })
const C = (id='c1') => ({ type:'tool-call', id, name:'bash', arguments:'{"command":"echo hi"}' })
const TR = (s, turn, step, callId='c1') => ({
  type:'tool/result', seq:s, time:s, surfaceOp:'append',
  data:{ turn, step, message:{ id:'tr'+s, role:'tool', source:{ kind:'tool', callId },
    toolCallId:callId, content:[{ type:'text', text:'hi' }], isError:false } } })
```

| Fixture | `inheritedEventCount` | Events in seq order (abridged) | Expected C1 |
|---|---:|---|---|
| **F1 completed-one-step** | 0 | `TS(0,1) UM(1,'Fix tests') SS(2,1,1) AM(3,1,1,[T('Done.')]) SE(4,1,1) TE(5,1,{kind:'completed'})` | **true**, answer text `Done.` at seq 3 |
| **F2 completed-after-failed-turn** | 0 | `TS(0,1) SS(1,1,1) AM(2,1,1,[R('thinking')]) TE(3,1,{kind:'error',error:{message:'x',code:'UNKNOWN'}}) TS(4,2) UM(5,'retry') SS(6,2,1) AM(7,2,1,[T('Recovered')]) SE(8,2,1) TE(9,2,{kind:'completed'})` | **true**, turn 2 message at seq 7 |
| **F3 tool-step-then-answer** | 0 | `TS(0,1) UM(1,'run') SS(2,1,1) AM(3,1,1,[T('Let me check.'),C()]) SE(4,1,1) TR(5,1,1) SS(6,1,2) AM(7,1,2,[T('All green.')]) SE(8,1,2) TE(9,1,{kind:'completed'})` | **true**, last appended message seq 7 |
| **F4 last-message-tool-only** | 0 | same as F3 but seq 7 content `[C('c2')]` (no text block) | **false** (do not borrow seq 3's progress text) |
| **F5 whitespace-only-text** | 0 | `TS(0,1) SS(1,1,1) AM(2,1,1,[T(' \n\t ')]) SE(3,1,1) TE(4,1,{kind:'completed'})` | **false** |
| **F6 whitespace-text-block-plus-real-text** | 0 | same as F5 but AM content `[T('  '),T('Answer'),T('\n')]` | **true** |
| **F7 reasoning-and-tool-call-only** | 0 | `TS(0,1) SS(1,1,1) AM(2,1,1,[R('private'),C()]) SE(3,1,1) TE(4,1,{kind:'completed'})` | **false** |
| **F8 interrupted-message-in-completed-turn** | 0 | `TS(0,1) SS(1,1,1) AM(2,1,1,[T('Partial answer')],{interrupted:true}) SE(3,1,1) TE(4,1,{kind:'completed'})` | **false** (marker rejects even though reason says completed) |
| **F9 non-completed reasons** | 0 | one closed turn 1 with appended `AM` text `'Looks fine'`, ending `TE(…,1,{kind})` for `kind` ∈ `aborted` (`{kind:'aborted',reason:{kind:'user'}}`), `error` (`{kind:'error',error:{message:'boom',code:'UNKNOWN'}}`), `blocked`, `max-tokens`, `interrupted`, `forked`, `{kind:'future-extension'}` | **false** for every kind; only `completed` passes |
| **F10 open-last-turn** | 0 | `TS(0,1) SS(1,1,1) AM(2,1,1,[T('Earlier answer')]) SE(3,1,1) TE(4,1,{kind:'completed'}) TS(5,2) UM(6,'new task') SS(7,2,1)` (no `TE` for turn 2) | **false** (must not borrow turn 1's completed answer) |
| **F11 inherited-completed-prefix-only** | 6 | `inheritedEventCount:6`; seqs `0..5` are a completed inherited turn ending with `AM` text + `TE(5,1,{kind:'completed'})`; seq `6` is `session/end-seed {inherited:true}`; nothing else | **false** (no own turn) |
| **F12 inherited-prefix-plus-forked-closers** | 4 | `inheritedEventCount:4`; seq `4` `session/end-seed {inherited:true}`; seq `5` `TE(5,1,{kind:'forked'})` (or step/end then forked closer); earlier inherited `AM` has text | **false** (closers are own-seq but `forked`; inherited answer ignored) |
| **F13 cold crash-tail synthetic closer** | 0 | stored events end `TS(0,1) UM(1,'x') SS(2,1,1) AM(3,1,1,[T('Half')])`; observation `persistedEventCount:4`, then synthetic `SE(4,1,1) TE(5,1,{kind:'interrupted'})`, `cursor:5` | **false** (interrupted + seq ≥ persistedEventCount) |
| **F14 replacement-assistant-only** | 0 | `TS(0,1) SS(1,1,1) AM(2,1,1,[T('Summary copy')],{surfaceOp:{op:'replace',startSeq:0,endSeq:1}}) SE(3,1,1) TE(4,1,{kind:'completed'})` (plus any `compaction/*` log-only events) | **false** (no appended answer) |
| **F15 appended-answer-then-replacement** | 0 | `TS(0,1) SS(1,1,1) AM(2,1,1,[T('Real answer')]) SE(3,1,1) TE(4,1,{kind:'completed'})` then (optional) a later replacement AM with text `'rewritten'` at seq > 4 with `surfaceOp:{op:'replace',…}` | **true**, answer from seq 2; replacement ignored |
| **F16 empty-or-only-requests-log** | 0 | `[ {type:'request/header',seq:0,…}, {type:'session/title',seq:1,…} ]` | **false** (no own turn boundary) |
| **F17 completed-turn-followed-by-splice-only** | 0 | F1 plus `{type:'agent/inbox/spliced',seq:6,time:…,data:{target:'next-turn',start:0,inserted:[UserMessage],…}}` and no newer `turn/start` | **true** on C1; C2/C3 still decide using agent/status/inbox. A later own `turn/start` would make C1 false. |
| **F18 later-reply-after-bad-turn** | 0 | `TS(0,1) AM(1,[T('partial')],{interrupted:true}) TE(2,1,{kind:'aborted',reason:{kind:'user'}}) TS(3,2) UM(4,'again') SS(5,2,1) AM(6,2,1,[T('Final')]) SE(7,2,1) TE(8,2,{kind:'completed'})` | **true**, turn 2 seq 6 |

Also test: `assistant/attempt` containing streamed text before a completed turn with no
`assistant/message` → **false**; `assistant/message` for a different `turn` number inside the
boundary scan is ignored; `text` field non-string → not visible text. The fixture atom builders are
intentionally **abridged**; if a later test writes them into a real `Session`, add the required
`request/header`/message validation fields.

---

## 3. C2 / C3 reads: passive state, inbox, children, goals read

**Verdict: verified**, with one cold-inbox wire-view caveat (see §3.4).

### 3.1 `sessionController.state(request, signal)`

- Public method: `SessionController.state(request: SessionStateRequest, signal: AbortSignal):
  Promise<SessionState>` (`dsh-api-session-controller/src/index.ts:383-392`) →
  `StateController.state` (`state/controller.ts:35-37`). Call:
  `await ctx.sessionController.state({ sessionId }, signal)`.
- `SessionState` (`dsh-api-session-controller/src/types.ts:532-554`):

  | Field | live Agent present | no live Agent (cold / disposed) |
  |---|---|---|
  | `cursor` | `agent.session.seq - 1` | `observation.cursor` (may include cold synthetic closers) |
  | `active` | `true` | `false` |
  | `running` | `agent.status === 'running'` | `false` |
  | `queue` | `SessionQueuedItem[]` from `agent.inbox.nextTurn` (`placement:'queued'`) + `agent.inbox.nextStep` (`placement:'steering'` for `source.kind==='user'`, else `'context'`); `rpcId` included only for `source.kind==='user' && 'rpcId' in source` (`state/controller.ts:210-220`) | **`null`** |
  | `pendingInput` | deduped kinds sampled from `ctx.typertGateway.getPendingRemoteEvents()` for `String(agentId) === sessionId`: event `'approval/request'` → `'approval'`, `'user-questions/request'` → `'question'`, anything else → `'other'` (`state/controller.ts:164-171`) | same gateway sample by session id (normally empty) |
  | (no field) | — | **`status` is NOT a field of `SessionState`**; live status is `agent.status` |

  `queue: null` means **unavailable**, not empty. `active:false` only says no live Agent. `cursor`
  on a live sample equals the observation `cursor` at that instant. `pendingInput` is a sample of
  *forwarded Remote request* state owned by the gateway, not derived from the log.
- `state` live branch requires `agent.session.header.cwd !== undefined`; otherwise it rejects as
  not found (`state/controller.ts:138`). The cold branch uses `historyController.usingObservation(
  {sessionId, projection:false}, signal, …)` (which calls `observeSession(id, {signal,
  projectionMode:'none'})`, `history/controller.ts:169-197`) and rejects not found if the header has
  no cwd. Missing session maps to a RemoteError `session/not-found` (via `history/controller.ts:173-187`).
- Also available (not required by the plan): `sessionController.observeState({sessionId}, signal)`
  (stream), `sessionController.wait({sessionId, timeoutMs?}, signal)`; `wait` stops on
  `pendingInput.length > 0` → `'input-required'`, `running` → wait, `!active` → `'idle'`. The
  `SessionState.pendingInput` doc explicitly says a pending change alone does not trigger
  `observeState` (`types.ts:549-553`) — another reason the plan's backoff recheck is needed.
- **Live Agent fields** (`dsh-agent/src/runtime-types.ts:130-136,190-204`):
  `agent.status: 'idle' | 'running'` (mirrors every `agent/status`; `idle` includes an active
  maintenance phase — `agent.ts:154-166,201-222`), `agent.inbox.nextTurn: readonly UserMessage[]`,
  `agent.inbox.nextStep: readonly UserMessage[]`, `agent.session`, `agent.id`.
  Live getters read the durable inbox projection (`inbox.ts:148-156`). Get live Agents with
  `ctx.get('agents').get(sessionId)` / `.list()` (service name `'agents'`; `dsh-agent/src/index.ts:648-658`).

### 3.2 Durable inbox projection (for cold sources and cold children)

- `inboxProjectionDefinition` (`dsh-agent-loop/src/inbox.ts:23-41,94-129`): raw state is
  `{ queues: {'next-turn': UserMessage[], 'next-step': UserMessage[]}, claim: { pending: UserMessage[], interrupted: UserMessage[] } }`
  with `stateVersion: 3`, `key: 'inbox'`; the **wire view** is only
  `{ 'next-turn': UserMessage[], 'next-step': UserMessage[] }` (`view: ({queues}) => …`, validated by
  `inboxProjectionSchema`).
- `observation.projections` is `{asOfSeq, values, meta, error?}` (`dsh-session-projection/src/index.ts:190-225`).
  For `projectionMode: 'all'` with the projection registry mounted, the durable queues are at
  `observation.projections.values.inbox['next-turn']` and `['next-step']` — **not** `.queues`.
  `asOfSeq` equals `cursor` (or `-1` empty). `values.inbox` is absent when the registry is absent,
  projectionMode is `'none'`, or a projection failure made `observeSession` throw.
- `observation.projections.error` may exist; `observeSession` with `'all'` already throws
  `SESSION_QUERY_CORRUPT_SESSION` if any client-visible projection fails (`observation.ts:158-169,303-314`).
  Treat missing `projections`/`values.inbox` as **unknown**, never empty.
- **Caveat — wire view hides `claim`:** the raw inbox state also holds `claim.pending` and
  `claim.interrupted` (messages removed from a queue for an unopened step, or left by an interrupted
  turn; `inbox.ts:61-86,101-118`). `projections.values.inbox` exposes only the queues. In a stored
  log that crashes after a `claim` splice but before `step/start`, the synthetic `interrupted` closer
  moves the claimed messages into `claim.interrupted` (`inbox.ts:108-112`); the wire inbox therefore
  shows both queues empty. On resume, `inbox.restoreInterrupted()` splices them back into `next-turn`
  before the Agent is announced (`agent-loop/src/index.ts:391-410`; `inbox.ts:164-180`). For a cold
  continuable child this can make the durable wire inbox look empty while it still holds an
  interrupted claim. C1 does not cover children. See **Errata / decisions needed** for an optional
  conservative check.
- `inbox.ts:61-86`: fold validates splices; without `outcome:'canceled'` a removal moves messages to
  `claim.pending`; at `step/start` `claim.pending` clears; at `turn/end`, `claim.interrupted` keeps
  pending only when reason is `interrupted`; an inherited `session/end-seed {inherited:true}` clears
  any inherited claim.

### 3.3 Subagents and live membership

All in `dsh-subagent`. Service name `subagents` (`src/index.ts:134-137,197-215`), optional.

| API | Signature / return | Verified semantics / caveats |
|---|---|---|
| `subagents.rootOf(caller)` | `(caller: Agent) => Agent` (`src/index.ts:307-309`; `manager.ts:524-537`) | Requires the exact live Agent in the registry; otherwise throws `SubagentError` (`UNAUTHORIZED`). Returns caller itself for an ordinary live root; returns the owning root for a resident child. Throws for a delegated child with no active runtime owner. Never call in a hook without `try/catch`. |
| `subagents.listDescendants(rootSessionId, signal?)` | `(SessionId, AbortSignal?) => Promise<SubagentDescendantListEntry[]>` (`src/index.ts:449-467`; `list-children.ts:17-25,83-148`) | Walks reachable parent catalogs (live or cached; cache miss observes Session via `observeSession`); does **not** load Agents. Entry is either `{kind:'child', id, parentId, depth, path?, activity, hasChildren, mode, label?, name?}` or `{kind:'diagnostic', id, parentId, depth, path?, reason:'corrupt'|'unsupported'|'unavailable'}`. `mode:'one-shot'`/`'continuable'`/`'external'` (or `'unknown'` → diagnostic `'unsupported'`); external children are leaves. **`activity` is only `sessions.get(id) === undefined ? 'inactive' : 'running'`** (`list-children.ts:138`) — it means "has a resident Session", not "executing". Root catalog read failure rejects; branch failures become diagnostics and stop only that branch. `subagentCatalog` projection excludes fork-inherited facts (`projection-types.ts:97-113`). |
| `subagents.waitForTreeWork(root)` | `(root: Agent) => Promise<boolean>` (`src/index.ts:361-369`; `manager.ts:268-304`) | If no manager or `rootOf(root) !== root`: `false`. Otherwise loops over in-flight materializations and resident children of this root: awaits local children `whenIdle()`, awaits external/closing children's `result`, awaits local children that are non-idle, or whose inbox has pending messages and no failure, or races `result` vs poke. **Idle resident children with parked inboxes are deliberately not awaited** (they stay resident and do not delay host completion). Returns `observed`: false when nothing needed joining (including idle resident children/inboxes or no children); true once any active local child or any wait was observed (even if it settled by return). A `true` means **"work was joined; recheck root"** (also implied by the headless host loop `dsh-headless/src/index.ts:409-420` which loops `whenIdle → idleSeq → waitForTreeWork → status/seq checks`). It does **not** check the root's own status or inbox. |
| `ctx.agents.list()` | `Agent[]` in registration order (`dsh-agent/src/index.ts:652-658`) | Exact live Agents; `.get(id)` returns exact instance. Combine with `rootOf` for live members; exact live children can be identified from `list()` + `rootOf`, then read `status`/`inbox`. Do not invent `running` counts from catalog `activity` or `capacityOf().running` (latter counts starting/resident/stopping slots, `dsh-subagent/src/index.ts:311-318`). |
| `goals.get(agent)` | see §4 | — |

**Cold continuable children:** for each `listDescendants` child row with `mode:'continuable'` and
no live Session (`activity:'inactive'`), call `observeSession(childId, { signal, projectionMode:
'all' })` and check durable `values.inbox` queues. `mode:'one-shot'` completed children don't block;
`external` rows are skipped for per-Agent checks (no local Agent/Session; see §3.4 decision about
whether a running external row should be treated as unverifiable while awaiting its `subagent/end`).

### 3.4 rpcId evidence (shared with §7)

| Location | Shape | Evidence kind |
|---|---|---|
| `session/event` where `event.type === 'agent/inbox/spliced'` | `event.data = {target:'next-turn'|'next-step', start, removedCount?, inserted: UserMessage[], outcome?:'canceled'}`; each inserted message has `message.source`; for SessionController prompts `source = {kind:'user'|'retry', rpcId: SessionRequestId, clientTimeZone?, principal?}` | durable, own suffix only |
| `session/event` where `event.type === 'user/message'` | event data **is** the `UserMessage`: `event.data.source.kind/rpcId/...` | durable, surface event with `surfaceOp` |
| live `agent/inbox/inserted` | `{agent, message}`; rpcId at `payload.message.source.rpcId` | process-local emit |
| live `agent/inbox/claimed` | `{agent, message, turn}`; rpcId at `payload.message.source.rpcId` | process-local emit |
| live `agent/inbox/discarded` | `{agent, message}`; rpcId at `payload.message.source.rpcId` | process-local emit |
| `sessionController.state().queue[i]` | `{id, placement, rpcId?, content}`; `rpcId` only when `source.kind === 'user'` (not `'retry'`) | sampled live inbox |

Source: `inbox.ts:43-58,201-207,280-317`; `commands.ts:389-400,424-437`; `state/controller.ts:210-220`;
`types.ts:323-334`. Only SessionController-style prompts carry `rpcId`; injected context, goal
rounds, subagent messages, approvals/replies have other `source.kind` values and no `rpcId` unless
their producer adds one.

---

## 4. Goals

**Verdict: verified.** `goals.get(agent)` exists; the plan's blocking predicate is exactly the
shipped round driver's drivable predicate; disarm is observable in-process via
`goal/activation-changed` (still keep a recheck).

- Service `goals` (`GoalService`, `dsh-goal/src/index.ts:56-60,236-283`; `static inject = ['agents',
  'sessionProjections']`). `get(agent: Agent): GoalView | undefined` (`index.ts:279-283`) calls
  `assertLive(agent)` first: if `ctx.agents.get(agent.id) !== agent` it throws `GoalError` code
  `GOAL_AGENT_NOT_LIVE` (`index.ts:471-476`). It returns `undefined` when no goal is current.
- `GoalView` (`dsh-goal/src/types.ts:44-99`): `{id, revision, objective, phase: 'active'|'paused'|'blocked'|'complete',
  blockedReason?, maxGoalRounds, roundsStarted, createdAt, updatedAt, activation: 'armed'|'disarmed'}`.
  `activation` is **process-local** (never persisted); the durable `goal` projection value
  (`projections.values.goal`) carries only `goal` snapshot + counters (`types.ts:101-116`), with no
  activation. So read `goals.get(agent)` on a live Agent, not a projection, to learn armedness.
- The round driver's own predicate: `goal !== undefined && goal.phase === 'active' && goal.activation
  === 'armed'` (`dsh-goal-round-driver/src/index.ts:99-108`). It calls `agent.followup(goalRoundMessage)`
  only after `readyToDrive` (active service, not stopping, exact live agent, `status === 'idle'`,
  no competing queued prompt) and a durability checkpoint (`ctx.sessions.flush`) and optional
  `waitForTreeWork` (`index.ts:145-221`). Hence an armed active goal can queue another round between
  samples before it appears in the inbox — blocking on `phase==='active' && activation==='armed'`
  even when inboxes look empty matches the implementation.
- **What emits on disarm/arm:**
  - `GoalService.setActivation(session, activation)` emits `goal/activation-changed` via `ctx.emit`
    whenever runtime activation actually changes (`index.ts:497-515`). Payload
    `{sessionId, goal?:{id, revision, activation}}`; `goal` is absent when no current goal (after
    clear) (`types.ts:74-87,140-148`).
  - Durable transitions `pause`, `complete`, `block`, `clear` set activation `disarmed`;
    `create`/`resume` set `armed` (`index.ts:306-450`). The `goal/change` session event appended in
    `commit()` synchronously drives the service's own `session/event` listener, which calls
    `setActivation(session, activation or 'disarmed')` (`index.ts:262-270,608-626`), so these
    disarm/arm edges emit `goal/activation-changed` as well. After the append, `commit()` emits
    `goal/changed` with `{agent, change:{operation, ref, goal?:GoalView}}` (`index.ts:620-625`;
    `domain.ts:84-116`).
  - `goals.disarm(agent)` only changes process-local activation and emits `goal/activation-changed`
    (no durable event). The round driver calls it on `agent/error`, on `max-tokens`, on `aborted`
    with cause `disposed`/no owned attempt, on driver unload, and on failed queueing
    (`dsh-goal-round-driver/src/index.ts:124-132,261-313,348-365,454-482`). On Agent creation,
    `GoalService` calls `setActivation(session,'disarmed')` (`index.ts:259-261`); this emits only if
    the same Session object's runtime state had been armed.
  - **Does not emit / not reliable:** a fresh process or cold read has no runtime activation at all
    until an Agent is created and `goals.get` is called; there is no durable "disarmed" event and no
    `goal/activation-changed` for a goal that was never armed in this process. Unloading/reloading
    producers (`goals.disarm` during teardown) may emit while this plugin's listener is also being
    torn down. `clear` emits `goal/activation-changed` without `goal`, plus `goal/changed` without
    `goal`. `edit` keeps the current activation and emits no activation-changed when unchanged.
- **Implication:** listening to `goal/activation-changed` (and/or `goal/changed`) is a useful extra
  signal, but the plan's fallback recheck (2–30 s capped backoff while blocked on goal/approval
  samples) remains required. The plan's "need not emit a signal" is conservative, not wrong.

---

## 5. Signals list — observable in the Host plugin `apply` scope

Existing repo precedent (**repo `index.js:1937-1953`**) registers `agent/inbox/claimed`,
`agent/inbox/discarded`, `session/event` using `scope.on(name, handler)` and stores the returned
disposer; that is how 0.6.0's Auto-continue observes turns. The declarations below are in
`@deepseek-ai/cordis` `Events` interface augmentations; a top-level Host listener receives events
whose carriers are child scopes (verified by existing use and declarations).

| Signal | Declaration / payload | Notes for follow-up invalidation |
|---|---|---|
| `session/created` | `(session: Session) => void`, `@mode emit`; `dsh-session/src/index.ts:40-52` | After store entry, before appends are enabled; thrown listener vetoes creation. Invalidate root if watched. |
| `session/disposed` | `(session: Session) => void`; `src/index.ts:53-61` | Once when announced Session leaves the store, including rollback. Check whether root lost its live Agent. |
| `session/event` | `(session: Session, event: SessionEvent) => void`; `src/index.ts:62-75` | Post-commit; `session.seq`/`surface` already include complete batch; batch members delivered in order; `session.currentBatchPublication` is the current member. Carries ALL durable signals below: `turn/start|end`, `assistant/message`, `agent/inbox/spliced`, `user/message`, `goal/change`, `approval/asked|decided`, `compaction/*`, title events. Existing listener signature matches. |
| `session/flush` | `(session: Session) => Promise<void>|void`; `src/index.ts:76-84` | Awaited parallel durability checkpoint; use `ctx.sessions.flush(session)`, not raw dispatch (`dsh-session/src/store.ts:62-75`). |
| `agent/created` | `{agent: Agent, source: 'startup'|'resume'|'clear'|'compact', signal?: AbortSignal}`; `dsh-agent/src/runtime-types.ts:275-291` | `@mode serial`, awaited before creation resolves. A throw fails creation. `agent.session` live. |
| `agent/disposed` | `{agent: Agent}`; `runtime-types.ts:292-300` | Emitted after driver quiescence/unwind, before session detachment. |
| `agent/status` | `{agent: Agent, status: 'idle'|'running'}`; `runtime-types.ts:301-310` | Fires on every transition (`agent.ts:154-166`). `running` begins at wake; `idle` when driver fully gone (includes maintenance). |
| `agent/inbox/inserted` | `{agent: Agent, message: UserMessage}`; `runtime-types.ts:311-318`; `inbox.ts:313-315` | Emitted synchronously after the `agent/inbox/spliced` append for each inserted message. |
| `agent/inbox/claimed` | `{agent: Agent, message: UserMessage, turn: number}`; `runtime-types.ts:319-329`; `inbox.ts:201-207` | Emitted per claimed message in `claim()`. Existing repo listener reads `payload.agent.session.id` and `message.source.rpcId`. |
| `agent/inbox/discarded` | `{agent: Agent, message: UserMessage}`; `runtime-types.ts:330-337`; `inbox.ts:310-312` | Emitted when removal is a cancellation (`discardRemoved` true, i.e. public splice cancels; claims don't). |
| `agent/error` | `{agent, turn, step, error}`; `runtime-types.ts:419-430` | Optional extra invalidation; a failed turn usually also appends `turn/end`. |
| `api-session/added` / `removed` / `status` / `activity` / `error` | `api-session/added(summary)`, `removed(sessionId)`, `status(sessionId, running)`, `activity(sessionId, updatedAt)`, `error(sessionId, message)`; `dsh-api-session-controller/src/types.ts:610-646`; emitted in `index.ts:156-178` | Convenience signals from Session Controller (already injected by this plugin). `api-session/status` and `api-session/removed` are cheap global invalidation hooks; `api-session/added` also fires when an Agent is created or disposed (availability changed), not only on `session/created`. Do not rely on them for durable per-session details. |
| `subagent/start` | `(info: SubagentRunInfo) => void`; `dsh-subagent/src/index.ts:152-161`; payload `types.ts:99-117`: `{runId, provider, parentSessionId, id, local}` | Emitted inside activation setup after residency/inbox listeners, before start returns (`manager.ts:1117-1119`). Carrier is keyed by the subagent tree root Agent (`lifecycle.ts:39-62`), but **payload has no root id**. `parentSessionId` is the durable direct creator, `id` is the child. |
| `subagent/end` | `(info: SubagentRunEndInfo) => void`; `index.ts:162-169`; payload adds `stopReason: 'completed'|'aborted'|'error'|'max-tokens'|'refusal'|string`, `lastAssistantMessage?: readonly ContentBlock[]` (`types.ts:119-132,213-227`) | Emitted as the sole end publication after child resident removal/release and parent notification, even if root was disposed (`manager.ts:1304-1318`). Pair by `runId`; map to root by remembered `runId`/`parentSessionId` links. |
| `workspace/session-archived` | `(request: {sessionId: SessionId}) => Promise<void>|void`; `@mode parallel`; `dsh-workspace/src/index.ts:175-183`; dispatched in `admitArchiveFollowUp` via `ctx.parallel('workspace/session-archived', {sessionId})` inside the registry write queue after durable archive (`index.ts:483-490,626-633`) | Only on a *newly* archived Session (repeat archive of already archived returns early without dispatch, `index.ts:468-475`). Listener failures are logged without undoing archive. `workspace/session-unarchiving` is dispatched **before** removal for unarchive and is not an "unarchived" after-signal (`index.ts:543-554`). |
| `workspace/session-unarchiving` | `(request: {sessionId}) => Promise<void>|void`; `index.ts:184-190` | Before durable removal from archive set; a rejection keeps the session archived. Optional extra invalidation only. |
| `workspace/session-stop` / `workspace/session-activity` | parallel stop / waterfall ask; `index.ts:145-174` | Not needed for follow-up invalidation; `session-activity` is asked before archive (would be wrong to register as a signal). |
| `goal/changed` | `{agent: Agent, change: GoalChanged}`; agent-scoped emit; `dsh-goal/src/domain.ts:105-116`; `index.ts:620-625` | After the durable `goal/change` commit; `change.operation` ∈ create/edit/pause/resume/complete/block/clear; `change.goal?: GoalView` (includes current `activation`), absent on clear. |
| `goal/activation-changed` | `{sessionId, goal?:{id, revision, activation}}`; root `ctx.emit`; `dsh-goal/src/types.ts:140-148`; `index.ts:497-515` | Process-local only; emitted on real activation edges in this process (see §4). Not durable/replayed. |
| `domain/changed` | `{domain, table, key, operation:'put'|'deleted', value?}`; `dsh-storage-domain/src/events.ts:33-47`; `domain.ts:271-285,395-412` | Post-durability write notification for the plugin's own follow-up domain (and any other open domain). Useful for cross-tab/other-Host-change invalidation only if needed; never fires for backend reopen/disk edits. |

**Durable inbox splices and goal changes** are both `session/event` members:
`agent/inbox/spliced` is in `KNOWN_SESSION_EVENT_TYPES` (`known-event-types.ts:25`) and
`goal/change` (`:42`). No separate host event exists for a durable splice (the live
`agent/inbox/inserted` is process-local).

**Root identification for subagent events after disposal:**
- `runInfo(activation)` sets `parentSessionId: activation.ancestors.at(-1)` = the **direct creator
  session**, not the tree root; `id = activation.childId`; `runId` identifies this residency epoch
  (`dsh-subagent/src/manager.ts:1129-1138`). `SubagentRunEndInfo` repeats them and adds outcome only.
- On `subagent/start`, if the parent `parentSessionId` is a live Agent, `rootOf(parent)` yields the
  root (it can also be the root itself). Record `runId → rootSessionId` and `childSessionId →
  rootSessionId` (and, for nested children, the child's own session id is the next event's
  `parentSessionId`). On `subagent/end`, first look up by `runId`; otherwise by the remembered
  `parentSessionId` link; if still unknown and the Agent is disposed, cannot call `rootOf` — invalidate
  conservatively (all watched candidates) rather than throwing. External children (`local:false`)
  still carry the direct creator `parentSessionId` and the spawning root's carrier; remember their
  mapping at start. `subagent/end` is emitted with `activation.root` (which may no longer be live),
  so the payload is the only attribution available after root disposal.
- `subagent/start|end` handlers are fire-and-forget contained dispatches; listener throw/rejection
  is logged and does not affect the run. Never await tree work inside a handler.

**Fallback:** if the `subagents` / `goals` service is absent, parent-only checks (no subagent
service means no local delegation to wait for; the plan says a failing service is not the same as
an absent one). For unknown/missing attribution, mark the candidate dirty and recheck; never throw
out of a listener.

---

## 6. Storage and update guard

**Verdict: verified (source)**; repo stub probed at runtime (**R**). Real store behavior differs from
the stub in important ways.

- `ctx.storageDomain.open(spec)` (`dsh-storage-domain/src/index.ts:103-174`) opens a domain declared
  with `defineDomain({name, version, compatibleVersions?, layout?, invalidRecords?, global?, tables})`
  and `domainTable(schema)` (`spec.ts:27-32,86-147`). Domain/table names must match
  `/^[a-z][a-z0-9_]*$/` (`dsh-storage/src/backend.ts:10`). `dsh_scheduled_message_followups` and
  `followups` both match. `open` rejects `DomainError('already-open')` if the same domain name is
  already reserved/open; the caller owns `domain.close()`.
- `domain.table(name)` returns a stable `KvTable` (`domain.ts:38-108`):
  `get(key)` sync from memory (`undefined` when absent), `entries()`/`keys()` snapshot iterators,
  `size`, `put(key, value): Promise<void>`, `delete(key): Promise<boolean>`, `deleteMany(keys):
  Promise<number>`, `update(key, fn): Promise<V>`. `table(name)` for an undeclared table throws.
- **`update(key, fn)` semantics** (`domain.ts:379-393`): it is enqueued on the **single per-domain
  write chain** (`enqueue`, `domain.ts:287-305`). At its queue slot:
  1. If the key is missing → rejects with `DomainError` code `'missing-key'` (no write).
  2. Calls `fn(current)` **synchronously** with the value current at this slot (never stale relative
     to earlier writes). A throw from `fn` rejects the job with no write.
  3. `await unit.putRecord(table, key, next)` — **durability first**; a backend rejection leaves
     memory unchanged. `KvUnit.putRecord` resolves after durability (`dsh-storage/src/backend.ts:96-105`).
  4. Sets memory to `next`, emits `domain/changed` (`operation:'put'`), returns `next`.
  Concurrent `update` calls for the same domain are totally ordered. The second caller's `fn` sees
  the first caller's returned record. Therefore a guarded `waiting → firing` transform is race-safe
  if `fn` checks `current.status === 'waiting' && current.updatedAt === expectedUpdatedAt` and
  **throws** (or otherwise signals stale) when not; the loser must not report a win. If the loser's
  `fn` just returns `current` unchanged, the table still calls `putRecord(current)`, emits a change
  event, and resolves with that row — so compare the returned row to the expected transition (or
  throw inside `fn`). `put` is also queued on the same chain, so a `put` and `update` never
  interleave.
- **Durability:** `put`/`update`/`delete`/`deleteMany` resolve only after the backend write resolves
  (or are queued behind it); synchronous reads stay in memory. `KvUnit` says resolved writes are
  durable, but for single-layout `deleteRecords` a directory-fsync failure can arrive after the
  atomic replacement (documented at `dsh-storage/src/backend.ts:118-132`). Storage `domain.changed`
  is post-durable. This is a separate durability boundary from Session event persistence (§7).
- **Schema validation:** the real domain layer runs the table `valueSchema.parse(raw)` **only when
  loading stored records on `open`** (`storage-domain/src/index.ts:119-143`), and throws
  `DomainError('invalid-record')` (with `detail:{table,key}`) unless the spec opts into
  `'backup-and-skip'`. **`put` and `update` do not call any schema parse** in the domain layer
  (`domain.ts:344-350,379-393`). The follow-up record validator must run in the plugin on every
  write and every read; do not rely on the domain to reject bad rows on write. A bad row written by
  this plugin would make the next `open` reject (taking the follow-up domain unusable until
  repaired) unless `'backup-and-skip'` is chosen; plan says default authoritative behavior.
- **Close/error behavior:** `close()` sets disposing, rejects new writes with `DomainError('closed')`,
  drains already-queued writes (events still emit), closes the unit, then reads throw `'closed'`
  (`domain.ts:251-264,287-313`). Repeated `close()` shares one teardown. A backend `unknown-state`
  failure quarantines the domain: reads/writes reject that error (`domain.ts:291-299`).
  On a failed `open`, the facility closes the unit and releases the name (`index.ts:164-173`).
- **Repo stub differences** (`repo test/support/storage-domain-stub.mjs`, probed **R** at Mini 1
  session start; the file is being changed by a concurrent session — recheck it):
  - At probe time, `update` on a missing key returned `undefined` (no throw) — the real store rejects
    `DomainError('missing-key')`.
  - Stub `update` calls `schema.parse` on current and next; real `update` does not validate at all.
  - At probe time, stub `open` created a new `Map` per call/table; closing and reopening lost all
    records. Real store loads persisted records on `open` and validates them there.
  - Stub `put`/`update` call `schema.parse` on write (which is why current repo tests rely on
    `parseRecord` rejecting bad records); real writes only fail at the backend/JSON level, not the
    domain schema. Keep explicit plugin-side validation on writes regardless.
  - Stub `delete` returns boolean; `deleteMany` counts; both comparable.
  - Runtime probe output (temp script, deleted afterwards; old stub revision):
    `{"missingReturns":"undefined","putValidationError":"bad record","first":"firing","second":"firing"}`
    then reopened records `0`.
  - **End-of-session note:** the working tree now shows concurrent edits to
    `test/support/storage-domain-stub.mjs` adding backing persistence across `open` and throwing an
    error with `code='missing-key'` on missing-key updates. Those two gaps may already be addressed
    by that other session; the schema-on-write difference remains (stub validates, real does not).

**Guard recipe (for Mini 5):**

```js
await table.update(id, current => {
  if (current.status !== 'waiting' || current.updatedAt !== expectedUpdatedAt) {
    throw staleClaimError                  // inside fn rejects the job, no backend write
  }
  return nextRecord({ ...current, status: 'firing', claimedAt: nowIso,
                      attempts: current.attempts + 1, updatedAt: nextUpdatedAt(...) })
})
```

Catch a stale-marker error as "lost the race"; if instead you return `current`, inspect the
resolved row (`row.status !== 'firing'` or `row.updatedAt !== expected`) and do not proceed. A
returned existing `firing` row does **not** win a claim.

---

## 7. Prompt acceptance evidence

**Verdict: verified (source).** `prompt` exists with the exact signature; evidence is the target
log's own `agent/inbox/spliced` insertion and/or `user/message` carrying `source.rpcId ===
requestId`; listeners must be attached before the call for fast/idle targets; repeated known
`requestId` returns acceptance for that target; crash durability is not guaranteed by
`{accepted: true}` alone.

- Public method (`dsh-api-session-controller/src/index.ts:275-306`):

  ```ts
  prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue>
  // request = { requestId, sessionId, mode:'queue'|'steer', content: PromptContentPart[], clientTimeZone? }
  // returns { accepted: true }
  ```
  `signal.throwIfAborted()` first; validates non-empty content has non-whitespace text or an
  attachment (`hasPromptContent`, `commands.ts:66-68`; `index.ts:284-286`); validates `clientTimeZone`
  via `canonicalClientTimeZone` — `'UTC'` or a valid IANA zone (`index.ts:287-296`), else
  `session/invalid-time-zone`; builds source
  `{kind: content.length === 0 ? 'retry' : 'user', rpcId: request.requestId, clientTimeZone?,
  principal?}` (`index.ts:298-304`); delegates to `commands.prompt(request, source)`.
- `SessionCommandController.prompt` (`commands.ts:346-414`):
  1. `const agent = await this.resolveAgent(request.sessionId)` — **activates/resumes a cold target**
     (`ApiSessionAgentController.resolve`, `agent.ts:165-211`). `prompt` is deliberately allowed to
     load the target; passive reads must not use this.
  2. `if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }` — early
     idempotent replay.
  3. Empty content is handled inside `agent.runMaintenance`: it only calls `agent.followup(
     createUserMessage({content:[], source}))` when eligible for generation continuation (queue mode,
     a failed ending exists, no pending user input); otherwise it throws `session/agent-busy`. Not
     our follow-up case (follow-up content is non-empty).
  4. Non-empty: `resolvePromptFileReceipts` against `ctx.fileUploads.resolve(agent, receiptId)`,
     optional image model check, `ctx.attachments.admitPromptContent(admission.content)`, re-check
     `hasPromptRequest`, create `UserMessage` with `source`, verify exact live agent, then
     `agent.followup(message)` for `mode:'queue'` (or `agent.steer` for `'steer'`), commit upload
     binding, return `{accepted: true}`. Exceptions after acceptance are caught: if `hasPromptRequest`
     then returns true it returns accepted, else maps to RemoteError
     (`session/agent-busy` / `session/attachment-invalid`).
- **What becomes observable:** `agent.followup(message)` → `agent.send(message, 'next-turn', true)`
  → `inbox.splice('next-turn', Infinity, 0, [message])` → `ReactLoopInbox.mutate` appends durable
  `{type:'agent/inbox/spliced', data:{target:'next-turn', start, inserted:[message], removedCount?}}`
  via `session.append` and emits `agent/inbox/inserted {agent, message}` (`agent.ts:168-187`;
  `inbox.ts:280-317`). If the Agent was idle, `wakeDriver` synchronously sets status `running`
  (emits `agent/status`), then calls `kick()` synchronously up to its first `await`: `turn()`
  appends `turn/start`, `preStep` calls `inbox.claim('next-turn', turn)` which appends the claim
  splice, emits `agent/inbox/claimed {agent, message, turn}`, and returns the message for the step
  (`agent.ts:232-254,314-335,286-312`; `inbox.ts:201-207`). The later `user/message` event is
  appended in `step()` after async prompt assembly (`agent.ts:442-459`). **All of the synchronous
  insertion/claim emissions happen inside the `prompt()` call stack before it returns**, so a
  listener registered only after `await prompt(...)` can miss them for a fast/idle target.
  Durable log evidence remains: `agent/inbox/spliced` `data.inserted[]` with `source.rpcId`, and
  the later `user/message` event's `data.source.rpcId`. For our non-empty prompts `source.kind ===
  'user'` and `source.rpcId === requestId`. Empty-generation prompts use `kind:'retry'`; both carry
  rpcId.
- **Correct listener timing:** register a persistent `scope.on('agent/inbox/inserted', …)`,
  `scope.on('agent/inbox/claimed', …)` (and optionally `agent/inbox/discarded` / `session/event`)
  dispatcher when the Host initializes / before starting delivery, keyed by `requestId →
  pendingAcceptance`. Set the pending watch first, then call `sessionController.prompt(...)`; do
  not attach listeners after an await inside `prompt`. The existing repo Scheduler's persistent
  `byRequest`/`byTurn` maps and its `listen('agent/inbox/claimed', …)` at apply time
  (**repo `index.js:417-467,1937-1953`**) are the pattern to reuse. A listener catch must not throw
  (agent dispatch logs and contains it, but throwing inside `prompt`'s synchronous call stack could
  surface differently) — just record evidence.
- **Same evidence after restart:** `sessionController.prompt`'s own recovery rule is
  `hasPromptRequest(session, requestId)` (`commands.ts:416-440`): scan `session.snapshotEvents()`
  from its receipt offset (first call from 0); for each `agent/inbox/spliced` take
  `event.data.inserted`, for `user/message` take `[event.data]`; de-dupe by `message.id`; **skip if
  `event.seq < session.inheritedEventCount`**; accept only `source.kind` `'user'` or `'retry'` with
  `'rpcId' in source`; add `source.rpcId`. Mirror this with `observeSession(newSessionId, {signal,
  projectionMode:'none'})` and `data.readEvents` over the target's own suffix — it reads the cold
  log without activating an Agent. Count only the target's own events; never copied inherited
  history, metadata, or text equality. A target created by this plugin is new (usually empty
  inherited prefix), but the rule should still skip `seq < inheritedEventCount`.
- **Repeated `requestId`:** For the same target (live or after resume) with prior evidence,
  `prompt` returns `{accepted: true}` before inserting anything else. It does **not** compare
  content or mode; a reused requestId with different content is still treated as already accepted.
  Reuse is target-scoped only (`hasPromptRequest` looks only at that session's log); the same
  requestId sent to a different session is not deduped there (our design must tie `requestId` to
  `executionId` immutably and never prompt another target). The receipt cache is per exact live
  Session object (`WeakMap`), but on a fresh process the first call scans from offset 0, so it
  recovers from the persisted log. If the evidence was never persisted (crash before flush), a
  retry sees no evidence and inserts again — idempotency relies on the log retaining the first
  acceptance.
- **Hard-crash durability:** `Session.append` is synchronous in memory, and for a store-owned
  Session in `attachSession` the persistence listeners buffer writes asynchronously; the hot path
  never blocks on I/O (`dsh-session/src/session.ts:131-174` JSDoc). The loop does not await a flush
  at turn boundaries; `dsh-session-checkpoint-policy` owns per-request durability checkpoints, and
  callers that read storage after idle must flush themselves (`types.ts:290-298`). That policy
  package was not extracted here, so its exact crash window was not inspected. `ctx.sessions.flush(session)`
  (`dsh-session/src/store.ts:62-75`) dispatches the awaited `session/flush` event through the store:
  resolves `true` iff at least one durability listener participated, throws the first listener
  failure after all settle. Headless uses `await sessions.flush(agent.session)` after work
  (`dsh-headless/src/index.ts:420`); subagent manager does best-effort flush before closing
  (`manager.ts:1347-1356`). **Conclusion:** `{accepted: true}` proves in-memory admission and a
  synchronous committed log event in the live Session; it does **not** guarantee those bytes are on
  disk before a hard crash. To make `promptAcceptedAt` crash-durable, after conclusive evidence call
  `await ctx.get('sessions').flush(agent.session)` (check `true`; `false` means no durability
  listener ran) before recording `started`, or keep the plan's honest wording: recovery must first
  look for the request's evidence and retry only with the same requestId on the same verified
  target; a timeout or missing response alone is not success.
- **No content logging:** error mapping includes `reason: String(error)` / Llm failure strings;
  diagnostics must bound and avoid message body (plan §4.2.3 already says this).

**Fallback:** if the listener misses insertion because of an unforeseen race, check the target log
via `observeSession(newSessionId, {projectionMode:'none'})` and the own-suffix rule above before
classifying a missing response as failure. If the target is no longer readable or evidence is
ambiguous after a crash, record a recoverable failure and offer Review; do not blind-resend or
redirect to a different chat.

---

## 8. Client predicates for later

**Verdict: verified**, with `ui-layout` verified only through its consumers (**S-consumer**).

- **`sessions.list.getSnapshot().byId[id].retainedBy.mainView`** —
  `sessions` is the Client Session Controller service (`ISessions`, `dsh-api-session-controller/src/client/contract/sessions.ts:66-190`).
  `sessions.list` is `ObservableSnapshot<SessionListState>`; snapshot is
  `{ids, byId, phase, projectionsBySession}`; `byId[id]` is `SessionSummary` with
  `id, title?, displayTitle, cwd?, parentId?, origin?, formatStatus?, running, retainedBy, blank,
  updatedAt, projectionValues?` (`client/sessions/service.ts:28-71`). `retainedBy` is
  `Readonly<Partial<Record<SessionReferenceSource, number>>>` containing only positive counts.
  Consumers read it exactly as `(row.retainedBy.mainView ?? 0) > 0`
  (`dsh-client-ui-workspace/src/client/shortcuts.ts:67-69`; `tree.ts:42-47`; `recent-views.ts:120`).
  So "exactly one row with `(retainedBy.mainView ?? 0) > 0`" is implementable as in the plan.
  Rows also include retained subagent fallbacks in `byId` that are not in `ids` (`service.ts:63-67`);
  filter to real eligible roots using Host data anyway (plan §1.1).
- **`sessions.retain(target, options)`** (`contract/sessions.ts:24-50,66-98`):
  `retain(target: SessionId | SubagentAddress, {source: SessionReferenceSource, connection?,
  facets?, signal?}) => SessionReference` with `sessionId`, `binding`, `ready`, `release()`/Disposable.
  `source` labels declared in the extracted build: base `controllerOperation`, `gateway`
  (`client/index.ts:79-88`), plus `workspaceOperation`, `recentViews` augmented by ui-workspace
  (`dsh-client-ui-workspace/src/client/index.ts:130-136`). `mainView` is an existing source label
  used by ui-workspace's own navigation (`navigation.ts:574`), but its type declaration package was
  not in the extracted set. There is no plugin-specific source label needed for this feature:
  reading `retainedBy.mainView` does not retain anything, and the plan does not ask for a new
  `sessions.retain` call. If a later session chooses to retain, it must supply an existing/declared
  source label; `recentViews` and `mainView` are owned by ui-workspace and should not be borrowed
  implicitly. `retain` starts the shared initial history opening asynchronously; `reference.ready`
  settles it; `release()` is required.
- **`ctx.layout.panelInfo.getSnapshot().activePanelId`** — consumer usage in ui-workspace shortcuts:
  rename is blocked when `ctx.layout.panelInfo.getSnapshot().activePanelId !== null`
  (`shortcuts.ts:92-96`), toggle-read similarly (`:133-137`); panel open predicate is
  `activePanelId !== null` there, and the repo client uses `services.layout?.selectPanel?.(PANEL_ID)`
  (**repo `client.src.js:1688-1695,3606-3618`**). `navigation.ts:558-599` shows `clearMain()` calls
  `ctx.layout.selectPanel(null)` and `replaceMain(..., 'reveal')` calls `selectPanel(null)` after
  switching. The ui-layout package that declares `layout` was **not** in the extracted set, so the full
  `panelInfo` snapshot shape/type is **S-consumer** only; `activePanelId` (string|null) and
  `selectPanel(id|null)` are the observed fields used by the shipped packages. The exact plan
  predicate `activePanelId === PANEL_ID` is a sound equality check if panel ids are stable as the
  consumers imply.
- **Scheduled panel id:** `PANEL_ID = 'scheduled-messages'` (**repo `client.src.js:41-42`**); the
  page slot registers `{name:'main', key: PANEL_ID}` and sidebar slot `{name:'sidebar.panellist',
  id: PANEL_ID}` (`client.src.js:3590-3604`). `TASKS_PANEL = 'schedules'` is the Automation page id
  (`client.src.js:33`), not this plugin's id.
- **`uiWorkspace.openSession(id)` optional-injectable:** `UiWorkspaceService` extends `Service` and
  is constructed with `super(ctx, 'uiWorkspace')` (`dsh-client-ui-workspace/src/client/navigation.ts:199-208`);
  its interface declares `openSession(target: SessionTarget): void` (`navigation.ts:42-47`), and
  implementation is synchronous: `openSession(target) { this.replaceMain(target, this.lifetime.signal,
  'reveal') }` (`:309-311`), where `replaceMain` calls `this.sessions.retain(target, {source:'mainView',
  facets:{conversation:true}})`, updates selection, moves the previous session to recent views, and
  calls `this.ctx.layout.selectPanel(null)` (`:567-599`). It does not await history loading and does
  not confirm it; `reference.ready` is the async initial open. It returns `void`. It is a normal
  Cordis service, so the plugin can use optional `ctx.inject(['uiWorkspace'], scope => { … })` just
  like its existing `sessions`/`layout` injections (**repo `client.src.js:3606-3622`**); no new
  mandatory dependency is needed. If ui-workspace is not mounted, the inject scope never runs.
  `openSession` accepts a `SessionId` string (target union includes SubagentAddress; our new session
  is a plain id).
- **Fallback:** if `layout`/`uiWorkspace` is unavailable or `activePanelId` is not our panel id,
  do not auto-open; show manual **Open** / **Copy session ID**. Existing plugin already keeps
  `services.sessions/layout/modelDirectories` optional this way (**repo `client.src.js:1024-1032`**).

---

## 9. Session create identity

**Verdict: verified (source).** Reuse rules, occupied-proposal outcomes, and partial-attach residue.

- Public method: `SessionController.create(request: SessionCreateRequest): Promise<SessionCreateValue>`
  (`dsh-api-session-controller/src/index.ts:233-241` → `commands.ts:113-158`).
  Input fields (`types.ts:210-228`): `workspaceId?`, `cwd?`, `sessionId?` (proposed), `agentPreset?`.
  `workspaceId` and `cwd` are mutually exclusive (RemoteError `gateway/bad-request`);
  unknown `workspaceId` → RemoteError `workspace/not-found` with `{workspaceId}`. Return
  `{ sessionId, agentPreset? }` — `sessionId` may differ from the proposal.
- `commands.create`: `cwd = workspace?.path ?? request.cwd ?? defaultCwd`; calls
  `agents.createSession({ ...(sessionId? {sessionId}), cwd, ...(agentPreset?), reusable: id =>
  !workspaceRegistry.archivedSessionIds.includes(id) && (workspace === undefined ||
  workspace.sessionIds.includes(id)) })`; then, if a workspace was named, `await
  workspace.attachSession(sessionId)`; returns the actual `created.agent.id`.
- `ApiSessionAgentController.createSession` / `claim` (`agent.ts:231-235,333-383`):

  | Proposal state | `create({workspaceId, sessionId: proposed})` result |
  |---|---|
  | Not in sessions, not persisted | `createAgent(proposed, cwd, composition)` → new Session **under the exact proposed id**; then attach to workspace; returns `proposed`. |
  | Live Agent under `proposed` | First checks subagent ownership (throws `session/agent-busy`). Cwd must equal requested cwd (exact recorded or canonical spelling; else `ApiSessionCwdConflict` → RemoteError `session/conflict` `{sessionId, requestedCwd, existingCwd?}`). `reuseLive`: reusable only if `(!archived && workspace.sessionIds.includes(id))` and `isBlank(live.session)` where blank = `turnBoundaryOf(session).openTurnStartSeq === null && lastTurn === 0`. If reusable → apply preset if needed (locked preset → fall through), return the **same** id. Otherwise → `createMinted` → a **new** `session-<randomUUID>`; the occupied proposal is left unchanged; returns the new id. |
  | Persisted (cold) Session under `proposed` | `observeSession(proposed)` with default `projectionMode:'all'`. Subagent origin → ownership error. Cwd mismatch → conflict error. `reusable = request.reusable(proposed) && !events.some(e => e.type === 'turn/start')`. If not reusable (non-blank, archived, or no longer in the requested workspace) → `createMinted` → returns a **new** id, leaving the old session untouched. If reusable → resume same id with `reuseSetup` that re-checks `isBlank` under the acquired writer; if it started meanwhile (`ApiSessionStartedSinceObserved`) → `createMinted` new id; if `SessionAlreadyOwnedError` and no live agent → `createMinted`; if a live agent exists → retry claim recursively. |
  | Proposal exists under another cwd | `ApiSessionCwdConflict` → RemoteError `session/conflict` with `existingCwd` when known. |
  | Proposal occupied by a Session at a changed workspace | Not reusable unless it is already in the requested workspace's `sessionIds`; returns a new minted id (the old session is not moved/detached). |
  | Proposal occupied by an archived Session | Not reusable (`archivedSessionIds` check); returns a new minted id. |
  | Proposal is a rewind child | `origin:'rewind'` is not 'subagent', so not blocked by ownership; normal path applies (reuse if in workspace, unarchived, blank; else new id). |
  | Proposal is a side conversation (`origin:'side'`) | Not blocked as subagent; same reuse/new logic. |
  | `agentPreset` requested for a reused Session while no preset roster is mounted | `ApiSessionPresetConflict` → RemoteError `agent-preset/conflict` `{sessionId, requestedPreset}`. With a roster, `presets.select(live, target)` may fail `agent-preset/locked`, in which case `reuseLive` returns undefined → new minted session. |

- **Partial attach failure:** after `createSession` returns the Agent, `workspace.attachSession(id)`
  runs (`commands.ts:145-156`). `attachSession` validates the stored header's canonical `cwd`
  equals the workspace path (header must exist and directory must stat) and prepends the id in the
  workspace table via `table.update` (`dsh-workspace/src/entity.ts:123-163,216-234`). If it throws,
  `create` throws RemoteError `session/workspace-attach-failed` with `{sessionId, workspaceId}`
  (`commands.ts:148-155`). The new Session + live Agent **remain** (only the return value is lost);
  workspace membership is whatever the last successful write left (normally absent if validation
  failed before `mutate`, or unchanged old record if the update failed). The caller never receives
  `sessionId` from the failed call. Consequences:
  - On retry with the same proposal and the same workspace, if the Session exists but
    `workspace.sessionIds` does not include it, `reusable` is **false**, so `create` mints a
    **different** new Session rather than adopting/returning the orphan. If you instead call
    `observeSession(proposed)` you can see the orphan's header (cwd = workspace path) but the
    registry membership still has to be reconciled; the plan says stop for review when a partial
    attach makes ownership unclear. (The workspace entity also exposes `attachSession(id)`, but
    using it for recovery is a design decision beyond the plan's wording; do not silently prompt
    the orphan without verifying ownership.)
  - A crash after agent creation but before persisting the returned id can leave an unused blank
    (or unattached blank) with no record naming it. `create` is not globally exactly-once.
- **Concurrency:** claims for one named id are serialized per `ApiSessionAgentController` instance
  (`inOrder(named, …)`, `claims` Map, `agent.ts:322-331,231-235`); this prevents two simultaneous
  `create` calls with the same proposal inside one Host from both observing a blank and minting
  duplicates. Across processes, persistence ownership limits apply (errors like
  `SessionAlreadyOwnedError` are mapped to `session/writer-held` for resumes). Follow-up's own
  one-winner claim still needs its storage guard (§6); SessionController's per-id order does not
  serialize different executions.
- **Guarantee wording (§4.2):** still holds. Session creation, workspace attachment, inbox
  acceptance, and plugin storage writes are separate durability boundaries. Even with one winning
  claim per attempt and idempotent `prompt` admission, a crash after create and before saving a
  returned id may leave an unused blank; the feature cannot promise exactly-once creation, durable
  model execution, or task success. The extra hazard above (retry minting a different id) is exactly
  why the recovery table says to reconcile and stop for review on ambiguity.

---

## Errata / decisions needed (for Mini 4 / 5, and Mini 2 where noted)

1. **Host title path (no plan change needed; corrects current repo code):** Host `SessionSummary`
   has **no** top-level `title`. Title is `summary.projections?.values?.title` (`string | null`).
   The current `labels()` in **repo `index.js:726-731`** reads `summary?.title` and will never see
   a Host title. `SessionSummary.projections` is a `SessionProjectionHints`
   `{kind:'sequenced'|'cached', asOfSeq, values: Partial<…>}` (`controller/src/types.ts:39-52,99-112`;
   `list.ts:270-301,311-319`). Client-side `SessionSummary` is different and does have `title`.
   `sessionController.list` returns live+cold rows sorted by `updatedAt` descending, includes
   subagent/side/rewind and archived rows (no archive/origin filtering in `list.ts`); cold rows
   only for headers with `cwd !== undefined`; `updatedAt = max(header.createdAt, lastPromptAt)`;
   `blank` for cold missing metadata defaults false. Filter archive via
   `workspaceRegistry.archivedSessionIds`, origin via `summary.origin`, and use
   `projections.values.title` first. (`summary.running` is live status only; `agentAvailable` is
   "live Agent owns this Session".)
2. **Create retry hazard (important for Mini 5):** `sessionController.create` does **not** reject
   an occupied non-reusable proposal; it silently returns a new minted `session-<uuid>` (and leaves
   the proposal untouched). Only cwd/preset/subagent-ownership conflicts throw. Recovery for
   `firing` with no stored actual ID must therefore first prove absence (or a reusable blank of the
   target workspace) before calling `create` with the proposal; calling it blindly on an ambiguous
   occupied id can create a second session. The plan's wording ("Reuse a verified reusable blank
   or create with the same proposal if absent… If an unexpected session, changed workspace or
   partial attach makes ownership unclear, stop for review") remains correct and is now backed by
   the exact implementation.
3. **Partial attach retry:** after `session/workspace-attach-failed`, the orphan Session exists but
   is not a member of the workspace; `create` with the same proposal mints a different session
   instead of adopting the orphan. Detect the orphan via `observeSession(proposed)`/list + workspace
   membership and stop for review as above; do not rely on repeated `create` for idempotency.
4. **Cold inbox wire view hides `claim.*`:** `observation.projections.values.inbox` exposes only
   `'next-turn'`/`'next-step'`; the raw state's `claim.pending`/`claim.interrupted` is not in the
   wire view. A cold continuable child that crashed after a claim splice before `step/start` has
   empty wire queues but `claim.interrupted` non-empty, restored to `next-turn` when resumed.
   Mini 4 should decide whether a cold child with an own-suffix unfinished turn / synthetic
   interrupted closer counts as not-quiet (conservative). For cold root sources this is already
   covered by C1 (`interrupted` closer fails). Do not read the internal `claim` from the projection
   (it is not exposed); fold the child's inbox events yourself only if you need exactness.
5. **Goal disarm is emitted:** `goal/activation-changed` (root `ctx.emit`, payload
   `{sessionId, goal?:{id,revision,activation}}`) is emitted for real activation edges in-process
   (including `goals.disarm`, pause/complete/block/clear, create/resume, driver unload and errors).
   It is process-local and absent across restart/cold; keep the capped backoff recheck while blocked
   on goals/approvals. Listening to `goal/activation-changed` + `goal/changed` is an optional
   improvement, not a replacement for recheck. `goals.get(agent)` throws for a non-live agent.
6. **Approval/question clearing vs signals:** resolving a live approval appends `approval/decided`
   (and asking appends `approval/asked`) to the Session log (`dsh-user-approval/src/index.ts:243-262`;
   `types.ts:34-59`), so a `session/event` may fire; however `state.pendingInput` is sampled from
   the gateway's pending Remote-event table, whose clearing is not itself a Session log event.
   Timed question state is exposed durably as `projections.values.userQuestions = {active:[…],
   settled:[…]}` (`dsh-user-questions/src/projection.ts:105-114,317-332`) — a useful extra durable
   C3 hint on cold sessions (only for timed `ask_user_question`, not the legacy blocking schema or
   approvals). Keep the backoff recheck while blocked on `pendingInput`/question/goal; never treat
   the absence of a new event as proof they cleared.
7. **`state` has `running`, not `status`:** `SessionState` = `{cursor, active, running, queue,
   pendingInput}`. For live Agents additionally read `agent.status` and both `agent.inbox` arrays
   from the exact live Agent. `queue:null` = no live Agent. For a pending list empty-but-live,
   `queue` is `[]`. `SessionQueuedItem.rpcId` is populated for `source.kind === 'user'` only.
   `agent.status === 'idle'` can coexist with a maintenance task (`agent.ts:154-166,201-222`);
   `waitForTreeWork` awaits external/closing child results, but does not itself check the root.
8. **`waitForTreeWork` semantics:** returns `false` for a non-root/ordinary member or no manager;
   returns `false` when only idle resident children with parked inboxes exist (they are intentionally
   not awaited); returns `true` when it observed/joined active or pending work and the host must
   recheck root idle. So do not use its return value as a "tree quiet" boolean without rechecking
   root + explicit parked-inbox/armed-goal checks. Do not hold the scheduler lock while awaiting it.
9. **Subagent event attribution:** `subagent/start|end` payloads contain no root id. Use
   `runId` + `parentSessionId` + remembered child→root links, resolve live parents with `rootOf`,
   and invalidate conservatively if unknown. `rootOf` throws for disposed/ownerless agents.
   `listDescendants` `activity:'running'` only means a resident Session exists, not that work is
   executing; use `agents.list()` + `rootOf` for exact live members, and `waitForTreeWork` for
   progression.
10. **Storage stub vs real store (Mini 5 test work):** real `table.update` on missing key rejects
    `DomainError('missing-key')`; at Mini 1's probe the repo stub returned `undefined`. Real
    `put/update` do not validate with the table schema; real `open` validates stored records
    (`invalid-record`). At probe time stub `open` started empty Maps (no reopen persistence). A
    concurrent session has since edited the stub (end-of-session check: backing store across opens
    and a `missing-key` error are now present), so recheck the current file before extending it;
    the real-vs-stub schema-validation timing still differs. A guarded transform that returns
    `current` still calls `putRecord` and emits; throw inside `fn` or inspect the returned row.
    `table.put`/`update` are serialized on the domain's single write chain; await durability before
    create/prompt; close only after stopping listeners/timers (as repo's existing effect already
    does).
11. **`prompt` idempotency scope & durability:** repeated known `requestId` returns acceptance only
    for the same target Session and does not compare content/mode; the same requestId against
    another session is not deduped. `{accepted:true}` is not a hard-crash durability guarantee.
    Install acceptance listeners before calling `prompt`; evidence is target-own-suffix
    `agent/inbox/spliced.inserted[]` or `user/message` with `source.rpcId` (source kind `user` for
    non-empty content, `retry` for empty continuations). If durable acceptance is required before
    recording `started`, `await ctx.get('sessions').flush(agent.session)` and require `true`.
12. **Compaction payloads not inspected:** the compaction package was not among the extracted
    packages; only the Session-layer `surfaceOp` contract and `KNOWN_SESSION_EVENT_TYPES` names
    (`compaction/start|end|prune|summary`, `image/offload`) were verified. Classify replacements by
    `surfaceOp` object (non-`'append'`) and ignore non-`assistant/message`/replacement events, not
    by guessed compaction payload fields.
13. **`ui-layout` source not extracted:** `layout.panelInfo.getSnapshot().activePanelId` and
    `layout.selectPanel(id|null)` are **S-consumer** (ui-workspace shortcuts/navigation and the
    repo client). The full `panelInfo` shape and whether `activePanelId` can ever equal another
    plugin's id should be rechecked against the ui-layout package if a later session needs more
    than the equality predicate. `uiWorkspace` service name and `openSession(id)` behavior are
    fully S-verified in dsh-client-ui-workspace.
14. **No plan edits:** none made to `PLAN-followup-session.md`. The above are clarifications for
    implementers; the plan's normative behavior and §4.2 guarantee wording stand.

---

## Handoff notes to Mini 2 (pure model; verified Host-facing facts)

- **Create input** (`SessionCreateRequest`): `{workspaceId?, cwd?, sessionId?, agentPreset?}`;
  `workspaceId`/`cwd` exclusive; `sessionController.create` returns `{sessionId, agentPreset?}`
  (may differ). Prompt input: `{requestId, sessionId, mode:'queue'|'steer', content:
  PromptContentPart[], clientTimeZone?}`; `PromptContentPart` = `{type:'text', text}` |
  `{type:'image', mediaType, data(base64), name?}` | `{type:'file', receiptId}`.
  `SessionPromptValue = {accepted: true}`.
- **Host validation limits:** prompt content non-empty must include non-whitespace text or an
  attachment (`hasPromptContent`); empty content is a separate generation-continuation path (not
  for follow-up); `clientTimeZone` must be `'UTC'` or canonical IANA (Host validates with
  `canonicalClientTimeZone`; plugin should still validate its own `timeZone` at creation).
  `requestId`/`SessionRequestId` and `SessionId`/`WorkspaceId` are branded strings; runtime does not
  enforce a format on `requestId` or `sessionId` in these paths beyond string typing/other
  validators — keep the plugin's own UUID/`session-<uuid>`/`dsm-followup-<executionId>` formats.
  Plan limits (`MAX_ERROR_CHARS=500`, `MAX_PENDING`, retention) are plugin policy, not Host limits.
- **Summary/source shapes:** Host `SessionSummary` = `{sessionId, updatedAt(number ms),
  running:boolean, blank:boolean, agentAvailable:boolean, formatStatus?:'current'|'migration-required',
  origin?:'subagent'|'side'|'rewind', parentSessionId?, cwd?, projections?:{kind:'sequenced'|'cached',
  asOfSeq:number, values:{title?: string|null, …}}}`. `sessionController.list({}, signal)` →
  `{items}` sorted `updatedAt` desc; includes live+cold (cold only with cwd), all origins, archived
  not filtered by the Host — filter in follow-up source helpers using plugin-held archive data
  (`workspaceRegistry.archivedSessionIds`) and `origin`. `blank` is a summary hint; per plan,
  explicit ID lookup may accept blank, recent-five should omit unused blanks. `origin` is the
  eligibility key, not `parentSessionId`/ID prefix (`rewind` is user-facing).
- **Titles:** Only `projections.values.title` (string|null) from Host summary; fall back to
  compatible title (client-side row `title`/`displayTitle`) → short ID. Workspace title from
  `workspaceRegistry.list()` entities (`.title`, `.path`); include ungrouped sessions.
- **Prompt request ID & acceptance:** keep `requestId = 'dsm-followup-' + executionId`; evidence is
  `source.rpcId` on own-suffix `agent/inbox/spliced.inserted[]` or `user/message`; repeated same
  requestId returns accepted without content comparison; dedupe is target-session-scoped.
- **Storage guards:** `table.update` serializes; stale guard must throw inside the transform; real
  missing key rejects `missing-key`; stub differs (see §6).
- **C1 fixtures:** use §2.3 atoms/table as-is for Mini 4 classifier tests; do not rely on
  compaction-specific payload fields.

---

*Prepared by Mini 1 (signal-verifier). Source inspection only of installed build 0.3.0-rc.4; no
product code, tests, locales, or product plan files were modified by this session.*
