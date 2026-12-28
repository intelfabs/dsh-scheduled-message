/**
 * Host half of dsh-scheduled-message.
 *
 * Owns one durable record per scheduled message and one ctx.timer.timeout
 * armed for the earliest pending record, so a message still sends when the
 * browser tab is closed and DSH keeps running; a message whose instant passed
 * while DSH was closed is sent at the next start and marked late.
 *
 * v2 adds a delivery target: a message either belongs to an existing
 * conversation or opens a new one at send time. The Scheduled tab reads every
 * record across conversations through /list-all, edits one through /update,
 * attaches files through /upload and names its destinations through /targets.
 *
 * Everything sits behind ctx.inject, so a profile without the Automation
 * service still loads: Repeat is then reported as unavailable instead of
 * failing the plugin. ctx.workspaceRegistry is read opportunistically, so a
 * build without it answers an empty target list instead of refusing to load.
 *
 * @module dsh-scheduled-message
 */

import { randomUUID } from 'node:crypto'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import * as followupCore from './lib/core.js'
import { createFollowupHost } from './lib/followup-host.js'
import {
  AUTO_CONTINUE_MAX_CAP,
  CONTINUE_PROMPT,
  COMPATIBLE_VERSIONS,
  DOMAIN_NAME,
  DOMAIN_VERSION,
  FOLLOWUP_DOMAIN_NAME,
  FOLLOWUP_DOMAIN_VERSION,
  MAX_ERROR_CHARS,
  MAX_PENDING,
  MIN_LEAD_MS,
  NS,
  SENT_WINDOW_MS,
  autoContinueRetryDelayMs,
  autoContinueUnresolved,
  buildRrule,
  earliestAutoContinue,
  earliestPending,
  historyTargets,
  isAutoContinueFailure,
  isLate,
  nextUpdatedAt,
  parseRecord,
  pruneTargets,
  resolveSessionId,
  sortPendingRecords,
  summariseTitle,
  timerDelay,
  timerOf,
  validateCreateRequest,
  validateMerged,
  validateUpdateRequest,
} from './lib/core.js'

/** Largest accepted create or update body; ten images plus text fit comfortably. */
const MAX_CREATE_BODY_BYTES = 64 * 1024 * 1024

/** Delivery is abandoned after this long instead of holding the serialized queue. */
const DELIVERY_TIMEOUT_MS = 120_000

/** How long a target list waits for the Session summaries it joins. */
const LIST_TIMEOUT_MS = 10_000

/** How long an uploaded file stays claimable before an update loses it. */
const STAGED_TTL_MS = 24 * 60 * 60 * 1000

/** Most staged uploads kept; the oldest is dropped first. */
const MAX_STAGED_FILES = 200

/** Thumbnails are private bytes that never change under one attachment id. */
const THUMB_CACHE_CONTROL = 'private, max-age=3600'

/** Most repeating tasks one listing answers. */
const MAX_REPEATING_ITEMS = 50

const ROUTE_PREFIX = '/api/dsh-scheduled-message'

/** Stable machine codes the browser half maps onto localized copy. */
const CODES = {
  invalidRequest: 'invalid-request',
  invalidId: 'invalid-id',
  tooSoon: 'too-soon',
  unknownSession: 'unknown-session',
  unknownWorkspace: 'unknown-workspace',
  unknownReceipt: 'unknown-receipt',
  unknownFile: 'unknown-file',
  repeatUnavailable: 'repeat-unavailable',
  notAuto: 'not-auto',
  notExhausted: 'not-exhausted',
  autoLimit: 'auto-limit',
  notActive: 'not-active',
  notPending: 'not-pending',
  notFound: 'not-found',
  conflict: 'conflict',
  invalidImages: 'invalid-images',
  emptyBody: 'empty-body',
  bodyTooLarge: 'body-too-large',
  tooManyPending: 'too-many-pending',
  internal: 'internal',
}

/**
 * Whether one value is a plain object.
 * @param value - anything.
 * @returns whether it is a non-array object.
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The durable record table.
 *
 * parse is the only hook the storage layer calls, so every read comes back as a
 * normalized v2 record: a v1 record still carrying sessionId is migrated on the
 * way in, and anything the Host did not write is rejected.
 */
const domain = defineDomain({
  name: DOMAIN_NAME,
  version: DOMAIN_VERSION,
  compatibleVersions: COMPATIBLE_VERSIONS,
  tables: { messages: domainTable({ parse: value => parseRecord(value) }) },
})

/**
 * Follow-ups have their own durable domain. A failure here can never make the
 * existing scheduled-message table unreadable; its lifecycle is owned by the
 * small Host helper under lib/.
 */
const followupDomain = defineDomain({
  name: FOLLOWUP_DOMAIN_NAME,
  version: FOLLOWUP_DOMAIN_VERSION,
  tables: { followups: domainTable({ parse: value => followupCore.parseFollowupRecord(value) }) },
})

/**
 * Render one JSON envelope.
 * @param status - HTTP status.
 * @param body - already-serializable body.
 * @returns the response.
 */
function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * Render one success envelope; every route answers HTTP 200 for an accepted call.
 * @param value - the route value.
 * @returns the response.
 */
function jsonOk(value) {
  return jsonResponse(200, { ok: true, value })
}

/**
 * Render one failure envelope.
 *
 * Only /thumb answers a non-200 status, because the browser loads it as an
 * image rather than reading the envelope.
 * @param code - stable machine code.
 * @param message - English fallback copy.
 * @param status - HTTP status; 200 unless the caller says otherwise.
 * @returns the response.
 */
function jsonError(code, message, status = 200) {
  return jsonResponse(status, { ok: false, error: { code, message } })
}

/**
 * Read one error as text.
 * @param error - a thrown value.
 * @returns its message.
 */
function messageOf(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * Render one thrown error as a short user-facing diagnostic.
 * @param error - a thrown value.
 * @returns at most MAX_ERROR_CHARS characters, prefixed by its code.
 */
function describeError(error) {
  const code = isRecord(error) && typeof error.code === 'string' ? error.code : undefined
  const text = messageOf(error).replace(/\s+/gu, ' ').trim()
  const composed = code === undefined ? text : text.length === 0 ? code : code + ': ' + text
  return (composed.length === 0 ? 'delivery failed' : composed).slice(0, MAX_ERROR_CHARS)
}

/**
 * Read one request body as JSON, refusing an oversized streaming body early.
 * @param request - inbound request.
 * @param limit - largest accepted body in bytes.
 * @returns the parsed value, or the codes body-too-large, empty-body, invalid-json.
 */
async function readJsonBody(request, limit) {
  const declared = Number(request.headers?.get?.('content-length') ?? Number.NaN)
  if (Number.isFinite(declared) && declared > limit) return { ok: false, code: 'body-too-large' }
  const body = request.body
  let buffer
  if (body !== null && body !== undefined && typeof body.getReader === 'function') {
    const reader = body.getReader()
    const chunks = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done === true) break
      if (value === undefined) continue
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => undefined)
        return { ok: false, code: 'body-too-large' }
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
    buffer = Buffer.concat(chunks)
  } else {
    const text = await request.text()
    if (text.length > limit) return { ok: false, code: 'body-too-large' }
    buffer = Buffer.from(text, 'utf8')
  }
  if (buffer.byteLength === 0) return { ok: false, code: 'empty-body' }
  try {
    return { ok: true, value: JSON.parse(buffer.toString('utf8')) }
  } catch {
    return { ok: false, code: 'invalid-json' }
  }
}

/**
 * Stream one request body chunk by chunk.
 *
 * The uploaded bytes are handed to ctx.attachments.saveFileStream as an async
 * iterable, so the whole file is never held twice; a body that is already an
 * async iterable is passed straight through.
 * @param body - the request body stream.
 * @yields the next chunk of the body.
 */
async function* requestChunks(body) {
  if (body === null || body === undefined) return
  if (typeof body.getReader === 'function') {
    const reader = body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done === true) return
        if (value !== undefined) yield value
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // The stream is already closed; nothing to release.
      }
    }
    return
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    yield* body
  }
}

/**
 * Count the bytes of a stream on the way past.
 *
 * saveFileStream reports the stored length, but a provider that normalizes bytes
 * would hide an empty upload, so the accepted request counts its own.
 * @param source - the chunk stream.
 * @param counter - the counter object, incremented per chunk.
 * @returns the counting stream.
 */
function countingChunks(source, counter) {
  return (async function* count() {
    for await (const chunk of source) {
      counter.bytes += chunk.byteLength
      yield chunk
    }
  })()
}

/**
 * The first eight characters of a session id, used when no title is readable.
 * @param sessionId - session identity.
 * @returns the short label.
 */
function shortId(sessionId) {
  return sessionId.slice(0, 8)
}

/**
 * Whether a record belongs in the Scheduled tab at one instant.
 *
 * Pending, sending and failed records always do; a settled record only for the
 * trailing Sent window, so the tab never grows without bound.
 * @param record - one stored record.
 * @param nowMs - the reading clock.
 * @returns whether the tab lists it.
 */
function listedInTab(record, nowMs) {
  if (record.status === 'pending' || record.status === 'sending' || record.status === 'failed') return true
  if (autoContinueUnresolved(record)) return true
  if (record.status !== 'sent' && record.status !== 'cancelled') return false
  const settledMs = Date.parse(record.sentAt ?? record.updatedAt)
  return Number.isFinite(settledMs) && nowMs - settledMs <= SENT_WINDOW_MS
}

/**
 * Durable schedule store plus the single timer that delivers due messages.
 *
 * Records are read back from the domain rather than cached, so two tabs and a
 * restart always act on the same durable state and a stale browser call is
 * refused by status instead of being silently applied. Uploads the browser has
 * not attached yet live in one bounded in-memory table: they are a convenience,
 * not durable state.
 */
class Scheduler {
  /**
   * @param ctx - Host context that owns the services this feature needs.
   */
  constructor(ctx) {
    this.ctx = ctx
    /** @type {Promise<{ domain: any, table: any }> | undefined} */
    this.opening = undefined
    this.timer = undefined
    this.armSeq = 0
    this.chain = Promise.resolve()
    this.stopping = false
    /** Ids whose `deliver()` is currently awaiting a real prompt. */
    this.delivering = new Set()
    /** @type {any} */
    this.schedule = undefined
    /** Uploaded-but-unclaimed files, oldest first. */
    this.staged = new Map()
    /**
     * Prompts this process is watching for a turn boundary.
     * `byRequest` resolves the inbox claim to its record; `byTurn` resolves
     * the later turn ending to the same watch. Both live only in memory: a
     * restart cannot reconstruct which already-running turn belonged to which
     * record, so recovery marks those guards for attention instead of guessing.
     */
    this.byRequest = new Map()
    this.byTurn = new Map()
  }

  /** Open the durable domain once and prune expired records on first use. */
  async opened() {
    if (this.opening === undefined) {
      this.opening = this.ctx.storageDomain.open(domain).then(async (openedDomain) => {
        const handle = { domain: openedDomain, table: openedDomain.table('messages') }
        try {
          await this.recoverInterruptedAuto(handle.table)
        } catch (error) {
          this.ctx.logger?.warn?.('dsh-scheduled-message: recovering interrupted auto-continue failed: ' + messageOf(error))
        }
        try {
          await this.prune(handle.table)
        } catch (error) {
          this.ctx.logger?.warn?.('dsh-scheduled-message: pruning stored records failed: ' + messageOf(error))
        }
        return handle
      }).catch((error) => {
        this.opening = undefined
        throw error
      })
    }
    return await this.opening
  }

  /** The record table, opening the domain on first use. */
  async table() {
    return (await this.opened()).table
  }

  /** Every stored record. */
  async records() {
    const table = await this.table()
    return [...table.entries()].map(([, record]) => record)
  }

  /** Drop finished records past retention. */
  async prune(table) {
    const ids = pruneTargets([...table.entries()].map(([, record]) => record), Date.now())
    for (const id of ids) await table.delete(id)
  }

  /**
   * Make crash-left guards honest on the first open.
   *
   * A pending or failed delivery still owns a prompt the Scheduler will send,
   * so its guard stays armed. `waiting` guards keep their stored instant and
   * resume through the ordinary timer. But an already accepted turn left in
   * `armed` or `sending` has no in-memory turn binding after a restart: the
   * record is parked as stopped with a reason instead of guessing whether a
   * turn is still running or replying twice. The user sees it in Accepted
   * history and can send a fresh message in the conversation.
   * @param table - the message table as it was loaded.
   */
  async recoverInterruptedAuto(table) {
    for (const [id, record] of table.entries()) {
      const auto = record.autoContinue
      if (record.status !== 'sent' || auto === undefined) continue
      if (auto.state !== 'armed' && auto.state !== 'sending') continue
      const { nextAttemptAt: _next, ...rest } = auto
      const parked = parseRecord({
        ...record,
        autoContinue: { ...rest, state: 'stopped', detail: 'interrupted by a host restart' },
        updatedAt: nextUpdatedAt(record.updatedAt, Date.now()),
      })
      await table.put(id, parked)
    }
  }

  /** The key a turn-scoped watch is stored under. */
  turnKey(sessionId, turn) {
    return sessionId + '\u0000' + String(turn)
  }

  /**
   * Start watching one prompt for the turn that claims it.
   * @param record - record carrying the guard.
   * @param requestId - prompt request id, also the durable message's rpcId.
   * @param kind - `original` for the scheduled message, `auto` for a continuation.
   * @param attempt - continuation number for an auto prompt, undefined for the original.
   * @returns the watch, or undefined when the record names no conversation.
   */
  addWatch(record, requestId, kind, attempt) {
    const previous = this.byRequest.get(requestId)
    if (previous !== undefined) this.dropWatch(previous)
    const sessionId = resolveSessionId(record)
    if (sessionId === undefined) return undefined
    const watch = { recordId: record.id, requestId, sessionId, kind, attempt, turn: undefined }
    this.byRequest.set(requestId, watch)
    return watch
  }

  /** Forget one watch from both indexes. */
  dropWatch(watch) {
    if (watch === undefined) return
    if (this.byRequest.get(watch.requestId) === watch) this.byRequest.delete(watch.requestId)
    if (watch.turn !== undefined) {
      const key = this.turnKey(watch.sessionId, watch.turn)
      if (this.byTurn.get(key) === watch) this.byTurn.delete(key)
    }
  }

  /** Forget every watch belonging to one record. */
  dropWatchesForRecord(recordId) {
    for (const watch of [...this.byRequest.values(), ...this.byTurn.values()]) {
      if (watch.recordId === recordId) this.dropWatch(watch)
    }
  }

  /**
   * Bind a claimed inbox message to the turn that will carry it.
   * The inbox emits this with the message and the turn number before any step
   * starts, so the later `turn/end` can be attributed without reading history.
   * @param payload - `agent/inbox/claimed` payload.
   */
  observeClaimed(payload) {
    const sessionId = payload?.agent?.session?.id ?? payload?.agent?.id
    if (typeof sessionId !== 'string') return
    const message = payload?.message
    const rpcId = typeof message?.source?.rpcId === 'string' ? message.source.rpcId : undefined
    const watch = rpcId === undefined ? undefined : this.byRequest.get(rpcId)
    if (watch !== undefined && watch.sessionId === sessionId && Number.isInteger(payload?.turn)) {
      this.byRequest.delete(watch.requestId)
      watch.turn = payload.turn
      this.byTurn.set(this.turnKey(sessionId, payload.turn), watch)
    }
    // Real user input (or DSH's own continuation) supersedes a queue of
    // automatic retries in this conversation: the user has taken over, or a
    // newer message now owns its next turn.
    const kind = message?.source?.kind
    if (kind === 'user' || kind === 'retry' || kind === 'session-auto-resume' || kind === 'goal') {
      void this.exclusive(() => this.cancelWaiting(sessionId, 'another message entered the conversation'))
    }
  }

  /**
   * Stop a guard whose queued prompt the user removed before it ran.
   * @param payload - `agent/inbox/discarded` payload.
   */
  observeDiscarded(payload) {
    const rpcId = typeof payload?.message?.source?.rpcId === 'string' ? payload.message.source.rpcId : undefined
    if (rpcId === undefined) return
    const watch = this.byRequest.get(rpcId)
    if (watch === undefined) return
    this.dropWatch(watch)
    void this.exclusive(async () => {
      const table = await this.table()
      const record = table.get(watch.recordId)
      const auto = record?.autoContinue
      if (record === undefined || auto === undefined) return
      const current = watch.kind === 'original'
        ? auto.state === 'armed'
        : auto.state === 'sending' && auto.attempts === watch.attempt
      if (!current) return
      const { nextAttemptAt: _next, ...rest } = auto
      const stopped = parseRecord({
        ...record,
        autoContinue: {
          ...rest,
          state: 'stopped',
          detail: watch.kind === 'original'
            ? 'the scheduled prompt was removed from the queue'
            : 'the continuation prompt was removed from the queue',
        },
        updatedAt: nextUpdatedAt(record.updatedAt, Date.now()),
      })
      await table.put(record.id, stopped)
      await this.rearm()
    }).catch((error) => {
      this.ctx.logger?.warn?.('dsh-scheduled-message: recording a removed prompt failed: ' + messageOf(error))
    })
  }

  /**
   * Route one committed session event to the guard watching its turn.
   * @param session - the live Session the event belongs to.
   * @param event - the committed event.
   */
  observeSessionEvent(session, event) {
    if (event?.type !== 'turn/end') return
    const sessionId = session?.id
    const turn = event.data?.turn
    const key = this.turnKey(sessionId, turn)
    const watch = this.byTurn.get(key)
    if (watch === undefined) return
    this.byTurn.delete(key)
    void this.exclusive(() => this.applyTurnOutcome(watch, event.data.reason)).catch((error) => {
      this.ctx.logger?.warn?.('dsh-scheduled-message: recording auto-continue outcome failed: ' + messageOf(error))
    })
  }

  /**
   * Apply one guarded turn's durable ending to its record.
   * @param watch - the watch bound to this turn.
   * @param reason - the turn's durable end reason.
   */
  async applyTurnOutcome(watch, reason) {
    const table = await this.table()
    const record = table.get(watch.recordId)
    const auto = record?.autoContinue
    if (record === undefined || auto === undefined || auto.state === 'stopped') return
    const current = watch.kind === 'original'
      ? auto.state === 'armed'
      : auto.state === 'sending' && auto.attempts === watch.attempt
    if (!current) return
    const now = Date.now()
    const { nextAttemptAt: _next, failureCode: _code, detail: _detail, ...base } = auto
    let next
    if (reason?.kind === 'error') {
      const code = typeof reason.error?.code === 'string' ? reason.error.code : 'UNKNOWN'
      const detail = (code + ': ' + String(reason.error?.message ?? 'model request failed')).slice(0, MAX_ERROR_CHARS)
      if (isAutoContinueFailure(code)) {
        if (auto.attempts < auto.max) {
          next = {
            ...base,
            state: 'waiting',
            nextAttemptAt: new Date(now + autoContinueRetryDelayMs(auto.attempts)).toISOString(),
            failureCode: code,
            detail,
          }
        } else {
          next = { ...base, state: 'exhausted', failureCode: code, detail }
        }
      } else {
        next = { ...base, state: 'stopped', failureCode: code, detail }
      }
    } else if (reason?.kind === 'completed') {
      next = { ...base, state: 'done' }
    } else {
      const detail = reason?.kind === 'aborted'
        ? 'turn stopped: ' + String(reason.reason?.kind ?? 'unknown')
        : 'turn ended: ' + String(reason?.kind ?? 'unknown')
      next = { ...base, state: 'stopped', detail }
    }
    const updated = parseRecord({
      ...record,
      autoContinue: next,
      updatedAt: nextUpdatedAt(record.updatedAt, now),
    })
    await table.put(record.id, updated)
    await this.rearm()
  }

  /**
   * Stop every waiting guard in one conversation.
   * @param sessionId - conversation that received newer input.
   * @param detail - why the pending continuations were cancelled.
   */
  async cancelWaiting(sessionId, detail) {
    const table = await this.table()
    let changed = false
    for (const [id, record] of table.entries()) {
      if (record.status !== 'sent' || record.autoContinue?.state !== 'waiting') continue
      if (resolveSessionId(record) !== sessionId) continue
      const { nextAttemptAt: _next, ...rest } = record.autoContinue
      const stopped = parseRecord({
        ...record,
        autoContinue: { ...rest, state: 'stopped', detail },
        updatedAt: nextUpdatedAt(record.updatedAt, Date.now()),
      })
      await table.put(id, stopped)
      changed = true
    }
    if (changed) await this.rearm()
  }

  /**
   * Remember one durable upload until a record claims it.
   * @param ref - the stored attachment reference.
   * @returns the same reference.
   */
  stage(ref) {
    const nowMs = Date.now()
    this.staged.set(ref.attachmentId, { name: ref.name, bytes: ref.bytes, createdAt: nowMs })
    this.pruneStaged(nowMs)
    return ref
  }

  /**
   * Drop staged uploads past their life, then the oldest over the bound.
   * @param nowMs - the pruning clock.
   */
  pruneStaged(nowMs = Date.now()) {
    for (const [fileId, entry] of this.staged) {
      if (nowMs - entry.createdAt > STAGED_TTL_MS) this.staged.delete(fileId)
    }
    while (this.staged.size > MAX_STAGED_FILES) {
      const oldest = this.staged.keys().next()
      if (oldest.done === true) return
      this.staged.delete(oldest.value)
    }
  }

  /**
   * One staged upload, if it is still claimable.
   * @param fileId - the attachment id the browser holds.
   * @returns the staged entry, or undefined once it expired.
   */
  stagedFile(fileId) {
    this.pruneStaged()
    return this.staged.get(fileId)
  }

  /**
   * The workspaces this build can name, with availability kept separate from an
   * empty registry. `/targets` uses the flag so the browser can say it could not
   * check instead of claiming the current conversation has no workspace.
   * @returns `{ available, workspaces, reason? }`.
   */
  async workspaceListing() {
    try {
      // `ctx.get` is the optional-service accessor: reading an undeclared service as a
      // property throws in cordis, and DSH's own schedule runtime reads the same
      // registry this way (dsh-schedule/src/index.ts:653).
      const registry = this.ctx.get('workspaceRegistry')
      if (registry === undefined || registry === null || typeof registry.list !== 'function') {
        return { available: false, workspaces: [], reason: 'missing' }
      }
      const listed = await registry.list()
      if (!Array.isArray(listed)) return { available: false, workspaces: [], reason: 'invalid-list' }
      return { available: true, workspaces: listed }
    } catch (error) {
      this.ctx.logger?.warn?.('dsh-scheduled-message: reading workspaces failed: ' + messageOf(error))
      return { available: false, workspaces: [], reason: 'list-failed' }
    }
  }

  /**
   * The workspaces this build can name, for labels, scopes and best-effort
   * validation. An unavailable registry still reads as an empty list here.
   * @returns the workspace list, empty when unavailable.
   */
  async workspaces() {
    return (await this.workspaceListing()).workspaces
  }

  /**
   * Session ids the registry has archived.
   * @returns the archived ids, empty when unavailable.
   */
  async archivedSessionIds() {
    try {
      const ids = this.ctx.get('workspaceRegistry')?.archivedSessionIds
      return Array.isArray(ids) ? ids : []
    } catch (error) {
      this.ctx.logger?.warn?.('dsh-scheduled-message: reading archived sessions failed: ' + messageOf(error))
      return []
    }
  }

  /**
   * Join the Session summaries the target list and labels need.
   * @param signal - cancellation for the listing call.
   * @returns a map from session id to summary, or undefined when unavailable.
   */
  async sessionSummaries(signal) {
    try {
      const listed = await this.ctx.sessionController.list({}, signal)
      const items = Array.isArray(listed?.items) ? listed.items : []
      const summaries = new Map()
      for (const item of items) {
        if (isRecord(item) && typeof item.sessionId === 'string' && item.sessionId.length > 0) {
          summaries.set(item.sessionId, item)
        }
      }
      return summaries
    } catch (error) {
      this.ctx.logger?.warn?.('dsh-scheduled-message: listing sessions failed: ' + messageOf(error))
      return undefined
    }
  }

  /**
   * Best-effort names for a batch of records.
   *
   * A workspace title always comes from the registry. A conversation title is
   * reported only when this build actually exposes one; the Session summary
   * carries no title, so the browser falls back to the short id rather than the
   * Host inventing a name.
   * @param records - records about to be rendered.
   * @returns one targetLabel (or undefined) per record, in order.
   */
  async labels(records) {
    const workspaces = await this.workspaces()
    if (workspaces.length === 0) return records.map(() => undefined)
    const bySession = new Map()
    const byId = new Map()
    for (const workspace of workspaces) {
      if (typeof workspace.id === 'string' && workspace.id.length > 0) byId.set(workspace.id, workspace)
      const sessionIds = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
      for (const sessionId of sessionIds) {
        if (typeof sessionId === 'string' && sessionId.length > 0) bySession.set(sessionId, workspace)
      }
    }
    const summaries = await this.sessionSummaries(AbortSignal.timeout(LIST_TIMEOUT_MS))
    return records.map((record) => {
      const resolved = resolveSessionId(record)
      const target = record.target
      const workspace = resolved === undefined ? undefined : bySession.get(resolved)
      const named = workspace !== undefined
        ? workspace
        : target.kind === 'new' && target.workspaceId !== undefined ? byId.get(target.workspaceId) : undefined
      const summary = resolved === undefined ? undefined : summaries?.get(resolved)
      /** @type {{ workspaceTitle?: string, sessionTitle?: string }} */
      const label = {}
      if (typeof named?.title === 'string' && named.title.length > 0) label.workspaceTitle = named.title
      // Host SessionSummary has no top-level title; the title projection is
      // the authoritative value, with the old field kept only as a fallback.
      const projectedTitle = summary?.projections?.values?.title
      if (typeof projectedTitle === 'string' && projectedTitle.trim().length > 0) label.sessionTitle = projectedTitle
      else if (typeof summary?.title === 'string' && summary.title.length > 0) label.sessionTitle = summary.title
      return Object.keys(label).length === 0 ? undefined : label
    })
  }

  /** Stop the armed timer without touching durable state. */
  disarm() {
    if (this.timer !== undefined) {
      this.timer()
      this.timer = undefined
    }
  }

  /**
   * Arm one timer for the earliest pending record.
   *
   * Long waits are chunked: a delay above what setTimeout can hold fires early
   * and re-arms, and every mutation and delivery re-arms again.
   */
  async rearm() {
    const seq = ++this.armSeq
    this.disarm()
    if (this.stopping) return
    // Arming is best-effort: a re-arm failure must never fail the request that
    // triggered it, because the record it belongs to is already durable.
    try {
      const records = await this.records()
      const nextDelivery = earliestPending(records)
      const nextAuto = earliestAutoContinue(records)
      const deliveryMs = nextDelivery === undefined ? Number.POSITIVE_INFINITY : Date.parse(nextDelivery.dueAt)
      const autoMs = nextAuto === undefined ? Number.POSITIVE_INFINITY : Date.parse(nextAuto.autoContinue.nextAttemptAt)
      const nextMs = Math.min(deliveryMs, autoMs)
      if (seq !== this.armSeq || this.stopping || !Number.isFinite(nextMs)) return
      const delay = timerDelay(nextMs, Date.now())
      const timerService = timerOf(this.ctx)
      if (timerService === undefined) throw new Error('DSH timer service is unavailable')
      this.timer = timerService.timeout(() => {
        this.timer = undefined
        void this.pump()
      }, delay)
    } catch (error) {
      this.ctx.logger?.warn?.('dsh-scheduled-message: arming the delivery timer failed: ' + messageOf(error))
    }
  }

  /** Run one delivery task after every earlier one, keeping the chain settled. */
  exclusive(task) {
    const run = () => Promise.resolve().then(task)
    const next = this.chain.then(run, run)
    this.chain = next.then(() => undefined, () => undefined)
    return next
  }

  /** Deliver whatever is due now, then re-arm. */
  pump() {
    return this.exclusive(() => this.runDue()).catch((error) => {
      this.ctx.logger?.warn?.('dsh-scheduled-message: delivery pass failed: ' + messageOf(error))
    })
  }

  /** Deliver every record whose instant has passed, then re-arm. */
  async runDue() {
    if (this.stopping) return
    const now = Date.now()
    const due = (await this.records())
      .filter((record) => (record.status === 'pending' || record.status === 'sending') && Date.parse(record.dueAt) <= now)
      .sort((left, right) => Date.parse(left.dueAt) - Date.parse(right.dueAt))
    for (const record of due) {
      if (this.stopping) return
      await this.deliver(record.id)
    }
    const nowAuto = Date.now()
    const autoDue = (await this.records())
      .filter((record) => record.status === 'sent'
        && record.autoContinue?.state === 'waiting'
        && Date.parse(record.autoContinue.nextAttemptAt) <= nowAuto)
      .sort((left, right) => Date.parse(left.autoContinue.nextAttemptAt) - Date.parse(right.autoContinue.nextAttemptAt))
    for (const record of autoDue) {
      if (this.stopping) return
      await this.sendAutoContinue(record.id)
    }
    await this.prune(await this.table())
    await this.rearm()
  }

  /**
   * Open the conversation a kind-new record names, once.
   *
   * The new session id is written to the record before the message is prompted:
   * a crash between the two leaves a record that already names its conversation,
   * so the next attempt reuses it instead of opening a second one.
   * @param record - the record, already marked sending.
   * @param table - the record table.
   * @returns the record, now carrying a session id.
   */
  async ensureSession(record, table) {
    if (record.target.kind !== 'new' || record.sessionId !== undefined) return record
    const target = record.target
    const missing = await missingWorkspace(this, target)
    if (missing !== null) throw new Error(missing)
    // The two fields are exclusive on the wire: a named workspace already fixes
    // the directory, and cwd is only the fallback destination.
    const request = target.workspaceId === undefined ? { cwd: target.cwd } : { workspaceId: target.workspaceId }
    const created = await this.ctx.sessionController.create(request)
    const sessionId = typeof created?.sessionId === 'string' && created.sessionId.length > 0
      ? created.sessionId
      : undefined
    if (sessionId === undefined) throw new Error('the new conversation could not be created')
    const stored = parseRecord({ ...record, sessionId, updatedAt: nextUpdatedAt(record.updatedAt, Date.now()) })
    await table.put(record.id, stored)
    return stored
  }

  /**
   * Refuse a record whose conversation DSH has archived.
   *
   * The check is best-effort: without a workspace registry the delivery is
   * attempted and any refusal from the Session service is recorded instead.
   * @param record - the record about to be delivered.
   */
  async assertReachable(record) {
    const sessionId = resolveSessionId(record)
    if (sessionId === undefined) return
    const archived = await this.archivedSessionIds()
    if (archived.includes(sessionId)) {
      throw new Error('the conversation this message was scheduled for was archived')
    }
  }

  /** Build the wire content of one record, re-reading every stored attachment. */
  async content(record, signal) {
    const content = []
    if (record.text.length > 0) content.push({ type: 'text', text: record.text })
    for (const ref of record.images) {
      const stored = await this.ctx.attachments.readImage(ref, signal)
      content.push({
        type: 'image',
        mediaType: stored.ref.mediaType,
        data: Buffer.from(stored.data).toString('base64'),
        ...(ref.name === undefined ? {} : { name: ref.name }),
      })
    }
    const sessionId = resolveSessionId(record)
    for (const ref of record.files) {
      const uploaded = await this.ctx.fileUploads.uploadStream({
        sessionId,
        data: this.ctx.attachments.readFileStream(ref, signal),
        signal,
        ...(ref.name === undefined ? {} : { name: ref.name }),
      })
      content.push({ type: 'file', receiptId: uploaded.receiptId })
    }
    return content
  }

  /**
   * Deliver one record.
   *
   * The request id is derived from the record id, so a retry after a crash
   * cannot deliver the same message twice: the Session inbox refuses a repeated
   * request id. Nothing thrown here escapes: a failure becomes a failed record
   * with a readable reason.
   * @param id - record id.
   * @returns the settled record, or undefined when it no longer exists.
   */
  async deliver(id) {
    const table = await this.table()
    const record = table.get(id)
    if (record === undefined) return undefined
    if (record.status !== 'pending' && record.status !== 'sending') return record
    this.delivering.add(id)
    const sending = parseRecord({ ...record, status: 'sending', updatedAt: nextUpdatedAt(record.updatedAt, Date.now()) })
    await table.put(id, sending)
    const signal = AbortSignal.timeout(DELIVERY_TIMEOUT_MS)
    let current = sending
    let watch
    try {
      current = await this.ensureSession(sending, table)
      await this.assertReachable(current)
      const content = await this.content(current, signal)
      if (current.autoContinue?.state === 'armed') {
        watch = this.addWatch(current, 'dsm-' + current.id, 'original', undefined)
      }
      await this.ctx.sessionController.prompt({
        requestId: 'dsm-' + current.id,
        sessionId: resolveSessionId(current),
        mode: 'queue',
        content,
        clientTimeZone: current.timeZone,
      }, signal)
      // A freshly accepted scheduled message is newer input for the
      // conversation. Cancel guards that were waiting to retry an older task
      // before this delivery pass can advance to them.
      const deliveredSession = resolveSessionId(current)
      if (deliveredSession !== undefined) {
        await this.cancelWaiting(deliveredSession, 'another message entered the conversation')
      }
      const settledMs = Date.now()
      // DSH accepts the prompt into the conversation's queue and reports nothing
      // about when the turn starts or finishes, so `sent` records acceptance —
      // the last fact the plugin can observe. The UI calls that state Accepted
      // and never claims the message was sent (docs/DETAIL.md §3.6).
      const sent = parseRecord({
        ...current,
        status: 'sent',
        sentAt: new Date(settledMs).toISOString(),
        updatedAt: nextUpdatedAt(current.updatedAt, settledMs),
        late: isLate(Date.parse(current.dueAt), settledMs),
      })
      await table.put(id, sent)
      return sent
    } catch (error) {
      if (watch !== undefined) this.dropWatch(watch)
      const failed = parseRecord({
        ...current,
        status: 'failed',
        updatedAt: nextUpdatedAt(current.updatedAt, Date.now()),
        error: describeError(error),
      })
      await table.put(id, failed)
      this.ctx.logger?.warn?.('dsh-scheduled-message: delivery of ' + id + ' failed: ' + failed.error)
      return failed
    } finally {
      this.delivering.delete(id)
      void this.rearm()
    }
  }

  /**
   * Send one due automatic continuation and watch the turn it opens.
   *
   * The attempt is reserved durably before the prompt is issued, and the
   * request id names that attempt, so a retry of this call cannot create a
   * second copy. Acceptance only queues the prompt; the guard stays `sending`
   * until the watched turn's durable ending arrives.
   * @param id - record id.
   * @returns the updated record, or undefined when it no longer exists.
   */
  async sendAutoContinue(id) {
    const table = await this.table()
    const record = table.get(id)
    const auto = record?.autoContinue
    if (record === undefined || auto === undefined) return undefined
    if (record.status !== 'sent' || auto.state !== 'waiting' || auto.attempts >= auto.max) return record
    const sessionId = resolveSessionId(record)
    if (sessionId === undefined) return record
    const now = Date.now()
    const attempt = auto.attempts + 1
    const requestId = 'dsm-auto-' + record.id + '-' + String(attempt)
    const { nextAttemptAt: _next, ...rest } = auto
    const sending = parseRecord({
      ...record,
      autoContinue: { ...rest, state: 'sending', attempts: attempt },
      updatedAt: nextUpdatedAt(record.updatedAt, now),
    })
    await table.put(id, sending)
    const watch = this.addWatch(sending, requestId, 'auto', attempt)
    const signal = AbortSignal.timeout(DELIVERY_TIMEOUT_MS)
    try {
      await this.ctx.sessionController.prompt({
        requestId,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: CONTINUE_PROMPT }],
        clientTimeZone: sending.timeZone,
      }, signal)
      return sending
    } catch (error) {
      if (watch !== undefined) this.dropWatch(watch)
      const failedAt = Date.now()
      const detail = describeError(error)
      let next
      if (attempt < sending.autoContinue.max) {
        next = {
          ...sending.autoContinue,
          state: 'waiting',
          nextAttemptAt: new Date(failedAt + autoContinueRetryDelayMs(attempt)).toISOString(),
          detail,
        }
      } else {
        next = { ...sending.autoContinue, state: 'exhausted', detail }
      }
      const failed = parseRecord({
        ...sending,
        autoContinue: next,
        updatedAt: nextUpdatedAt(sending.updatedAt, failedAt),
      })
      await table.put(id, failed)
      this.ctx.logger?.warn?.('dsh-scheduled-message: automatic continuation of ' + id + ' failed: ' + detail)
      return failed
    }
  }

  /** Create one durable record from an already validated request. */
  async createRecord(validated, images, files) {
    const table = await this.table()
    const nowIso = new Date().toISOString()
    const record = parseRecord({
      id: randomUUID(),
      // The validated destination is stored as it arrived: parseRecord mirrors a
      // session target's id into sessionId, and a new-conversation target owns no
      // session until delivery opens one.
      target: validated.target,
      dueAt: validated.dueAt,
      timeZone: validated.timeZone,
      text: validated.text,
      images,
      files,
      createdAt: nowIso,
      updatedAt: nowIso,
      status: 'pending',
      ...(validated.autoContinue === null || validated.autoContinue === undefined
        ? {}
        : { autoContinue: { max: validated.autoContinue, attempts: 0, state: 'armed' } }),
    })
    await table.put(record.id, record)
    return record
  }

  /** Count the records that still hold a timer obligation. */
  async pendingCount() {
    return (await this.records()).filter((record) => record.status === 'pending').length
  }
}

/**
 * Compose the JSON view of one record for the browser half.
 * @param record - one stored record.
 * @param targetLabel - best-effort destination names, when the caller resolved them.
 * @returns the wire record.
 */
function publicRecord(record, targetLabel) {
  const sessionId = resolveSessionId(record)
  return {
    id: record.id,
    target: { ...record.target },
    ...(sessionId === undefined ? {} : { sessionId }),
    dueAt: record.dueAt,
    timeZone: record.timeZone,
    text: record.text,
    images: record.images.map(ref => ({ ...ref })),
    files: record.files.map(ref => ({ ...ref })),
    imageCount: record.images.length,
    fileCount: record.files.length,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.sentAt === undefined ? {} : { sentAt: record.sentAt }),
    ...(record.late === undefined ? {} : { late: record.late }),
    ...(record.error === undefined ? {} : { error: record.error }),
    ...(record.autoContinue === undefined ? {} : { autoContinue: { ...record.autoContinue } }),
    ...(targetLabel === undefined ? {} : { targetLabel }),
  }
}

/**
 * Apply one allowed status change under the serialized delivery chain.
 * @param scheduler - owning store.
 * @param id - record id.
 * @param change - projection returning the patch, or null when the status forbids it.
 */
async function settleMutation(scheduler, id, change) {
  return await scheduler.exclusive(async () => {
    const table = await scheduler.table()
    const record = table.get(id)
    if (record === undefined) return jsonError(CODES.notFound, 'That scheduled message no longer exists.')
    const patch = change(record)
    if (patch === null) return jsonError(CODES.notPending, 'That message is no longer waiting to be sent.')
    const next = parseRecord({ ...record, ...patch, updatedAt: nextUpdatedAt(record.updatedAt, Date.now()) })
    if (next.status === 'cancelled') scheduler.dropWatchesForRecord(id)
    await table.put(id, next)
    await scheduler.rearm()
    return jsonOk({ message: publicRecord(next) })
  })
}

/**
 * Refuse a new-conversation target whose workspace is gone.
 *
 * A build without a workspace registry cannot answer, so the check stays
 * best-effort there and the delivery is attempted as before.
 * @param scheduler - owning store.
 * @param target - one validated delivery target.
 * @returns the reason it cannot be reached, or null when it still can.
 */
async function missingWorkspace(scheduler, target) {
  if (target.kind !== 'new' || target.workspaceId === undefined) return null
  const workspaces = await scheduler.workspaces()
  if (workspaces.length === 0) return null
  if (workspaces.some(workspace => workspace.id === target.workspaceId)) return null
  return 'the workspace this message was addressed to no longer exists'
}

/**
 * Validate and commit one create request.
 *
 * A session target resolves its agent now, because the conversation exists. A
 * new-conversation target does not: creating it here would leave an empty
 * conversation behind every cancelled message, so the workspace is only checked
 * and the conversation is opened at delivery time. When it carries staged
 * files, the conversation that uploaded them is resolved instead, because a
 * receipt is memory-only and cannot be read back at delivery.
 * @param scheduler - owning store.
 * @param body - untrusted JSON body.
 */
async function handleCreate(scheduler, body) {
  const validated = validateCreateRequest(body, Date.now())
  if (validated.ok !== true) return jsonError(validated.code, validated.message)
  const request = validated.value
  const target = request.target

  let agent
  // A new-conversation target resolves the conversation that uploaded its file
  // receipts into its own variable, so the session path's agent is untouched.
  let sourceAgent
  if (target.kind === 'session') {
    try {
      const resolved = await scheduler.ctx.sessionController.resolveAgent(request.sessionId)
      if (resolved === null || typeof resolved !== 'object' || 'error' in resolved) {
        return jsonError(CODES.unknownSession, 'That conversation is no longer available; reopen it and try again.')
      }
      agent = resolved.agent
      if (agent === undefined) {
        return jsonError(CODES.unknownSession, 'That conversation is no longer available; reopen it and try again.')
      }
    } catch (error) {
      return jsonError(CODES.unknownSession, describeError(error))
    }
  } else {
    // A destination that is already gone is a validation failure now, not a
    // delivery failure left to rot until the due instant.
    const missing = await missingWorkspace(scheduler, target)
    if (missing !== null) return jsonError(CODES.unknownWorkspace, missing)
    // A staged receipt belongs to the conversation that uploaded it, not to the
    // conversation this message will open. It is resolved here, while it is
    // still in memory, and only the durable ref is stored; delivery re-uploads
    // that ref into the conversation it opens.
    if (request.fileReceipts.length > 0) {
      try {
        const resolved = await scheduler.ctx.sessionController.resolveAgent(request.sourceSessionId)
        if (resolved === null || typeof resolved !== 'object' || 'error' in resolved
          || resolved.agent === undefined) {
          return jsonError(CODES.unknownSession, 'That conversation is no longer available; reopen it and try again.')
        }
        sourceAgent = resolved.agent
      } catch (error) {
        return jsonError(CODES.unknownSession, describeError(error))
      }
    }
  }

  if (request.repeat !== null) {
    if (scheduler.schedule === undefined) {
      return jsonError(CODES.repeatUnavailable, 'Repeating messages need the Automation service in this profile.')
    }
    let rrule
    try {
      rrule = buildRrule({ repeat: request.repeat, instantMs: request.dueMs, timeZone: request.timeZone })
    } catch (error) {
      return jsonError(CODES.invalidRequest, describeError(error))
    }
    try {
      const task = await scheduler.schedule.create({
        title: summariseTitle(request.text) || 'Scheduled message',
        prompt: request.text,
        timing: { kind: 'rrule', rrule },
        target: { kind: 'session', sessionId: request.sessionId },
      })
      return jsonOk({ kind: 'automation', taskId: String(task?.id ?? ''), rrule })
    } catch (error) {
      return jsonError(CODES.invalidRequest, describeError(error))
    }
  }

  if (await scheduler.pendingCount() >= MAX_PENDING) {
    return jsonError(CODES.tooManyPending, 'At most ' + MAX_PENDING + ' messages may wait to be sent.')
  }

  let images = []
  if (request.images.length > 0) {
    try {
      images = await scheduler.ctx.attachments.saveImages(request.images.map(image => ({
        data: Buffer.from(image.data, 'base64'),
        mediaType: image.mediaType,
        ...(image.name === undefined ? {} : { name: image.name }),
      })))
    } catch (error) {
      return jsonError(CODES.invalidImages, describeError(error))
    }
  }

  const files = []
  const receiptAgent = target.kind === 'session' ? agent : sourceAgent
  for (const receiptId of request.fileReceipts) {
    const staged = scheduler.ctx.fileUploads.resolve(receiptAgent, receiptId)
    if (staged === undefined || staged.type !== 'file') {
      return jsonError(CODES.unknownReceipt, 'One of the attached files is no longer available; attach it again.')
    }
    files.push(staged.attachment)
  }

  try {
    const record = await scheduler.createRecord(request, images, files)
    await scheduler.rearm()
    return jsonOk({ kind: 'once', message: publicRecord(record) })
  } catch (error) {
    return jsonError(CODES.internal, describeError(error))
  }
}

/**
 * Read the scope one tab request asks for.
 *
 * /list-all and /clear-history share this reading, so the Clear history button
 * can only ever clear what the list it sits on was showing.
 * @param url - parsed request URL.
 * @returns one scope value, or an error envelope.
 */
function readListScope(url) {
  const scope = url.searchParams.get('scope') ?? 'all'
  if (scope !== 'all' && scope !== 'workspace') {
    return { error: jsonError(CODES.invalidRequest, 'scope must be all or workspace.') }
  }
  const workspaceId = url.searchParams.get('workspaceId')
  if (scope === 'workspace' && (workspaceId === null || workspaceId.length === 0)) {
    return { error: jsonError(CODES.invalidRequest, 'A workspaceId query parameter is required for scope=workspace.') }
  }
  return scope === 'all' ? { kind: 'all' } : { kind: 'workspace', workspaceId }
}

/**
 * The records one scope selects, whatever their status.
 *
 * An unknown workspace selects nothing, exactly like the tab does.
 * @param scheduler - owning store.
 * @param scope - a value from readListScope.
 * @returns the records the scope covers.
 */
async function recordsInScope(scheduler, scope) {
  const records = await scheduler.records()
  if (scope.kind === 'all') return records
  const workspace = (await scheduler.workspaces()).find(candidate => candidate.id === scope.workspaceId)
  if (workspace === undefined) return []
  const sessionIds = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
  return records.filter((record) => {
    const resolved = resolveSessionId(record)
    if (resolved !== undefined) return sessionIds.includes(resolved)
    return record.target.kind === 'new' && record.target.workspaceId === scope.workspaceId
  })
}
/**
 * Remove every finished entry the Scheduled tab's scope covers.
 *
 * Only records that already settled — delivered (`sent`) or given up
 * (`cancelled`) — are deleted. A message still waiting, one left `sending` by a
 * crash, or one that failed and waits for Retry always survives, so clearing
 * history can never cancel a delivery or hide work that still needs attention.
 * Nothing else is touched: conversations keep the messages they received, and an
 * Automation task is a rule in another service, not a record here.
 * @param scheduler - owning store.
 * @param request - inbound request carrying scope and an optional workspaceId.
 */
async function handleClearHistory(scheduler, request) {
  const url = new URL(request.url, 'http://localhost')
  const scope = readListScope(url)
  if (scope.error !== undefined) return scope.error
  // Old clients never sent this parameter, so their request and response keep
  // exactly their old meaning. A client that can display settled follow-ups
  // explicitly opts in to clearing them in the same scope.
  const includeFollowups = url.searchParams.get('includeFollowups') === 'true'
  return await scheduler.exclusive(async () => {
    const table = await scheduler.table()
    const ids = historyTargets(await recordsInScope(scheduler, scope))
    for (const id of ids) await table.delete(id)
    if (!includeFollowups) return jsonOk({ removed: ids.length })
    const followups = scheduler.followups
    if (followups === undefined) return jsonOk({ removed: ids.length, followupsRemoved: 0, followupsFailed: 0, followupsUnavailable: true })
    const settled = await followups.clearSettled(scope)
    return jsonOk({
      removed: ids.length,
      followupsRemoved: settled.removed,
      ...(settled.failed > 0 ? { followupsFailed: settled.failed } : {}),
      ...(settled.unavailable === true ? { followupsUnavailable: true } : {}),
    })
  })
}

/**
 * Read the record selection the composer strip asks for.
 * @param scheduler - owning store.
 * @param request - inbound request carrying the sessionId query parameter.
 */
async function handleList(scheduler, request) {
  const url = new URL(request.url, 'http://localhost')
  const sessionId = url.searchParams.get('sessionId')
  if (sessionId === null || sessionId.length === 0) {
    return jsonError(CODES.invalidRequest, 'A sessionId query parameter is required.')
  }
  const now = Date.now()
  const items = (await scheduler.records())
    .filter((record) => resolveSessionId(record) === sessionId)
    .filter((record) => record.status === 'pending' || record.status === 'failed' || record.status === 'sending'
      || autoContinueUnresolved(record)
      || (record.status === 'sent' && now - Date.parse(record.sentAt ?? record.updatedAt) <= SENT_WINDOW_MS))
    .sort((left, right) => Date.parse(left.dueAt) - Date.parse(right.dueAt))
  return jsonOk({ items: items.map(record => publicRecord(record)), now })
}

/**
 * List every scheduled message the Scheduled tab shows.
 * @param scheduler - owning store.
 * @param request - inbound request carrying scope and an optional workspaceId.
 */
async function handleListAll(scheduler, request) {
  const url = new URL(request.url, 'http://localhost')
  const scope = readListScope(url)
  if (scope.error !== undefined) return scope.error
  const now = Date.now()
  const scoped = await recordsInScope(scheduler, scope)
  // finished counts exactly what /clear-history would delete, so the button
  // follows it even when the 24 h window keeps those rows off the list.
  const finished = historyTargets(scoped).length
  const records = scoped.filter(record => listedInTab(record, now))
  const ordered = sortPendingRecords(records)
  const labels = await scheduler.labels(ordered)
  return jsonOk({ items: ordered.map((record, index) => publicRecord(record, labels[index])), now, finished })
}

/**
 * Read one record for the editor, whatever its status.
 * @param scheduler - owning store.
 * @param request - inbound request carrying the id query parameter.
 */
async function handleGet(scheduler, request) {
  const url = new URL(request.url, 'http://localhost')
  const id = url.searchParams.get('id')
  if (id === null || id.length === 0) return jsonError(CODES.invalidId, 'An id query parameter is required.')
  const record = (await scheduler.table()).get(id)
  if (record === undefined) return jsonError(CODES.notFound, 'That scheduled message no longer exists.')
  const labels = await scheduler.labels([record])
  return jsonOk({ message: publicRecord(record, labels[0]), now: Date.now() })
}

/**
 * Give one exhausted guard a fresh single-attempt budget and make it due now.
 *
 * The user makes this choice explicitly after seeing that the previous budget
 * ran out, so the next continuation is scheduled without another backoff wait.
 * @param scheduler - owning store.
 * @param request - inbound request carrying `{ id }`.
 */
async function handleContinueMore(scheduler, request) {
  const body = await readJsonBody(request, 4096)
  if (body.ok !== true || typeof body.value?.id !== 'string' || body.value.id.length === 0) {
    return jsonError(CODES.invalidRequest, 'A record id is required.')
  }
  return await scheduler.exclusive(async () => {
    const table = await scheduler.table()
    const record = table.get(body.value.id)
    if (record === undefined) return jsonError(CODES.notFound, 'That scheduled message no longer exists.')
    const auto = record.autoContinue
    if (auto === undefined) {
      return jsonError(CODES.notAuto, 'This message does not have auto-continue enabled.')
    }
    if (record.status !== 'sent' || auto.state !== 'exhausted') {
      return jsonError(CODES.notExhausted, 'Auto-continue is not waiting for your decision.')
    }
    if (auto.max >= AUTO_CONTINUE_MAX_CAP) {
      return jsonError(CODES.autoLimit, 'Auto-continue has reached its limit for this message.')
    }
    const now = Date.now()
    const next = parseRecord({
      ...record,
      autoContinue: {
        ...auto,
        max: auto.max + 1,
        state: 'waiting',
        nextAttemptAt: new Date(now).toISOString(),
      },
      updatedAt: nextUpdatedAt(record.updatedAt, now),
    })
    await table.put(record.id, next)
    await scheduler.rearm()
    return jsonOk({ message: publicRecord(next) })
  })
}

/**
 * Stop an active guard or dismiss an exhausted one.
 *
 * A turn already running is not cancelled: the conversation keeps its normal
 * Stop control. This only removes the plugin's obligation to continue it.
 * @param scheduler - owning store.
 * @param request - inbound request carrying `{ id }`.
 */
async function handleAutoStop(scheduler, request) {
  const body = await readJsonBody(request, 4096)
  if (body.ok !== true || typeof body.value?.id !== 'string' || body.value.id.length === 0) {
    return jsonError(CODES.invalidRequest, 'A record id is required.')
  }
  return await scheduler.exclusive(async () => {
    const table = await scheduler.table()
    const record = table.get(body.value.id)
    if (record === undefined) return jsonError(CODES.notFound, 'That scheduled message no longer exists.')
    const auto = record.autoContinue
    if (auto === undefined) {
      return jsonError(CODES.notAuto, 'This message does not have auto-continue enabled.')
    }
    const active = record.status === 'sent'
      && (auto.state === 'armed' || auto.state === 'waiting' || auto.state === 'sending' || auto.state === 'exhausted')
    if (!active) return jsonError(CODES.notActive, 'Auto-continue is not active for this message.')
    scheduler.dropWatchesForRecord(record.id)
    const { nextAttemptAt: _next, ...rest } = auto
    const stopped = parseRecord({
      ...record,
      autoContinue: { ...rest, state: 'stopped', detail: 'stopped by user' },
      updatedAt: nextUpdatedAt(record.updatedAt, Date.now()),
    })
    await table.put(record.id, stopped)
    await scheduler.rearm()
    return jsonOk({ message: publicRecord(stopped) })
  })
}

/**
 * Merge one edit into a pending record.
 *
 * The stored record is re-read inside the delivery chain, so a concurrent edit
 * is refused by expectedUpdatedAt instead of being overwritten; the merged
 * result is re-validated as a whole, because only it can tell whether the
 * message still has something to send.
 * @param scheduler - owning store.
 * @param request - inbound request carrying the edit.
 */
async function handleUpdate(scheduler, request) {
  const body = await readJsonBody(request, MAX_CREATE_BODY_BYTES)
  if (body.ok !== true) {
    if (body.code === 'body-too-large') return jsonError(CODES.bodyTooLarge, 'That message is too large to save.')
    return jsonError(CODES.invalidRequest, 'The request body could not be read.')
  }
  const validated = validateUpdateRequest(body.value, Date.now())
  if (validated.ok !== true) return jsonError(validated.code, validated.message)
  const changes = validated.value
  return await scheduler.exclusive(async () => {
    const table = await scheduler.table()
    const record = table.get(changes.id)
    if (record === undefined) return jsonError(CODES.notFound, 'That scheduled message no longer exists.')
    if (record.status !== 'pending') return jsonError(CODES.notPending, 'That message is no longer waiting to be sent.')
    if (record.updatedAt !== changes.expectedUpdatedAt) {
      return jsonError(CODES.conflict, 'This message changed in another tab; reopen it and save again.')
    }

    let images = record.images
    if (changes.addImages !== undefined) {
      try {
        const added = await scheduler.ctx.attachments.saveImages(changes.addImages.map(image => ({
          data: Buffer.from(image.data, 'base64'),
          mediaType: image.mediaType,
          ...(image.name === undefined ? {} : { name: image.name }),
        })))
        images = [...images, ...added]
      } catch (error) {
        return jsonError(CODES.invalidImages, describeError(error))
      }
    }

    let files = record.files
    if (changes.addFileIds !== undefined) {
      for (const fileId of changes.addFileIds) {
        const staged = scheduler.stagedFile(fileId)
        if (staged !== undefined) {
          files = [...files, { attachmentId: fileId, name: staged.name, bytes: staged.bytes }]
          continue
        }
        const existing = record.files.find(file => file.attachmentId === fileId)
        if (existing === undefined) {
          return jsonError(CODES.unknownFile, 'One of the attached files is no longer available; attach it again.')
        }
        files = [...files, existing]
      }
    }

    if (changes.removeAttachmentIds !== undefined) {
      const removing = new Set(changes.removeAttachmentIds)
      images = images.filter(ref => !removing.has(ref.attachmentId))
      files = files.filter(ref => !removing.has(ref.attachmentId))
    }

    const merged = {
      ...record,
      ...(changes.text === undefined ? {} : { text: changes.text }),
      ...(changes.dueAt === undefined ? {} : { dueAt: changes.dueAt }),
      ...(changes.target === undefined ? {} : { target: changes.target }),
      images,
      files,
    }
    if (changes.target !== undefined) {
      if (changes.target.kind === 'session') merged.sessionId = changes.target.sessionId
      else delete merged.sessionId
    }
    if (changes.autoContinue !== undefined) {
      if (changes.autoContinue === null) delete merged.autoContinue
      else merged.autoContinue = { max: changes.autoContinue, attempts: 0, state: 'armed' }
    }

    const checked = validateMerged(merged, scheduler.ctx.attachments?.imageLimits)
    if (checked.ok !== true) return jsonError(checked.code, checked.message)

    const next = parseRecord({ ...merged, updatedAt: nextUpdatedAt(record.updatedAt, Date.now()) })
    await table.put(changes.id, next)
    await scheduler.rearm()
    return jsonOk({ message: publicRecord(next), now: Date.now() })
  })
}

/**
 * Store one uploaded file and stage it for a later update.
 * @param scheduler - owning store.
 * @param request - inbound request whose body is the file.
 */
async function handleUpload(scheduler, request) {
  const url = new URL(request.url, 'http://localhost')
  if (request.body === null || request.body === undefined) {
    return jsonError(CODES.invalidRequest, 'An upload needs a request body.')
  }
  const name = url.searchParams.get('name')
  const counter = { bytes: 0 }
  const signal = AbortSignal.timeout(DELIVERY_TIMEOUT_MS)
  try {
    scheduler.pruneStaged()
    const ref = await scheduler.ctx.attachments.saveFileStream({
      data: countingChunks(requestChunks(request.body), counter),
      signal,
      ...(name === null || name.length === 0 ? {} : { name }),
    })
    if (ref.bytes === 0 || counter.bytes === 0) return jsonError(CODES.emptyBody, 'That file is empty.')
    scheduler.stage(ref)
    return jsonOk({ fileId: ref.attachmentId, name: ref.name, bytes: ref.bytes })
  } catch (error) {
    return jsonError(CODES.internal, describeError(error))
  }
}

/**
 * Serve one stored image of one record.
 * @param scheduler - owning store.
 * @param request - inbound request carrying id and attachmentId.
 */
async function handleThumb(scheduler, request) {
  const url = new URL(request.url, 'http://localhost')
  const id = url.searchParams.get('id')
  const attachmentId = url.searchParams.get('attachmentId')
  if (id === null || id.length === 0 || attachmentId === null || attachmentId.length === 0) {
    return jsonError(CODES.invalidRequest, 'id and attachmentId query parameters are required.')
  }
  const record = (await scheduler.table()).get(id)
  if (record === undefined) return jsonError(CODES.notFound, 'That scheduled message no longer exists.', 404)
  const ref = record.images.find(image => image.attachmentId === attachmentId)
  if (ref === undefined) return jsonError(CODES.notFound, 'That image is not attached to this message.', 404)
  try {
    const stored = await scheduler.ctx.attachments.readImage(ref)
    const bytes = stored?.data
    if (bytes === undefined) return jsonError(CODES.notFound, 'That image is no longer stored.', 404)
    return new Response(bytes, {
      status: 200,
      headers: {
        'content-type': stored.ref?.mediaType ?? ref.mediaType,
        'cache-control': THUMB_CACHE_CONTROL,
      },
    })
  } catch (error) {
    return jsonError(CODES.notFound, describeError(error), 404)
  }
}

/** One session row in a `/targets` workspace, joined with its summary when present. */
function targetSessionRow(sessionId, summaries) {
  const summary = summaries?.get(sessionId)
  const title = typeof summary?.title === 'string' && summary.title.length > 0 ? summary.title : undefined
  return {
    id: sessionId,
    label: title ?? shortId(sessionId),
    ...(title === undefined ? {} : { title }),
    ...(Number.isFinite(summary?.updatedAt) ? { updatedAt: summary.updatedAt } : {}),
    ...(typeof summary?.blank === 'boolean' ? { blank: summary.blank } : {}),
    ...(typeof summary?.running === 'boolean' ? { running: summary.running } : {}),
  }
}

/** Newest first; sessions without an activity instant keep their relative order at the end. */
function sortTargetSessions(sessions) {
  sessions.sort((left, right) => {
    const leftMs = Number.isFinite(left.updatedAt) ? left.updatedAt : -1
    const rightMs = Number.isFinite(right.updatedAt) ? right.updatedAt : -1
    return rightMs - leftMs
  })
}

/** Path spelling used only to compare a verified header cwd with registry paths. */
function comparableWorkspacePath(value) {
  if (typeof value !== 'string') return null
  let text = value.trim().replace(/\\/g, '/')
  if (text.length === 0) return null
  while (text.length > 1 && text.endsWith('/')) text = text.slice(0, -1)
  return process.platform === 'win32' ? text.toLowerCase() : text
}

/**
 * Read one real session header without mutating workspace membership.
 *
 * Live sessions are checked first so a just-created conversation resolves even
 * when the registry's startup/live path index momentarily omitted it. Stored
 * snapshots are the fallback for closed conversations. Only a successful full
 * persistence listing may prove that an absent conversation is unknown.
 * @param scheduler - owning store.
 * @param sessionId - conversation to verify.
 * @returns `{ status: 'found', header }`, `{ status: 'missing' }`, or unavailable.
 */
async function targetSessionHeader(scheduler, sessionId) {
  let exhaustive = false
  try {
    const sessions = scheduler.ctx.get('sessions')
    if (sessions !== undefined && sessions !== null && typeof sessions.get === 'function') {
      try {
        const session = sessions.get(sessionId)
        if (isRecord(session?.header) && session.header.id === sessionId) {
          return { status: 'found', header: session.header }
        }
      } catch (error) {
        scheduler.ctx.logger?.warn?.('dsh-scheduled-message: reading a live session header failed: ' + messageOf(error))
      }
    }
  } catch (error) {
    scheduler.ctx.logger?.warn?.('dsh-scheduled-message: reading the sessions service failed: ' + messageOf(error))
  }
  try {
    const persistence = scheduler.ctx.get('sessionPersistence')
    if (persistence !== undefined && persistence !== null && typeof persistence.list === 'function') {
      try {
        const snapshots = await persistence.list()
        if (Array.isArray(snapshots)) {
          exhaustive = true
          for (const snapshot of snapshots) {
            if (isRecord(snapshot?.header) && snapshot.header.id === sessionId) {
              return { status: 'found', header: snapshot.header }
            }
          }
        }
      } catch (error) {
        scheduler.ctx.logger?.warn?.('dsh-scheduled-message: reading stored session headers failed: ' + messageOf(error))
      }
    }
  } catch (error) {
    scheduler.ctx.logger?.warn?.('dsh-scheduled-message: reading the session persistence service failed: ' + messageOf(error))
  }
  if (exhaustive) return { status: 'missing' }
  return { status: 'unavailable' }
}

/**
 * Add one verified-missing session to the workspace its header cwd names.
 *
 * Unknown, archived and ambiguous cases never fabricate or move membership.
 * The returned code is additive resolution metadata for the browser.
 */
async function resolveMissingTargetSession(scheduler, sessionId, archived, items, summaries) {
  if (archived.includes(sessionId)) return 'archived'
  const lookup = await targetSessionHeader(scheduler, sessionId)
  if (lookup.status === 'unavailable') return 'unavailable'
  if (lookup.status !== 'found') return 'not-found'
  const cwd = comparableWorkspacePath(lookup.header?.cwd)
  if (cwd === null) return 'not-found'
  const matches = items.filter(item => comparableWorkspacePath(item.path) === cwd)
  if (matches.length === 0) return 'not-found'
  if (matches.length > 1) return 'ambiguous'
  const workspace = matches[0]
  if (workspace.sessions.some(session => session.id === sessionId)) return 'listed'
  workspace.sessions.push(targetSessionRow(sessionId, summaries))
  sortTargetSessions(workspace.sessions)
  return 'resolved'
}

/**
 * Name every destination the editor offers.
 *
 * The response keeps `workspaces` and every existing field unchanged for old
 * clients, adds `registryAvailable` so failure is distinguishable from an empty
 * registry, and accepts an optional `sessionId` lookup hint. The hint only adds
 * that conversation when a real live/stored header verifies its workspace cwd.
 * @param scheduler - owning store.
 * @param request - inbound request, optionally carrying `?sessionId=…`.
 * @returns the workspaces with their non-archived sessions, newest first.
 */
async function handleTargets(scheduler, request) {
  const listing = await scheduler.workspaceListing()
  const archived = await scheduler.archivedSessionIds()
  const summaries = await scheduler.sessionSummaries(AbortSignal.timeout(LIST_TIMEOUT_MS))
  const items = []
  for (const workspace of listing.workspaces) {
    if (typeof workspace.id !== 'string' || workspace.id.length === 0) continue
    const sessionIds = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
    const sessions = []
    for (const sessionId of sessionIds) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) continue
      if (archived.includes(sessionId)) continue
      sessions.push(targetSessionRow(sessionId, summaries))
    }
    sortTargetSessions(sessions)
    items.push({
      id: workspace.id,
      title: typeof workspace.title === 'string' ? workspace.title : '',
      path: typeof workspace.path === 'string' ? workspace.path : '',
      sessions,
    })
  }
  const url = new URL(request?.url ?? '/', 'http://localhost')
  const requested = url.searchParams.get('sessionId')
  let sessionResolution
  if (typeof requested === 'string' && requested.length > 0) {
    if (!listing.available) {
      sessionResolution = 'unavailable'
    } else if (items.some(item => item.sessions.some(session => session.id === requested))) {
      sessionResolution = 'listed'
    } else {
      sessionResolution = await resolveMissingTargetSession(scheduler, requested, archived, items, summaries)
    }
  }
  return jsonOk({
    workspaces: items,
    registryAvailable: listing.available,
    ...(sessionResolution === undefined ? {} : { sessionResolution }),
  })
}

/**
 * Order repeating tasks by title, then id.
 * @param left - one item.
 * @param right - another item.
 * @returns the sort order.
 */
function compareRepeating(left, right) {
  if (left.title !== right.title) return left.title < right.title ? -1 : 1
  if (left.id === right.id) return 0
  return left.id < right.id ? -1 : 1
}

/**
 * Read one stored-as-boolean activity flag.
 * @param entry - one Automation task entry.
 * @returns the flag when the entry carries one, otherwise undefined.
 */
function repeatingEnabled(entry) {
  if (typeof entry.enabled === 'boolean') return entry.enabled
  if (typeof entry.active === 'boolean') return entry.active
  if (entry.status === 'active') return true
  if (entry.status === 'paused' || entry.status === 'ended') return false
  return undefined
}

/**
 * List the repeating tasks the Automation service reports for one session.
 *
 * Read-only and ownership-free: the service is Host-wide, so the tab lists what
 * it reports as session-targeted instead of claiming the tasks this plugin
 * created. A missing service or a failing listing is reported as
 * unavailability rather than an error, so the tab can hide the group.
 * @param scheduler - owning store.
 * @returns the availability flag and at most fifty mapped tasks.
 */
async function handleRepeating(scheduler) {
  const unavailable = { available: false, items: [] }
  const service = scheduler.schedule
  if (service === undefined || service === null || typeof service.list !== 'function') return unavailable
  let listed
  try {
    listed = await service.list({})
  } catch (error) {
    scheduler.ctx.logger?.warn?.('dsh-scheduled-message: listing repeating tasks failed: ' + messageOf(error))
    return unavailable
  }
  const entries = Array.isArray(listed?.items) ? listed.items : []
  const items = []
  for (const entry of entries) {
    if (!isRecord(entry)) continue
    const id = typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : undefined
    const title = typeof entry.title === 'string' && entry.title.length > 0 ? entry.title : undefined
    const target = isRecord(entry.target) ? entry.target : undefined
    const targetSessionId = target !== undefined && target.kind === 'session'
      && typeof target.sessionId === 'string' && target.sessionId.length > 0
      ? target.sessionId
      : undefined
    if (id === undefined || title === undefined || targetSessionId === undefined) continue
    const item = { id, title, targetSessionId }
    if (typeof entry.rrule === 'string' && entry.rrule.length > 0) item.rrule = entry.rrule
    const enabled = repeatingEnabled(entry)
    if (enabled !== undefined) item.enabled = enabled
    items.push(item)
  }
  items.sort(compareRepeating)
  return { available: true, items: items.slice(0, MAX_REPEATING_ITEMS) }
}

/**
 * Register the durable store, the sixteen HTTP routes, turn watchers and the timer.
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  const scheduler = new Scheduler(ctx)

  // `timer` is not injected here: DSH 0.4.0-rc.1 renamed that service to
  // `std:timer` and mixes `timeout` onto Context. timerOf() resolves both
  // layouts so a missing legacy service can never block route registration.
  ctx.inject(['storageDomain', 'sessionController', 'connection', 'attachments', 'fileUploads'], (scope) => {
    scheduler.ctx = scope
    const followups = createFollowupHost(scope, followupCore, {
      domainSpec: followupDomain,
      readJsonBody,
      resolveStagedFile: fileId => scheduler.stagedFile(fileId),
      maxBodyBytes: MAX_CREATE_BODY_BYTES,
      listTimeoutMs: LIST_TIMEOUT_MS,
      deliveryTimeoutMs: DELIVERY_TIMEOUT_MS,
      randomUUID,
    })
    scheduler.followups = followups
    scope.effect(() => () => followups.dispose(), 'dsh-scheduled-message: stop follow-up observers and close their domain')

    scope.effect(() => () => {
      scheduler.stopping = true
      scheduler.armSeq += 1
      scheduler.disarm()
      scheduler.staged.clear()
      const opening = scheduler.opening
      scheduler.opening = undefined
      if (opening !== undefined) {
        void opening.then(handle => handle.domain.close()).catch(() => undefined)
      }
    }, 'dsh-scheduled-message: stop the timer and close the durable domain')

    scope.inject(['schedule'], (scheduleScope) => {
      scheduler.schedule = scheduleScope.schedule
      return () => {
        scheduler.schedule = undefined
      }
    })

    const routes = []

    /**
     * Register one route, turning an unexpected throw into the JSON envelope.
     *
     * A handler rejects with an envelope of its own; this catches only what
     * escapes, so one broken service cannot answer a browser call with a bare
     * transport error.
     * @param route - route definition.
     * @returns the removal callback.
     */
    const mount = (route) => scope.connection.fetch.register({
      ...route,
      fetch: async (request) => {
        try {
          return await route.fetch(request)
        } catch (error) {
          return jsonError(CODES.internal, describeError(error))
        }
      },
    })

    routes.push(mount({
      path: ROUTE_PREFIX + '/create',
      methods: ['POST'],
      requestBody: 'streaming',
      fetch: async (request) => {
        const body = await readJsonBody(request, MAX_CREATE_BODY_BYTES)
        if (body.ok !== true) {
          return jsonError(CODES.invalidRequest, body.code === 'body-too-large'
            ? 'That message is too large to schedule.'
            : 'The request body could not be read.')
        }
        return await handleCreate(scheduler, body.value)
      },
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/list',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => await handleList(scheduler, request),
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/list-all',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => await handleListAll(scheduler, request),
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/clear-history',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => await handleClearHistory(scheduler, request),
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/get',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => await handleGet(scheduler, request),
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/update',
      methods: ['POST'],
      requestBody: 'streaming',
      fetch: async (request) => await handleUpdate(scheduler, request),
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/upload',
      methods: ['POST'],
      requestBody: 'streaming',
      fetch: async (request) => await handleUpload(scheduler, request),
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/thumb',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => await handleThumb(scheduler, request),
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/targets',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => await handleTargets(scheduler, request),
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/repeating',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => jsonOk(await handleRepeating(scheduler)),
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/cancel',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody(request, 4096)
        if (body.ok !== true || typeof body.value?.id !== 'string') {
          return jsonError(CODES.invalidRequest, 'A record id is required.')
        }
        return await settleMutation(scheduler, body.value.id, (record) => (
          record.status === 'pending' || record.status === 'failed'
          // A plugin reload or host crash can leave `sending` behind with no
          // live delivery promise. Allow the user to delete that orphan.
          || (record.status === 'sending' && !scheduler.delivering.has(record.id))
            ? { status: 'cancelled', autoContinue: null }
            : null
        ))
      },
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/reschedule',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody(request, 4096)
        const id = body.ok === true ? body.value?.id : undefined
        const dueAt = body.ok === true ? body.value?.dueAt : undefined
        if (typeof id !== 'string' || typeof dueAt !== 'string') {
          return jsonError(CODES.invalidRequest, 'A record id and an absolute dueAt are required.')
        }
        const dueMs = Date.parse(dueAt)
        if (!Number.isFinite(dueMs)) return jsonError(CODES.invalidRequest, 'dueAt is not a real instant.')
        if (dueMs < Date.now() + MIN_LEAD_MS) {
          return jsonError(CODES.tooSoon, 'Choose a time at least 30 seconds from now.')
        }
        return await settleMutation(scheduler, id, (record) => (
          record.status === 'pending' ? { dueAt: new Date(dueMs).toISOString() } : null
        ))
      },
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/send-now',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody(request, 4096)
        if (body.ok !== true || typeof body.value?.id !== 'string') {
          return jsonError(CODES.invalidRequest, 'A record id is required.')
        }
        const id = body.value.id
        return await scheduler.exclusive(async () => {
          const table = await scheduler.table()
          const record = table.get(id)
          if (record === undefined) return jsonError(CODES.notFound, 'That scheduled message no longer exists.')
          if (record.status !== 'pending' && record.status !== 'failed') {
            return jsonError(CODES.notPending, 'That message is no longer waiting to be sent.')
          }
          const settled = await scheduler.deliver(id)
          return jsonOk({ message: settled === undefined ? null : publicRecord(settled) })
        })
      },
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/retry',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody(request, 4096)
        if (body.ok !== true || typeof body.value?.id !== 'string') {
          return jsonError(CODES.invalidRequest, 'A record id is required.')
        }
        const id = body.value.id
        return await scheduler.exclusive(async () => {
          const table = await scheduler.table()
          const record = table.get(id)
          if (record === undefined) return jsonError(CODES.notFound, 'That scheduled message no longer exists.')
          if (record.status !== 'failed') return jsonError(CODES.notPending, 'Only a failed message can be retried.')
          const nowIso = new Date().toISOString()
          const { error: _error, ...rest } = record
          const pending = parseRecord({
            ...rest,
            status: 'pending',
            dueAt: nowIso,
            updatedAt: nextUpdatedAt(record.updatedAt, Date.now()),
          })
          await table.put(id, pending)
          const settled = await scheduler.deliver(id)
          await scheduler.rearm()
          return jsonOk({ message: settled === undefined ? null : publicRecord(settled) })
        })
      },
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/continue-more',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => await handleContinueMore(scheduler, request),
    }))

    routes.push(mount({
      path: ROUTE_PREFIX + '/auto-stop',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => await handleAutoStop(scheduler, request),
    }))

    // Follow-up sessions: own routes, own storage domain and own observers.
    // The paths below /followups are distinct from every timed-message route.
    routes.push(mount({
      path: ROUTE_PREFIX + '/followups/sources',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => await followups.handleSources(request),
    }))
    routes.push(mount({
      path: ROUTE_PREFIX + '/followups/create',
      methods: ['POST'],
      requestBody: 'streaming',
      fetch: async (request) => await followups.handleCreate(request),
    }))
    routes.push(mount({
      path: ROUTE_PREFIX + '/followups/update',
      methods: ['POST'],
      requestBody: 'streaming',
      fetch: async (request) => await followups.handleUpdate(request),
    }))
    routes.push(mount({
      path: ROUTE_PREFIX + '/followups/list',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => await followups.handleList(request),
    }))
    routes.push(mount({
      path: ROUTE_PREFIX + '/followups/thumb',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => await followups.handleFollowupThumb(request),
    }))
    routes.push(mount({
      path: ROUTE_PREFIX + '/followups/cancel',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => await followups.handleCancel(request),
    }))
    routes.push(mount({
      path: ROUTE_PREFIX + '/followups/retry',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => await followups.handleRetry(request),
    }))
    routes.push(mount({
      path: ROUTE_PREFIX + '/followups/dismiss',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => await followups.handleDismiss(request),
    }))

    scope.effect(() => () => Promise.all(routes.map(remove => remove().catch(() => undefined))),
      'dsh-scheduled-message: remove the HTTP routes')

    // DSH exposes no provider connectivity state to plugins, but the Agent
    // loop publishes these three boundaries: a prompt is claimed for a turn,
    // a queued prompt is removed, and the turn settles with a durable reason.
    const listeners = []
    const listen = (name, handler) => {
      if (typeof scope.on !== 'function') return
      const remove = scope.on(name, handler)
      if (typeof remove === 'function') listeners.push(remove)
    }
    listen('agent/inbox/claimed', payload => scheduler.observeClaimed(payload))
    listen('agent/inbox/discarded', payload => scheduler.observeDiscarded(payload))
    listen('session/event', (session, event) => scheduler.observeSessionEvent(session, event))
    scope.effect(() => () => {
      for (const remove of listeners.splice(0)) remove()
      scheduler.byRequest.clear()
      scheduler.byTurn.clear()
    }, 'dsh-scheduled-message: stop watching guarded turns')

    // Deliver whatever came due while DSH was closed, then arm the timer.
    void scheduler.rearm()
    void scheduler.pump()
    void followups.start()
  })
}

export const name = NS

/**
 * Services the one-shot path needs.
 *
 * schedule is injected separately and workspaceRegistry is read opportunistically,
 * so neither can stop the plugin from loading.
 */
export const inject = ['storageDomain']
