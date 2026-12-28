/**
 * Follow-up sessions: durable queue, passive observation, quiet window, claim
 * and delivery. Kept out of index.js so the timed-message Scheduler stays
 * unchanged; this module has no imports (the package's static checks require
 * lib/*.js to stay dependency-free) and receives the pure core namespace and
 * small Host adapters from index.js.
 *
 * Isolation boundary: follow-ups live in their own storage domain, their own
 * write chain and their own timers. They never wait on a follow-up tree inside
 * the timed-message scheduler lock. The one deliberate coupling is Clear
 * history, which serializes its explicit follow-up opt-in through here.
 */

const ROUTE_PREFIX = '/api/dsh-scheduled-message'
const DEFAULT_WINDOW_MS = 3000
const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024
const DEFAULT_LIST_TIMEOUT_MS = 10_000
const DEFAULT_DELIVERY_TIMEOUT_MS = 120_000
const DEFAULT_MAX_ERROR_CHARS = 500
const DEFAULT_HISTORY_MS = 24 * 60 * 60 * 1000
const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_BACKOFF_MS = Object.freeze([2000, 4000, 8000, 16000, 30000])
const READ_CHUNK = 200
const MAX_SCAN_EVENTS = 50_000
const THUMB_CACHE_CONTROL = 'private, max-age=3600'

const INPUT_APPROVAL = 'approval'
const INPUT_QUESTION = 'question'

/**
 * Same JSON envelopes the rest of the plugin uses.
 * @param status - HTTP status.
 * @param body - envelope.
 * @returns Response.
 */
function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/** Success envelope. */
function jsonOk(value) {
  return jsonResponse(200, { ok: true, value })
}

/** Failure envelope. */
function jsonError(code, message, status = 200) {
  return jsonResponse(status, { ok: false, error: { code, message } })
}

/** Failure carrying the actual fresh row so a stale action can recover visually. */
function jsonConflict(code, message, current, status = 200) {
  return jsonResponse(status, { ok: false, error: { code, message, ...(current === undefined ? {} : { current }) } })
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function messageOf(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

function codeOf(error) {
  return isRecord(error) && typeof error.code === 'string' ? error.code : undefined
}

function shortId(sessionId) {
  return String(sessionId).slice(0, 8)
}

function isoAt(ms) {
  return new Date(ms).toISOString()
}

function nextUpdatedAt(previous, nowMs) {
  let ms = Number.isFinite(nowMs) ? nowMs : Date.now()
  const before = Date.parse(previous)
  if (Number.isFinite(before) && ms <= before) ms = before + 1
  return isoAt(ms)
}

function boundedError(text, max = DEFAULT_MAX_ERROR_CHARS) {
  return String(text ?? '').replace(/\s+/gu, ' ').trim().slice(0, max)
}

function visibleTextOf(message) {
  const content = message?.content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') out += block.text
  }
  return out
}

function isReplacementEvent(event) {
  const op = event?.surfaceOp
  return op !== undefined && op !== 'append'
}

function eventMessageParts(event) {
  if (event?.type === 'agent/inbox/spliced') {
    return Array.isArray(event.data?.inserted) ? event.data.inserted : []
  }
  if (event?.type === 'user/message') return [event.data]
  return []
}

function eventHasRequest(event, requestId, inheritedEventCount) {
  if (isReplacementEvent(event)) return false
  if (Number.isFinite(Number(event?.seq)) && Number(event.seq) < inheritedEventCount) return false
  for (const message of eventMessageParts(event)) {
    const source = message?.source
    if (isRecord(source) && (source.kind === 'user' || source.kind === 'retry') && source.rpcId === requestId) return true
  }
  return false
}

function isArmedGoal(goal) {
  return isRecord(goal) && goal.phase === 'active' && goal.activation === 'armed'
}

function inboxHasPending(inbox) {
  if (!isRecord(inbox)) return undefined
  const nextTurn = Array.isArray(inbox['next-turn']) ? inbox['next-turn'] : Array.isArray(inbox.nextTurn) ? inbox.nextTurn : undefined
  const nextStep = Array.isArray(inbox['next-step']) ? inbox['next-step'] : Array.isArray(inbox.nextStep) ? inbox.nextStep : undefined
  if (nextTurn === undefined || nextStep === undefined) return undefined
  return nextTurn.length > 0 || nextStep.length > 0
}

function stateQueueReason(state) {
  if (!isRecord(state)) return 'unverified'
  if (!Array.isArray(state.pendingInput)) return 'unverified'
  if (state.pendingInput.includes(INPUT_APPROVAL)) return 'needs-approval'
  if (state.pendingInput.includes(INPUT_QUESTION) || state.pendingInput.length > 0) return 'needs-answer'
  return undefined
}

function parseScope(url) {
  const scope = url.searchParams.get('scope') ?? 'all'
  if (scope !== 'all' && scope !== 'workspace') return { error: 'invalid-request' }
  const workspaceId = url.searchParams.get('workspaceId')
  if (scope === 'workspace' && (workspaceId === null || workspaceId.length === 0)) return { error: 'invalid-request' }
  return scope === 'all' ? { kind: 'all' } : { kind: 'workspace', workspaceId }
}

function failureForCode(code) {
  switch (code) {
    case 'source-archived': return 'The source session was archived before it could finish.'
    case 'source-unavailable': return 'The source session is no longer available.'
    case 'destination-missing': return 'The destination workspace or session is no longer available.'
    case 'destination-archived': return 'The destination session was archived before the message could be accepted.'
    case 'attachments-unavailable': return 'The saved attachments are no longer available, so the message was not sent.'
    case 'ownership-ambiguous': return 'The destination session could not be verified safely. Open it to review before trying again.'
    case 'prompt-unconfirmed': return 'The destination did not confirm that the message was accepted. Open it to review.'
    case 'prompt-rejected': return 'The destination did not accept the message. You can safely try again.'
    case 'session-create-failed': return 'The new session could not be created. The same destination will be tried again on Retry.'
    default: return 'The follow-up could not be delivered.'
  }
}

function recoveryActionFor(record) {
  if (record?.status !== 'failed') return undefined
  switch (record.failureCode) {
    case 'source-archived':
    case 'source-unavailable':
    case 'destination-missing':
    case 'session-create-failed':
    case 'prompt-rejected':
      return 'retry'
    default:
      return 'review'
  }
}

function publicCreateErrorCode(code) {
  switch (code) {
    case 'invalid-source-session-id':
    case 'invalid-target-workspace-id':
    case 'invalid-text':
    case 'invalid-file-ids':
    case 'invalid-request':
      return 'invalid-request'
    case 'image-too-large':
    case 'images-too-large':
      return 'invalid-images'
    default:
      return code ?? 'invalid-request'
  }
}

function abortError() {
  const error = new Error('follow-up observation stopped')
  error.name = 'AbortError'
  return error
}

function abortedPromise(signal) {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Own the follow-up feature inside one already-injected Host scope.
 * @param scope - Host context with the normal base services.
 * @param core - namespace imported from lib/core.js.
 * @param options - adapters and limits.
 * @returns the follow-up host facade.
 */
export function createFollowupHost(scope, core, options = {}) {
  const ctx = scope
  const readJsonBody = options.readJsonBody
  const domainSpec = options.domainSpec
  const resolveStagedFile = options.resolveStagedFile ?? (() => undefined)
  const logger = () => ctx.logger
  const warn = (message) => {
    try { logger()?.warn?.('dsh-scheduled-message follow-ups: ' + message) } catch { /* logging is best effort */ }
  }
  const windowMs = options.stabilityWindowMs ?? core.FOLLOWUP_STABILITY_WINDOW_MS ?? DEFAULT_WINDOW_MS
  const maxPending = options.maxPending ?? core.FOLLOWUP_MAX_PENDING ?? 100
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const listTimeoutMs = options.listTimeoutMs ?? DEFAULT_LIST_TIMEOUT_MS
  const deliveryTimeoutMs = options.deliveryTimeoutMs ?? DEFAULT_DELIVERY_TIMEOUT_MS
  const historyMs = options.historyMs ?? core.FOLLOWUP_HISTORY_MS ?? DEFAULT_HISTORY_MS
  const retentionMs = options.retentionMs ?? core.FOLLOWUP_RETENTION_MS ?? DEFAULT_RETENTION_MS
  const backoffMs = options.backoffMs ?? DEFAULT_BACKOFF_MS
  const maxErrorChars = core.FOLLOWUP_MAX_ERROR_CHARS ?? DEFAULT_MAX_ERROR_CHARS
  const timerService = typeof core?.timerOf === 'function' ? core.timerOf(ctx) : ctx.timer

  let opening
  let handle
  let stopping = false
  let started = false
  let writeChain = Promise.resolve()
  let deliveryChain = Promise.resolve()
  const inflightCreates = new Map()
  const inflightDeliveries = new Map()
  const activeDeliveries = new Map()
  const reconcileTries = new Map()
  const reconcileTimers = new Map()
  const roots = new Map()
  const waitingInfo = new Map()
  const acceptWaiters = new Map()
  const memberRoots = new Map()
  const runRoots = new Map()
  const parentLinks = new Map()
  const listeners = []

  function service(name) {
    try {
      const value = typeof ctx.get === 'function' ? ctx.get(name) : undefined
      if (value !== undefined && value !== null) return value
    } catch { /* optional service access */ }
    try { return ctx[name] } catch { return undefined }
  }

  function engineUnavailable() {
    const query = service('sessionQuery')
    if (query === undefined || typeof query.observeSession !== 'function') return 'session-query-unavailable'
    const agents = service('agents')
    if (agents === undefined || typeof agents.get !== 'function' || typeof agents.list !== 'function') return 'agents-unavailable'
    const controller = ctx.sessionController
    if (controller === undefined || typeof controller.state !== 'function'
      || typeof controller.create !== 'function' || typeof controller.prompt !== 'function'
      || typeof controller.list !== 'function') return 'session-controller-unavailable'
    return undefined
  }

  function subagentsService() {
    const value = service('subagents')
    return value === undefined || value === null ? undefined : value
  }

  function goalsService() {
    const value = service('goals')
    return value === undefined || value === null ? undefined : value
  }

  function serialize(task) {
    const run = () => Promise.resolve().then(task)
    const next = writeChain.then(run, run)
    writeChain = next.then(() => undefined, () => undefined)
    return next
  }

  async function opened() {
    if (domainSpec === undefined) throw new Error('follow-up domain is not configured')
    if (opening === undefined) {
      opening = ctx.storageDomain.open(domainSpec).then((domain) => {
        handle = { domain, table: domain.table('followups') }
        return handle
      }).catch((error) => {
        opening = undefined
        throw error
      })
    }
    return await opening
  }

  async function table() {
    return (await opened()).table
  }

  async function allRecords() {
    const current = await table()
    return [...current.entries()].map(([, record]) => record)
  }

  function settledAtMs(record) {
    const ms = Date.parse(record.promptAcceptedAt ?? record.updatedAt)
    return Number.isFinite(ms) ? ms : 0
  }

  function pruneIds(records, nowMs) {
    return records.filter((record) => (record.status === 'started' || record.status === 'cancelled')
      && nowMs - settledAtMs(record) > retentionMs).map((record) => record.id)
  }

  async function prune() {
    let current
    try { current = await table() } catch (error) {
      warn('opening the follow-up table for pruning failed: ' + messageOf(error))
      return
    }
    const ids = pruneIds([...current.entries()].map(([, record]) => record), Date.now())
    for (const id of ids) {
      try { await current.delete(id) } catch (error) { warn('pruning ' + id + ' failed: ' + messageOf(error)) }
    }
  }

  async function workspaces() {
    try {
      const registry = service('workspaceRegistry')
      if (registry === undefined || registry === null || typeof registry.list !== 'function') return []
      const listed = await registry.list()
      return Array.isArray(listed) ? listed : []
    } catch (error) {
      warn('reading workspaces failed: ' + messageOf(error))
      return []
    }
  }

  async function workspaceRegistryPresent() {
    try {
      const registry = service('workspaceRegistry')
      return registry !== undefined && registry !== null && typeof registry.list === 'function'
    } catch { return false }
  }

  async function archivedIds() {
    try {
      const registry = service('workspaceRegistry')
      const ids = registry?.archivedSessionIds
      return Array.isArray(ids) ? ids : []
    } catch (error) {
      warn('reading archived sessions failed: ' + messageOf(error))
      return []
    }
  }

  async function loadSummaries(signal) {
    try {
      if (ctx.sessionController === undefined || typeof ctx.sessionController.list !== 'function') return undefined
      const listed = await ctx.sessionController.list({}, signal ?? AbortSignal.timeout(listTimeoutMs))
      if (listed === undefined || listed === null || !Array.isArray(listed.items)) return undefined
      const map = new Map()
      for (const item of listed.items) {
        if (isRecord(item) && typeof item.sessionId === 'string' && item.sessionId.length > 0) map.set(item.sessionId, item)
      }
      return map
    } catch (error) {
      warn('listing sessions failed: ' + messageOf(error))
      return undefined
    }
  }

  function sourceEligible(summary, archived) {
    if (!isRecord(summary) || typeof summary.sessionId !== 'string' || summary.sessionId.length === 0) return false
    if (archived.includes(summary.sessionId)) return false
    if (summary.archived === true) return false
    const origin = summary.origin ?? summary.header?.origin
    if (origin === 'subagent' || origin === 'side') return false
    if (origin === undefined || origin === null || origin === 'rewind') return true
    return false
  }

  function sourceTitle(summary) {
    const projected = summary?.projections?.values?.title
    if (typeof projected === 'string' && projected.trim().length > 0) return projected
    if (typeof summary?.title === 'string' && summary.title.trim().length > 0) return summary.title
    return shortId(summary?.sessionId ?? '')
  }

  function workspaceMembership(workspacesList) {
    const bySession = new Map()
    const byId = new Map()
    for (const workspace of workspacesList) {
      if (!isRecord(workspace) || typeof workspace.id !== 'string') continue
      byId.set(workspace.id, workspace)
      const ids = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
      for (const id of ids) if (typeof id === 'string' && id.length > 0) bySession.set(id, workspace)
    }
    return { bySession, byId }
  }

  function sourceRow(summary, workspace) {
    const updatedAt = Number.isFinite(summary.updatedAt) ? summary.updatedAt : 0
    return {
      id: summary.sessionId,
      title: sourceTitle(summary),
      shortId: shortId(summary.sessionId),
      ...(workspace === undefined ? {} : {
        workspaceId: workspace.id,
        workspaceTitle: typeof workspace.title === 'string' ? workspace.title : '',
        workspacePath: typeof workspace.path === 'string' ? workspace.path : '',
      }),
      updatedAt,
      blank: summary.blank === true,
    }
  }

  async function sourceRowsFromList(signal) {
    const summaries = await loadSummaries(signal)
    if (summaries === undefined) return { ok: false, code: 'sources-unavailable', message: 'Couldn’t load sessions.' }
    const archived = await archivedIds()
    const ws = await workspaces()
    const membership = workspaceMembership(ws)
    const rows = []
    for (const summary of summaries.values()) {
      if (!sourceEligible(summary, archived)) continue
      rows.push(sourceRow(summary, membership.bySession.get(summary.sessionId)))
    }
    rows.sort((a, b) => (b.updatedAt - a.updatedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    return { ok: true, rows, ws, membership, summaries, archived }
  }

  function sourceRowFromObserved(observation, summary, workspace, archived) {
    const header = observation.header ?? {}
    const id = typeof header.id === 'string' ? header.id : summary?.sessionId
    if (typeof id !== 'string' || id.length === 0) return undefined
    const origin = header.origin ?? summary?.origin
    if (archived.includes(id) || origin === 'subagent' || origin === 'side') return undefined
    if (origin !== undefined && origin !== null && origin !== 'rewind') return undefined
    const projected = observation.projections?.values?.title
    let title
    if (typeof projected === 'string' && projected.trim().length > 0) title = projected
    else if (summary !== undefined) title = sourceTitle(summary)
    else title = shortId(id)
    const updatedAt = Number.isFinite(summary?.updatedAt) ? summary.updatedAt
      : Number.isFinite(header.createdAt) ? header.createdAt : 0
    const blank = typeof summary?.blank === 'boolean'
      ? summary.blank
      : Number(observation.cursor) < Math.max(0, Number(observation.inheritedEventCount ?? 0))
    return {
      id,
      title,
      shortId: shortId(id),
      ...(workspace === undefined ? {} : {
        workspaceId: workspace.id,
        workspaceTitle: typeof workspace.title === 'string' ? workspace.title : '',
        workspacePath: typeof workspace.path === 'string' ? workspace.path : '',
      }),
      updatedAt,
      blank,
    }
  }

  async function passiveTiming(observation, signal) {
    try {
      const outcome = await classifyTurnLog(observation, signal)
      if (outcome.state === 'completed') return 'already-answered'
      if (outcome.state === 'empty') return 'empty'
      if (outcome.state === 'stopped') return 'stopped'
      if (outcome.state === 'open') return 'busy'
      return 'unknown'
    } catch {
      return 'unknown'
    }
  }

  async function lookupSource(rawId) {
    const id = typeof rawId === 'string' ? rawId.trim() : ''
    if (id.length === 0) return { ok: false, code: 'invalid-session', message: 'A session ID is required.' }
    const archived = await archivedIds()
    if (archived.includes(id)) return { ok: false, code: 'archived-session', message: 'That session is archived.' }
    const ws = await workspaces()
    const membership = workspaceMembership(ws)
    const query = service('sessionQuery')
    let observation
    let observationError
    const controller = new AbortController()
    const timer = timerService?.timeout?.(() => controller.abort(), listTimeoutMs)
    try {
      if (query !== undefined && typeof query.observeSession === 'function') {
        observation = await query.observeSession(id, { signal: controller.signal, projectionMode: 'all' })
      }
    } catch (error) {
      observationError = error
    } finally {
      if (typeof timer === 'function') timer()
    }
    if (observation !== undefined) {
      try {
        const header = observation.header ?? {}
        if (header.id !== id) return { ok: false, code: 'unknown-session', message: 'That session was not found.' }
        const origin = header.origin
        if (origin === 'subagent' || origin === 'side') return { ok: false, code: 'unsupported-session', message: 'That kind of session cannot start a follow-up.' }
        if (origin !== undefined && origin !== null && origin !== 'rewind') return { ok: false, code: 'unsupported-session', message: 'That kind of session cannot start a follow-up.' }
        if (archived.includes(id)) return { ok: false, code: 'archived-session', message: 'That session is archived.' }
        const summaries = await loadSummaries(AbortSignal.timeout(listTimeoutMs))
        const summary = summaries?.get(id)
        if (summary !== undefined && !sourceEligible(summary, archived)) {
          return { ok: false, code: archived.includes(id) ? 'archived-session' : 'unsupported-session', message: 'That session cannot start a follow-up.' }
        }
        const row = sourceRowFromObserved(observation, summary, membership.bySession.get(id), archived)
        if (row === undefined) return { ok: false, code: 'unsupported-session', message: 'That session cannot start a follow-up.' }
        const timing = await passiveTiming(observation, controller.signal)
        return { ok: true, row, timing }
      } finally {
        try { observation[Symbol.dispose]?.() } catch { /* already disposed */ }
      }
    }
    const errorCode = codeOf(observationError)
    if (errorCode === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      return { ok: false, code: 'unknown-session', message: 'That session was not found.' }
    }
    // A failed Session Query service must not make an independent exact lookup
    // useless when the lightweight list can still validate the ID.
    const summaries = await loadSummaries(AbortSignal.timeout(listTimeoutMs))
    if (summaries === undefined) {
      return { ok: false, code: 'source-lookup-unavailable', message: 'Couldn’t check that session right now. Try again.' }
    }
    const summary = summaries.get(id)
    if (summary === undefined) return { ok: false, code: 'unknown-session', message: 'That session was not found.' }
    if (archived.includes(id)) return { ok: false, code: 'archived-session', message: 'That session is archived.' }
    if (!sourceEligible(summary, archived)) return { ok: false, code: 'unsupported-session', message: 'That kind of session cannot start a follow-up.' }
    return { ok: true, row: sourceRow(summary, membership.bySession.get(id)), timing: summary.blank === true ? 'empty' : 'unknown' }
  }

  async function buildRowContext() {
    const ws = await workspaces()
    const membership = workspaceMembership(ws)
    const summaries = await loadSummaries(AbortSignal.timeout(listTimeoutMs))
    const archived = await archivedIds()
    return { ws, membership, summaries, archived }
  }

  function publicRow(record, context = {}) {
    const summary = context.summaries?.get(record.sourceSessionId)
    const source = context.membership?.bySession.get(record.sourceSessionId)
    const targetWorkspace = context.membership?.byId.get(record.targetWorkspaceId)
    const sourceTitle = summary === undefined ? shortId(record.sourceSessionId) : sourceTitleText(summary)
    const row = {
      id: record.id,
      status: record.status,
      sourceSessionId: record.sourceSessionId,
      sourceTitle,
      sourceShortId: shortId(record.sourceSessionId),
      ...(source === undefined ? {} : { sourceWorkspaceId: source.id, sourceWorkspaceTitle: typeof source.title === 'string' ? source.title : '' }),
      targetWorkspaceId: record.targetWorkspaceId,
      destWorkspaceId: record.targetWorkspaceId,
      targetWorkspaceTitle: typeof targetWorkspace?.title === 'string' ? targetWorkspace.title : '',
      ...(typeof targetWorkspace?.path === 'string' ? { targetWorkspacePath: targetWorkspace.path } : {}),
      text: record.text,
      images: record.images.map(ref => ({ ...ref })),
      files: record.files.map(ref => ({ ...ref })),
      imageCount: record.images.length,
      fileCount: record.files.length,
      attachmentCount: record.images.length + record.files.length,
      timeZone: record.timeZone,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      attempts: record.attempts,
      ...(record.claimedAt === undefined ? {} : { claimedAt: record.claimedAt }),
      ...(record.newSessionId === undefined ? {} : { newSessionId: record.newSessionId }),
      ...(record.promptAcceptedAt === undefined ? {} : { promptAcceptedAt: record.promptAcceptedAt }),
      ...(record.failureCode === undefined ? {} : { failureCode: record.failureCode }),
      ...(record.error === undefined ? {} : { error: record.error }),
    }
    if (record.status === 'waiting') row.waitingReason = waitingInfo.get(record.id)?.reason ?? (engineUnavailable() === undefined ? 'unknown' : 'unverified')
    if (record.status === 'failed') {
      const action = recoveryActionFor(record)
      if (action !== undefined) row.recoveryAction = action
    }
    return row
  }

  function sourceTitleText(summary) {
    return sourceTitle(summary)
  }

  async function publicRowFor(record) {
    return publicRow(record, await buildRowContext())
  }

  async function publicRowsFor(records) {
    const context = await buildRowContext()
    return records.map(record => publicRow(record, context))
  }

  function inScope(record, scope) {
    if (scope.kind === 'all') return true
    return record.targetWorkspaceId === scope.workspaceId
  }

  function recentHistory(record, nowMs) {
    if (record.status !== 'started' && record.status !== 'cancelled') return false
    const at = record.status === 'started' ? Date.parse(record.promptAcceptedAt ?? record.updatedAt) : Date.parse(record.updatedAt)
    return Number.isFinite(at) && nowMs - at <= historyMs
  }

  function visibleInList(record, nowMs) {
    return record.status === 'waiting' || record.status === 'firing' || record.status === 'failed' || recentHistory(record, nowMs)
  }

  async function guardedUpdate(id, expected, mutate) {
    const current = await table()
    const nowMs = Date.now()
    try {
      const next = await current.update(id, (record) => {
        if (record.status !== expected.status || record.updatedAt !== expected.updatedAt) {
          const conflict = new Error('follow-up changed')
          conflict.followupConflict = true
          conflict.current = record
          throw conflict
        }
        const patch = mutate(record, nowMs)
        const candidate = {
          ...record,
          ...patch,
          updatedAt: nextUpdatedAt(record.updatedAt, nowMs),
        }
        return core.parseFollowupRecord(candidate)
      })
      return { ok: true, record: next }
    } catch (error) {
      if (error?.followupConflict === true) return { ok: false, code: 'conflict', current: error.current }
      if (codeOf(error) === 'missing-key') {
        const fresh = current.get(id)
        if (fresh === undefined) return { ok: false, code: 'not-found' }
      }
      throw error
    }
  }

  function isPreClaimFailure(record) {
    return record.claimedAt === undefined
  }

  // ---------------------------------------------------------------------
  // Pure-ish turn classification and passive state inspection
  // ---------------------------------------------------------------------

  async function classifyTurnLog(observation, signal) {
    const floor = Math.max(0, Number(observation.inheritedEventCount ?? 0))
    let high = Number(observation.cursor) + 1
    if (!Number.isFinite(high) || high <= floor) return { state: 'empty' }
    let boundary
    let turn
    let candidate
    let scanned = 0
    let sawAny = false
    while (high > floor) {
      if (signal?.aborted) throw abortError()
      const low = Math.max(floor, high - READ_CHUNK)
      const events = await observation.data.readEvents(low, high)
      if (!Array.isArray(events)) throw new Error('event read did not return a list')
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index]
        const seq = Number(event?.seq)
        if (!Number.isFinite(seq) || seq < floor || seq >= high) continue
        sawAny = true
        scanned += 1
        if (scanned > MAX_SCAN_EVENTS) throw new Error('turn tail exceeded the bounded scan limit')
        if (boundary === undefined) {
          if (event.type === 'turn/start') return { state: 'open', turn: event.data?.turn }
          if (event.type === 'turn/end') {
            if (event.data?.reason?.kind !== 'completed') {
              return { state: 'stopped', reasonKind: String(event.data?.reason?.kind ?? 'unknown') }
            }
            boundary = event
            turn = event.data?.turn
          }
          continue
        }
        if (event.type === 'turn/start') {
          if (event.data?.turn === turn) {
            if (candidate === undefined) return { state: 'stopped', reasonKind: 'no-final-answer' }
            if (!candidate.valid) return { state: 'stopped', reasonKind: candidate.why }
            return {
              state: 'completed',
              turn,
              turnStartSeq: seq,
              turnEndSeq: Number(boundary.seq),
              assistantSeq: candidate.seq,
            }
          }
          // A different older turn's start before this turn's own start means
          // the own log cannot pair the ending with a valid turn.
          return { state: 'stopped', reasonKind: 'unpaired-turn' }
        }
        if (event.type === 'assistant/message' && candidate === undefined) {
          const data = event.data
          if (data?.turn !== turn || isReplacementEvent(event)) continue
          const text = visibleTextOf(data.message)
          const interrupted = data.interrupted === true || data.message?.interrupted === true || data.syntheticInterrupted === true
          candidate = {
            seq,
            valid: !interrupted && text.trim().length > 0,
            why: interrupted ? 'interrupted' : 'empty-final-answer',
          }
        }
      }
      high = low
    }
    if (boundary === undefined) return { state: sawAny ? 'empty' : 'empty' }
    return { state: 'stopped', reasonKind: 'unpaired-turn' }
  }

  function currentLiveRefs(rootId, rootAgent) {
    const agents = service('agents')
    if (agents === undefined || typeof agents.get !== 'function' || typeof agents.list !== 'function') return { unavailable: true }
    let listed
    try { listed = agents.list() } catch (error) { return { unavailable: true, error } }
    if (!Array.isArray(listed)) return { unavailable: true }
    const refs = []
    if (rootAgent !== undefined) refs.push(rootAgent)
    const sub = subagentsService()
    if (sub !== undefined) {
      if (typeof sub.rootOf !== 'function') return { unavailable: true }
      for (const agent of listed) {
        if (agent === rootAgent) continue
        if (agent?.id === rootId) continue
        let mapped
        try { mapped = sub.rootOf(agent) } catch (error) { return { unavailable: true, error } }
        if (mapped === rootAgent || mapped?.id === rootId) refs.push(agent)
      }
    }
    refs.sort((a, b) => String(a.id).localeCompare(String(b.id)))
    return { refs }
  }

  async function gatherTree(rootId, rootAgent, signal) {
    const sub = subagentsService()
    if (sub === undefined) return { present: false, live: rootAgent === undefined ? [] : [rootAgent], extraLive: [], coldContinuable: [], stateIds: [rootId], entries: [] }
    if (typeof sub.listDescendants !== 'function' || typeof sub.rootOf !== 'function' || typeof sub.waitForTreeWork !== 'function') {
      return { unavailable: true }
    }
    let listed
    try { listed = await sub.listDescendants(rootId, signal) } catch (error) { return { unavailable: true, error } }
    if (!Array.isArray(listed)) return { unavailable: true }
    for (const entry of listed) {
      if (entry?.kind === 'diagnostic') return { unavailable: true }
    }
    const live = currentLiveRefs(rootId, rootAgent)
    if (live.unavailable === true) return { unavailable: true, error: live.error }
    const liveRefs = live.refs
    const liveIds = new Set(liveRefs.map(agent => agent.id))
    const childEntries = listed.filter(entry => entry?.kind === 'child')
    const knownIds = new Set(childEntries.map(entry => entry.id))
    const coldContinuable = []
    for (const entry of childEntries) {
      if (entry.mode === 'external') continue
      if (entry.mode === 'unknown') return { unavailable: true }
      if (liveIds.has(entry.id)) continue
      if (entry.mode === 'continuable') coldContinuable.push(entry)
      // A historical one-shot child is not evidence of work in progress.
    }
    const extraLive = liveRefs.filter(agent => agent.id !== rootId && !knownIds.has(agent.id))
    for (const agent of extraLive) {
      if (agent?.session?.header?.origin === 'external') continue
    }
    const stateIds = [rootId]
    const seen = new Set(stateIds)
    for (const agent of liveRefs) {
      if (agent.id !== rootId && !seen.has(agent.id)) { stateIds.push(agent.id); seen.add(agent.id) }
    }
    for (const entry of coldContinuable) {
      if (!seen.has(entry.id)) { stateIds.push(entry.id); seen.add(entry.id) }
    }
    // Remember child -> root attribution for signals that arrive after the
    // child Agent is disposed or a catalog row is gone.
    for (const entry of childEntries) {
      memberRoots.set(entry.id, rootId)
      if (typeof entry.parentId === 'string') parentLinks.set(entry.id, entry.parentId)
    }
    for (const agent of liveRefs) {
      if (agent.id !== rootId) memberRoots.set(agent.id, rootId)
      const parent = agent?.session?.header?.parentSession
      if (typeof parent === 'string') parentLinks.set(agent.id, parent)
    }
    return { present: true, entries: childEntries, live: liveRefs, extraLive, coldContinuable, stateIds }
  }

  function refreshGoalReason(agent, goals) {
    if (goals === undefined || typeof goals.get !== 'function') return { ok: true }
    try {
      const goal = goals.get(agent)
      return { ok: true, armed: isArmedGoal(goal) }
    } catch (error) {
      return { ok: false, error }
    }
  }

  async function sampleObservedInbox(sessionId, signal) {
    const query = service('sessionQuery')
    let observation
    try {
      observation = await query.observeSession(sessionId, { signal, projectionMode: 'all' })
      if (!isRecord(observation.projections?.values)) return { unavailable: true }
      const pending = inboxHasPending(observation.projections.values.inbox)
      if (pending === undefined) return { unavailable: true }
      return { pending }
    } catch (error) {
      return { unavailable: true, error }
    } finally {
      try { observation?.[Symbol.dispose]?.() } catch { /* already disposed */ }
    }
  }

  /**
   * Read C1-C3 without mutating anything. Throws abort errors upward as stale.
   * Returns blocked/unknown/eligible/source-gone/joined outcomes.
   */
  async function inspectSource(rootId, rootAgent, signal) {
    const archived = await archivedIds()
    if (archived.includes(rootId)) return { kind: 'source-gone', failureCode: 'source-archived' }
    const agents = service('agents')
    if (agents === undefined || typeof agents.get !== 'function') return { kind: 'unknown' }
    if (agents.get(rootId) !== rootAgent) return { kind: 'stale' }
    const query = service('sessionQuery')
    if (query === undefined || typeof query.observeSession !== 'function') return { kind: 'unknown' }
    let observation
    try {
      observation = await query.observeSession(rootId, { signal, projectionMode: 'all' })
    } catch (error) {
      if (signal.aborted || error?.name === 'AbortError') return { kind: 'stale' }
      const code = codeOf(error)
      if (code === 'SESSION_QUERY_ABORTED') return { kind: 'stale' }
      if (code === 'SESSION_QUERY_SESSION_NOT_FOUND' && rootAgent === undefined) {
        return { kind: 'source-gone', failureCode: 'source-unavailable' }
      }
      return { kind: 'unknown' }
    }
    try {
      if (signal.aborted) return { kind: 'stale' }
      const cursor = Number(observation.cursor)
      const inherited = Math.max(0, Number(observation.inheritedEventCount ?? 0))
      const revision = observation.revision
      const rootIsLive = rootAgent !== undefined
      if (rootIsLive) {
        const seq = Number(rootAgent.session?.seq)
        if (!Number.isFinite(seq) || seq !== cursor + 1) return { kind: 'stale' }
      } else if (observation.source === 'live') {
        return { kind: 'stale' }
      }
      let c1
      try { c1 = await classifyTurnLog(observation, signal) } catch (error) {
        if (signal.aborted || error?.name === 'AbortError') return { kind: 'stale' }
        return { kind: 'unknown' }
      }
      if (signal.aborted) return { kind: 'stale' }

      const tree = await gatherTree(rootId, rootAgent, signal)
      if (signal.aborted) return { kind: 'stale' }
      if (tree.unavailable === true) return { kind: 'unknown' }

      const controller = ctx.sessionController
      async function readState(sessionId) {
        try {
          const state = await controller.state({ sessionId }, signal)
          if (!isRecord(state)) return undefined
          return state
        } catch (error) {
          if (signal.aborted) return undefined
          return undefined
        }
      }

      const rootState = await readState(rootId)
      if (signal.aborted) return { kind: 'stale' }
      if (rootState === undefined) return { kind: 'unknown' }
      let inputReason = stateQueueReason(rootState)
      if (inputReason === 'unverified') return { kind: 'unknown' }

      // Input requests outrank generic activity, including on descendants.
      let childRunning = false
      let childQueued = false
      let childGoal = false
      const goals = goalsService()
      let goalsUsable = goals !== undefined && typeof goals.get === 'function'
      for (const agent of tree.live) {
        if (agent === rootAgent) continue
        const state = await readState(agent.id)
        if (signal.aborted) return { kind: 'stale' }
        if (state === undefined) return { kind: 'unknown' }
        const input = stateQueueReason(state)
        if (input === 'unverified') return { kind: 'unknown' }
        if (input !== undefined && inputReason === undefined) inputReason = input
        if (state.running === true || agent.status !== 'idle') childRunning = true
        if (Array.isArray(state.queue) ? state.queue.length > 0 : state.queue === null ? true : true) {
          const queueKnown = Array.isArray(state.queue)
          if (!queueKnown) return { kind: 'unknown' }
          if (state.queue.length > 0) childQueued = true
        }
        const inboxTurn = agent.inbox?.nextTurn
        const inboxStep = agent.inbox?.nextStep
        if (!Array.isArray(inboxTurn) || !Array.isArray(inboxStep)) return { kind: 'unknown' }
        if (inboxTurn.length > 0 || inboxStep.length > 0) childQueued = true
        if (goalsUsable) {
          const goal = refreshGoalReason(agent, goals)
          if (!goal.ok) goalsUsable = false
          else if (goal.armed) childGoal = true
        }
      }
      for (const entry of tree.coldContinuable) {
        const state = await readState(entry.id)
        if (signal.aborted) return { kind: 'stale' }
        if (state === undefined) return { kind: 'unknown' }
        const input = stateQueueReason(state)
        if (input === 'unverified') return { kind: 'unknown' }
        if (input !== undefined && inputReason === undefined) inputReason = input
        if (state.running === true) childRunning = true
        if (Array.isArray(state.queue) && state.queue.length > 0) childQueued = true
        const inbox = await sampleObservedInbox(entry.id, signal)
        if (signal.aborted) return { kind: 'stale' }
        if (inbox.unavailable === true) return { kind: 'unknown' }
        if (inbox.pending === true) childQueued = true
      }
      if (inputReason !== undefined) return { kind: 'blocked', reason: inputReason, backoff: true }

      if (c1.state === 'unknown') return { kind: 'unknown' }
      if (c1.state !== 'completed') {
        const reason = c1.state === 'stopped' ? 'stopped-without-answer' : 'waiting-answer'
        return { kind: 'blocked', reason, backoff: false }
      }

      // C1 is satisfied. Root activity and queue checks.
      if (rootState.running === true) return { kind: 'blocked', reason: 'waiting-answer', backoff: false }
      if (rootIsLive) {
        if (rootAgent.status !== 'idle') return { kind: 'blocked', reason: 'waiting-answer', backoff: false }
        if (!Array.isArray(rootAgent.inbox?.nextTurn) || !Array.isArray(rootAgent.inbox?.nextStep)) return { kind: 'unknown' }
        if (rootAgent.inbox.nextTurn.length > 0 || rootAgent.inbox.nextStep.length > 0) return { kind: 'blocked', reason: 'waiting-queued', backoff: false }
        if (!Array.isArray(rootState.queue)) return { kind: 'unknown' }
        if (rootState.queue.length > 0) return { kind: 'blocked', reason: 'waiting-queued', backoff: false }
      } else {
        if (rootState.active === true) return { kind: 'unknown' }
        if (Array.isArray(rootState.queue) && rootState.queue.length > 0) return { kind: 'blocked', reason: 'waiting-queued', backoff: false }
        const pendingInbox = inboxHasPending(observation.projections?.values?.inbox)
        if (pendingInbox === undefined) return { kind: 'unknown' }
        if (pendingInbox === true) return { kind: 'blocked', reason: 'waiting-queued', backoff: false }
      }

      if (rootIsLive && goalsUsable) {
        const goal = refreshGoalReason(rootAgent, goals)
        if (!goal.ok) goalsUsable = false
        else if (goal.armed) return { kind: 'blocked', reason: 'waiting-goal', backoff: true }
      }
      if (childRunning) return { kind: 'blocked', reason: 'waiting-subagents', backoff: false }
      if (childQueued) return { kind: 'blocked', reason: 'waiting-queued', backoff: false }
      if (childGoal) return { kind: 'blocked', reason: 'waiting-goal', backoff: true }

      const sub = subagentsService()
      if (rootIsLive && sub !== undefined) {
        if (typeof sub.waitForTreeWork !== 'function') return { kind: 'unknown' }
        let joined
        try {
          joined = await Promise.race([sub.waitForTreeWork(rootAgent), abortedPromise(signal).then(() => 'aborted')])
        } catch (error) {
          if (signal.aborted) return { kind: 'stale' }
          return { kind: 'unknown' }
        }
        if (signal.aborted || joined === 'aborted') return { kind: 'stale' }
        if (joined === true) return { kind: 'joined' }
      }

      // Stale-sample rejection after every asynchronous boundary.
      if (signal.aborted) return { kind: 'stale' }
      if (agents.get(rootId) !== rootAgent) return { kind: 'stale' }
      if (rootIsLive) {
        if (Number(rootAgent.session?.seq) !== cursor + 1) return { kind: 'stale' }
      } else {
        let fresh
        try {
          fresh = await query.observeSession(rootId, { signal, projectionMode: 'none' })
        } catch { return { kind: 'unknown' } }
        try {
          if (fresh.source === 'live') return { kind: 'stale' }
          if (Number(fresh.cursor) !== cursor || Number(fresh.inheritedEventCount ?? 0) !== inherited || fresh.revision !== revision) {
            return { kind: 'stale' }
          }
        } finally {
          try { fresh[Symbol.dispose]?.() } catch { /* already disposed */ }
        }
      }
      const liveNow = currentLiveRefs(rootId, rootAgent)
      if (liveNow.unavailable === true) return { kind: 'unknown' }
      const beforeIds = tree.live.map(agent => agent.id).sort()
      const afterIds = liveNow.refs.map(agent => agent.id).sort()
      if (beforeIds.length !== afterIds.length || beforeIds.some((id, i) => id !== afterIds[i])) return { kind: 'stale' }
      for (const agent of liveNow.refs) {
        const expected = tree.live.find(candidate => candidate.id === agent.id)
        if (expected !== agent) return { kind: 'stale' }
      }
      if (tree.present) {
        let freshTree
        try { freshTree = await sub.listDescendants(rootId, signal) } catch { return { kind: 'unknown' } }
        if (signal.aborted) return { kind: 'stale' }
        const signature = (entries) => entries.filter(e => e?.kind === 'child').map(e => [e.id, e.mode, e.parentId].join('\u0000')).sort().join('\u0001')
        if (signature(freshTree) !== signature(tree.entries)) return { kind: 'stale' }
        if (freshTree.some(entry => entry?.kind === 'diagnostic')) return { kind: 'unknown' }
      }
      if (signal.aborted) return { kind: 'stale' }
      const witness = {
        generation: undefined,
        sourceId: rootId,
        live: rootIsLive,
        ...(rootIsLive ? { rootAgent, rootAgentId: rootId, nextSeq: cursor + 1 } : {}),
        cursor,
        inheritedEventCount: inherited,
        ...(rootIsLive ? {} : { revision }),
        liveRefs: tree.live.map(agent => ({ id: agent.id, agent })),
        stateIds: [...tree.stateIds],
        c1,
      }
      return { kind: 'eligible', witness }
    } finally {
      try { observation[Symbol.dispose]?.() } catch { /* already disposed */ }
    }
  }

  // ---------------------------------------------------------------------
  // Per-root passive driver, reason hints, quiet timers and backoff
  // ---------------------------------------------------------------------

  function ensureRoot(rootId) {
    let root = roots.get(rootId)
    if (root === undefined) {
      root = {
        id: rootId,
        generation: 0,
        inFlight: false,
        dirty: false,
        scheduled: false,
        abort: undefined,
        quietTimers: new Map(),
        deadlines: new Map(),
        ready: new Set(),
        backoffTimer: undefined,
        backoffStep: 0,
      }
      roots.set(rootId, root)
    }
    return root
  }

  function clearQuiet(root) {
    for (const timer of root.quietTimers.values()) {
      try { timer.cancel?.() } catch { /* already fired */ }
    }
    root.quietTimers.clear()
    root.deadlines.clear()
    root.ready.clear()
  }

  function clearBackoff(root) {
    if (root.backoffTimer !== undefined) {
      try { root.backoffTimer() } catch { /* already fired */ }
      root.backoffTimer = undefined
    }
    root.backoffStep = 0
  }

  function cleanupRoot(rootId) {
    const root = roots.get(rootId)
    if (root === undefined) return
    clearQuiet(root)
    clearBackoff(root)
    root.abort?.abort()
    roots.delete(rootId)
    for (const [recordId, info] of waitingInfo) {
      if (info.rootId === rootId) waitingInfo.delete(recordId)
    }
  }

  function scheduleRoot(rootId) {
    const root = roots.get(rootId)
    if (root === undefined || stopping) return
    if (root.inFlight) { root.dirty = true; return }
    if (root.scheduled) return
    root.scheduled = true
    const kick = () => {
      root.scheduled = false
      void runRoot(rootId)
    }
    if (typeof queueMicrotask === 'function') queueMicrotask(kick)
    else Promise.resolve().then(kick)
  }

  function invalidateRoot(rootId, options = {}) {
    const root = roots.get(rootId)
    if (root === undefined || stopping) return
    root.generation += 1
    if (options.reset !== false) clearQuiet(root)
    clearBackoff(root)
    try { root.abort?.abort() } catch { /* already aborted */ }
    root.dirty = true
    scheduleRoot(rootId)
  }

  async function waitingRecordsFor(rootId) {
    const records = await allRecords()
    return records.filter(record => record.status === 'waiting' && record.sourceSessionId === rootId)
  }

  function armQuietTimer(root, recordId, generation, deadline) {
    const delay = Math.max(0, deadline - Date.now())
    let cancel
    try {
      cancel = timerService.timeout(() => onQuietExpired(root.id, recordId, generation, deadline), delay)
    } catch (error) {
      warn('arming a quiet-window timer failed: ' + messageOf(error))
      return
    }
    const entry = { deadline, generation, cancel: typeof cancel === 'function' ? cancel : undefined }
    const old = root.quietTimers.get(recordId)
    if (old !== undefined && old.deadline !== deadline) {
      try { old.cancel?.() } catch { /* already fired */ }
    }
    root.quietTimers.set(recordId, entry)
  }

  function onQuietExpired(rootId, recordId, generation, deadline) {
    const root = roots.get(rootId)
    if (root === undefined || stopping || root.generation !== generation) return
    const timer = root.quietTimers.get(recordId)
    if (timer === undefined || timer.deadline !== deadline || timer.generation !== generation) return
    root.quietTimers.delete(recordId)
    root.deadlines.delete(recordId)
    root.ready.add(recordId)
    waitingInfo.set(recordId, { rootId, reason: 'checking' })
    root.dirty = true
    scheduleRoot(rootId)
  }

  function scheduleBackoff(rootId, generation) {
    const root = roots.get(rootId)
    if (root === undefined || stopping || root.backoffTimer !== undefined) return
    const delay = backoffMs[Math.min(root.backoffStep, backoffMs.length - 1)]
    root.backoffStep = Math.min(root.backoffStep + 1, backoffMs.length - 1)
    root.backoffTimer = timerService.timeout(() => {
      root.backoffTimer = undefined
      if (root.generation !== generation || stopping) return
      root.dirty = true
      scheduleRoot(rootId)
    }, delay)
  }

  async function runRoot(rootId) {
    const root = roots.get(rootId)
    if (root === undefined || stopping) return
    if (root.inFlight) { root.dirty = true; return }
    root.inFlight = true
    root.dirty = false
    const controller = new AbortController()
    root.abort = controller
    const generation = root.generation
    try {
      const waiting = await waitingRecordsFor(rootId)
      if (stopping) return
      if (waiting.length === 0) { cleanupRoot(rootId); return }
      const agents = service('agents')
      const rootAgent = agents?.get?.(rootId)
      const outcome = await inspectSource(rootId, rootAgent, controller.signal)
      if (stopping) return
      if (outcome.kind === 'stale' || root.generation !== generation) {
        root.dirty = true
        return
      }
      if (outcome.kind === 'joined') {
        invalidateRoot(rootId)
        return
      }
      if (outcome.kind === 'source-gone') {
        await applySourceGone(rootId, outcome)
        return
      }
      if (outcome.kind === 'unknown') {
        await applyBlocked(rootId, root, generation, 'unverified', true, true)
        return
      }
      if (outcome.kind === 'blocked') {
        await applyBlocked(rootId, root, generation, outcome.reason, outcome.backoff === true, false)
        return
      }
      if (outcome.kind === 'eligible') {
        outcome.witness.generation = generation
        await applyEligible(rootId, root, generation, outcome.witness)
      }
    } catch (error) {
      if (stopping || error?.name === 'AbortError' || root.generation !== generation) {
        root.dirty = true
      } else {
        warn('checking source ' + rootId + ' failed: ' + messageOf(error))
        try { await applyBlocked(rootId, root, generation, 'unverified', true, true) } catch { /* loop recovers */ }
      }
    } finally {
      if (root.abort === controller) root.abort = undefined
      root.inFlight = false
      if (!stopping && roots.get(rootId) === root && (root.dirty || root.generation !== generation)) scheduleRoot(rootId)
    }
  }

  async function applySourceGone(rootId, outcome) {
    const records = await waitingRecordsFor(rootId)
    const message = failureForCode(outcome.failureCode)
    for (const record of records) {
      if (stopping) return
      await serialize(async () => {
        const current = await table()
        const latest = current.get(record.id)
        if (latest === undefined || latest.status !== 'waiting') return
        await guardedUpdate(record.id, { status: 'waiting', updatedAt: latest.updatedAt }, () => ({
          status: 'failed',
          failureCode: outcome.failureCode,
          error: boundedError(message, maxErrorChars),
        }))
      })
      waitingInfo.delete(record.id)
    }
    cleanupRoot(rootId)
  }

  async function applyBlocked(rootId, root, generation, reason, backoff, clearReady) {
    if (root.generation !== generation || stopping) { root.dirty = true; return }
    clearQuiet(root)
    clearBackoff(root)
    const records = await waitingRecordsFor(rootId)
    if (root.generation !== generation || stopping) { root.dirty = true; return }
    for (const record of records) {
      waitingInfo.set(record.id, { rootId, reason })
    }
    if (records.length === 0) { cleanupRoot(rootId); return }
    if (backoff) scheduleBackoff(rootId, generation)
    if (clearReady === true) root.ready.clear()
  }

  async function applyEligible(rootId, root, generation, witness) {
    if (root.generation !== generation || stopping) { root.dirty = true; return }
    clearBackoff(root)
    const currentWaiting = await waitingRecordsFor(rootId)
    if (root.generation !== generation || stopping) { root.dirty = true; return }
    if (currentWaiting.length === 0) { cleanupRoot(rootId); return }
    const byId = new Map(currentWaiting.map(record => [record.id, record]))
    for (const [id, timer] of [...root.quietTimers]) {
      if (!byId.has(id)) {
        try { timer.cancel?.() } catch { /* already fired */ }
        root.quietTimers.delete(id)
        root.deadlines.delete(id)
        root.ready.delete(id)
        waitingInfo.delete(id)
      }
    }
    const now = Date.now()
    for (const record of currentWaiting) {
      if (root.ready.has(record.id)) continue
      if (!root.deadlines.has(record.id)) {
        const deadline = now + windowMs
        root.deadlines.set(record.id, deadline)
        armQuietTimer(root, record.id, generation, deadline)
      }
      waitingInfo.set(record.id, { rootId, reason: 'checking' })
    }
    const readyRecords = currentWaiting.filter(record => root.ready.has(record.id))
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    for (const record of readyRecords) {
      if (stopping || root.generation !== generation) { root.dirty = true; break }
      const claimed = await claimRecord(record.id, witness, generation, root)
      if (claimed.stale === true) { root.dirty = true; break }
      root.ready.delete(record.id)
      root.deadlines.delete(record.id)
      const timer = root.quietTimers.get(record.id)
      if (timer !== undefined) {
        try { timer.cancel?.() } catch { /* already fired */ }
        root.quietTimers.delete(record.id)
      }
      if (claimed.won === true) {
        waitingInfo.delete(record.id)
        kickDelivery(record.id)
      } else if (claimed.code === 'conflict' || claimed.code === 'not-waiting') {
        // Cancel or another writer won; the next list / timer reflects the
        // actual durable state rather than claiming this entry was cancelled.
        waitingInfo.delete(record.id)
        root.dirty = true
      }
    }
  }

  async function recheckAtHead(witness, generation, signal) {
    const root = roots.get(witness.sourceId)
    if (root === undefined || root.generation !== generation || root.generation !== witness.generation) return false
    const agents = service('agents')
    if (agents === undefined || typeof agents.get !== 'function') return false
    const liveRoot = agents.get(witness.sourceId)
    if (witness.live === true) {
      if (liveRoot !== witness.rootAgent) return false
      if (Number(liveRoot.session?.seq) !== witness.nextSeq) return false
      if (liveRoot.status !== 'idle') return false
      if (!Array.isArray(liveRoot.inbox?.nextTurn) || !Array.isArray(liveRoot.inbox?.nextStep)) return false
      if (liveRoot.inbox.nextTurn.length > 0 || liveRoot.inbox.nextStep.length > 0) return false
    } else if (liveRoot !== undefined) {
      return false
    }
    const liveNow = currentLiveRefs(witness.sourceId, liveRoot)
    if (liveNow.unavailable === true) return false
    const expectedIds = witness.liveRefs.map(ref => ref.id).sort()
    const actualIds = liveNow.refs.map(agent => agent.id).sort()
    if (expectedIds.length !== actualIds.length || expectedIds.some((id, index) => id !== actualIds[index])) return false
    for (const ref of witness.liveRefs) {
      const now = liveNow.refs.find(agent => agent.id === ref.id)
      if (now !== ref.agent) return false
      if (now.status !== 'idle') return false
      if (!Array.isArray(now.inbox?.nextTurn) || !Array.isArray(now.inbox?.nextStep)) return false
      if (now.inbox.nextTurn.length > 0 || now.inbox.nextStep.length > 0) return false
    }
    const goals = goalsService()
    if (goals !== undefined && typeof goals.get === 'function') {
      for (const ref of witness.liveRefs) {
        const check = refreshGoalReason(ref.agent, goals)
        if (!check.ok) return false
        if (check.armed === true) return false
      }
    }
    const liveIds = new Set(witness.liveRefs.map(ref => ref.id))
    const controller = ctx.sessionController
    for (const sessionId of witness.stateIds) {
      if (signal.aborted) return false
      let state
      try { state = await controller.state({ sessionId }, signal) } catch { return false }
      if (!isRecord(state) || !Array.isArray(state.pendingInput) || state.pendingInput.length > 0 || state.running === true) return false
      if (liveIds.has(sessionId)) {
        if (state.active !== true || !Array.isArray(state.queue) || state.queue.length > 0) return false
      } else {
        if (state.active === true) return false
        if (Array.isArray(state.queue) && state.queue.length > 0) return false
      }
      if (root.generation !== generation || signal.aborted) return false
    }
    return true
  }

  async function claimRecord(recordId, witness, generation, root) {
    return await serialize(async () => {
      if (stopping) return { stale: true }
      if (roots.get(witness.sourceId) !== root || root.generation !== generation || witness.generation !== generation) {
        return { stale: true }
      }
      const signal = AbortSignal.timeout(Math.min(listTimeoutMs, 10_000))
      const verified = await recheckAtHead(witness, generation, signal)
      if (stopping) return { stale: true }
      if (root.generation !== generation) return { stale: true }
      if (!verified) {
        invalidateRoot(witness.sourceId)
        return { stale: true }
      }
      let current
      try { current = (await table()).get(recordId) } catch (error) { warn('reading a record for claim failed: ' + messageOf(error)); return { stale: true } }
      if (current === undefined || current.status !== 'waiting') return { won: false, code: 'not-waiting' }
      const result = await guardedUpdate(recordId, { status: 'waiting', updatedAt: current.updatedAt }, (record, nowMs) => ({
        status: 'firing',
        claimedAt: isoAt(nowMs),
        attempts: record.attempts + 1,
      }))
      if (result.ok !== true) return { won: false, code: result.code, current: result.current }
      return { won: true, record: result.record }
    })
  }

  // ---------------------------------------------------------------------
  // Delivery, acceptance evidence and recovery
  // ---------------------------------------------------------------------

  function kickDelivery(id) {
    if (stopping) return
    if (inflightDeliveries.has(id)) return
    const next = deliveryChain.then(() => deliver(id), () => deliver(id))
    deliveryChain = next.then(() => undefined, () => undefined)
    const tracked = next.catch((error) => {
      if (!stopping) warn('delivery ' + id + ' threw: ' + codeOf(error) + ' ' + (error?.name ?? ''))
    }).finally(() => {
      if (inflightDeliveries.get(id) === tracked) inflightDeliveries.delete(id)
    })
    inflightDeliveries.set(id, tracked)
  }

  function scheduleReconcile(id, delay = 1500) {
    if (stopping || reconcileTimers.has(id)) return
    const tries = reconcileTries.get(id) ?? 0
    if (tries >= 3) return
    reconcileTries.set(id, tries + 1)
    const cancel = timerService.timeout(() => {
      reconcileTimers.delete(id)
      if (stopping) return
      void (async () => {
        try {
          const record = (await table()).get(id)
          if (record?.status === 'firing') kickDelivery(id)
        } catch (error) { warn('reconciling ' + id + ' failed: ' + messageOf(error)) }
      })()
    }, delay)
    reconcileTimers.set(id, typeof cancel === 'function' ? cancel : () => undefined)
  }

  function errorCodeText(error) {
    return codeOf(error) ?? (typeof error?.name === 'string' ? error.name : 'unknown-error')
  }

  async function failDelivery(record, failureCode, options = {}) {
    const message = boundedError(options.message ?? failureForCode(failureCode), maxErrorChars)
    let result
    try {
      result = await guardedUpdate(record.id, { status: 'firing', updatedAt: record.updatedAt }, (current) => ({
        status: 'failed',
        failureCode,
        error: message,
        ...(options.newSessionId === undefined ? {} : { newSessionId: options.newSessionId }),
      }))
    } catch (error) {
      // The last durable state remains firing. Reopen/Retry reconciles it
      // against the target log instead of pretending the failure was saved.
      warn('writing a delivery failure for ' + record.id + ' failed: ' + messageOf(error))
      scheduleReconcile(record.id)
      return undefined
    }
    if (result.ok !== true) {
      warn('recording failure for ' + record.id + ' lost a race; current status is ' + String(result.current?.status))
    }
    return result.ok === true ? result.record : undefined
  }

  async function markStarted(record, acceptedAtMs) {
    const acceptedIso = isoAt(Number.isFinite(acceptedAtMs) ? acceptedAtMs : Date.now())
    let result
    try {
      result = await guardedUpdate(record.id, { status: 'firing', updatedAt: record.updatedAt }, (current) => ({
        status: 'started',
        promptAcceptedAt: acceptedIso,
        newSessionId: current.newSessionId ?? record.newSessionId,
      }))
    } catch (error) {
      warn('writing started for ' + record.id + ' failed; durable firing remains: ' + messageOf(error))
      return undefined
    }
    if (result.ok === true) { reconcileTries.delete(record.id); return result.record }
    if (result.current?.status !== 'started') warn('marking ' + record.id + ' started failed with ' + result.code)
    return result.current?.status === 'started' ? result.current : undefined
  }

  /**
   * Best-effort durability checkpoint after admission. The documented
   * `{accepted:true}` path does not by itself flush the Session log; when the
   * optional Session store exposes flush, ask it to checkpoint this exact
   * Agent before the plugin's `started` write. A flush refusal is not a second
   * prompt and does not erase already-observed acceptance; the guarantee stays
   * the honest one in the plan (separate persistence boundaries).
   */
  async function checkpointTarget(sessionId) {
    try {
      const sessions = service('sessions')
      if (sessions === undefined || typeof sessions.flush !== 'function') return
      const agents = service('agents')
      const agent = agents?.get?.(sessionId)
      if (agent === undefined) return
      await sessions.flush(agent.session)
    } catch (error) { warn('session checkpoint after acceptance failed: ' + messageOf(error)) }
  }

  async function findAcceptance(record, signal) {
    const targetId = record.newSessionId
    if (typeof targetId !== 'string' || targetId.length === 0) return { found: false, noTarget: true }
    const query = service('sessionQuery')
    if (query === undefined || typeof query.observeSession !== 'function') return { found: false, unavailable: true }
    let observation
    try {
      observation = await query.observeSession(targetId, { signal, projectionMode: 'none' })
      const floor = Math.max(0, Number(observation.inheritedEventCount ?? 0))
      const requestId = core.followupRequestId ? core.followupRequestId(record) : 'dsm-followup-' + record.executionId
      let high = Number(observation.cursor) + 1
      let scanned = 0
      while (high > floor) {
        if (signal?.aborted) return { found: false, aborted: true }
        const low = Math.max(floor, high - READ_CHUNK)
        const events = await observation.data.readEvents(low, high)
        if (!Array.isArray(events)) return { found: false, unavailable: true }
        for (let index = events.length - 1; index >= 0; index -= 1) {
          const event = events[index]
          if (eventHasRequest(event, requestId, floor)) {
            const at = Number(event.time)
            return { found: true, acceptedAtMs: Number.isFinite(at) ? at : Date.now(), inheritedEventCount: floor }
          }
        }
        scanned += events.length
        if (scanned > MAX_SCAN_EVENTS) return { found: false, unavailable: true }
        high = low
      }
      return { found: false, inheritedEventCount: floor }
    } catch (error) {
      if (signal?.aborted) return { found: false, aborted: true }
      if (codeOf(error) === 'SESSION_QUERY_SESSION_NOT_FOUND') return { found: false, notFound: true }
      return { found: false, unavailable: true }
    } finally {
      try { observation?.[Symbol.dispose]?.() } catch { /* already disposed */ }
    }
  }

  function addAcceptanceWaiter(sessionId, requestId, inheritedEventCount) {
    const waiter = { sessionId, requestId, inheritedEventCount: Math.max(0, Number(inheritedEventCount ?? 0)), found: false, atMs: undefined }
    let group = acceptWaiters.get(sessionId)
    if (group === undefined) { group = new Set(); acceptWaiters.set(sessionId, group) }
    group.add(waiter)
    return waiter
  }

  function dropAcceptanceWaiter(waiter) {
    const group = acceptWaiters.get(waiter.sessionId)
    if (group === undefined) return
    group.delete(waiter)
    if (group.size === 0) acceptWaiters.delete(waiter.sessionId)
  }

  function noteAcceptanceFromEvent(sessionId, event) {
    const group = acceptWaiters.get(sessionId)
    if (group === undefined || event === null || event === undefined) return
    for (const waiter of [...group]) {
      if (eventHasRequest(event, waiter.requestId, waiter.inheritedEventCount)) {
        waiter.found = true
        const at = Number(event.time)
        waiter.atMs = Number.isFinite(at) ? at : Date.now()
      }
    }
  }

  async function verifyTargetForPrompt(record, signal) {
    const archived = await archivedIds()
    if (record.newSessionId !== undefined && archived.includes(record.newSessionId)) {
      return { ok: false, code: 'destination-archived', recoveryAction: 'review' }
    }
    if (await workspaceRegistryPresent()) {
      let ws
      try { ws = await workspaces() } catch { return { ok: false, code: 'destination-missing', recoveryAction: 'review' } }
      const target = ws.find(candidate => candidate.id === record.targetWorkspaceId)
      if (target === undefined) return { ok: false, code: 'destination-missing', recoveryAction: 'review' }
      const ids = Array.isArray(target.sessionIds) ? target.sessionIds : []
      if (!ids.includes(record.newSessionId)) return { ok: false, code: 'ownership-ambiguous', recoveryAction: 'review' }
    }
    return { ok: true }
  }

  async function reconcileProposed(record, signal) {
    const proposed = record.proposedSessionId
    const registryPresent = await workspaceRegistryPresent()
    let ws = []
    if (registryPresent) {
      try { ws = await workspaces() } catch (error) { return { ok: false, code: 'destination-missing', message: failureForCode('destination-missing'), recoveryAction: 'retry' } }
      if (!ws.some(workspace => workspace.id === record.targetWorkspaceId)) {
        return { ok: false, code: 'destination-missing', recoveryAction: 'retry' }
      }
    }
    const summaries = await loadSummaries(signal)
    if (summaries === undefined) {
      return { ok: false, code: 'destination-unverified', recoveryAction: 'review' }
    }
    const existing = summaries.get(proposed)
    if (existing !== undefined) {
      const target = ws.find(workspace => workspace.id === record.targetWorkspaceId)
      const member = target === undefined ? false : Array.isArray(target.sessionIds) && target.sessionIds.includes(proposed)
      if (!registryPresent || (member && existing.blank === true && existing.origin !== 'subagent' && existing.origin !== 'side')) {
        return { ok: true, actualId: proposed, reused: true }
      }
      return {
        ok: false,
        code: 'ownership-ambiguous',
        recoveryAction: 'review',
        newSessionId: proposed,
      }
    }
    try {
      const created = await ctx.sessionController.create({ workspaceId: record.targetWorkspaceId, sessionId: proposed })
      const actualId = typeof created?.sessionId === 'string' && created.sessionId.length > 0 ? created.sessionId : undefined
      if (actualId === undefined) return { ok: false, code: 'session-create-failed', recoveryAction: 'retry' }
      return { ok: true, actualId, created: true }
    } catch (error) {
      if (stopping) return { ok: false, code: 'stopped' }
      const code = errorCodeText(error)
      const message = messageOf(error)
      if (code === 'workspace/not-found') return { ok: false, code: 'destination-missing', recoveryAction: 'retry' }
      if (code === 'session/workspace-attach-failed' || /attach/i.test(message)) {
        const attachedId = error?.sessionId ?? error?.details?.sessionId ?? error?.data?.sessionId ?? error?.params?.sessionId
        return {
          ok: false,
          code: 'ownership-ambiguous',
          recoveryAction: 'review',
          ...(typeof attachedId === 'string' ? { newSessionId: attachedId } : {}),
        }
      }
      return { ok: false, code: 'session-create-failed', recoveryAction: 'retry' }
    }
  }

  async function persistActualId(record, actualId) {
    if (record.newSessionId === actualId) return record
    let result
    try {
      result = await guardedUpdate(record.id, { status: 'firing', updatedAt: record.updatedAt }, () => ({
        newSessionId: actualId,
      }))
    } catch (error) {
      warn('persisting the actual destination id for ' + record.id + ' failed; will not prompt until reconciled: ' + messageOf(error))
      return undefined
    }
    if (result.ok === true) return result.record
    warn('persisting the actual destination id for ' + record.id + ' failed; will not prompt until reconciled')
    return undefined
  }

  async function buildContent(record, sessionId, signal) {
    const content = []
    if (record.text.length > 0) content.push({ type: 'text', text: record.text })
    for (const ref of record.images) {
      const stored = await ctx.attachments.readImage(ref, signal)
      content.push({
        type: 'image',
        mediaType: stored.ref.mediaType,
        data: Buffer.from(stored.data).toString('base64'),
        ...(ref.name === undefined ? {} : { name: ref.name }),
      })
    }
    for (const ref of record.files) {
      const uploaded = await ctx.fileUploads.uploadStream({
        sessionId,
        data: ctx.attachments.readFileStream(ref, signal),
        signal,
        ...(ref.name === undefined ? {} : { name: ref.name }),
      })
      content.push({ type: 'file', receiptId: uploaded.receiptId })
    }
    return content
  }

  async function deliver(id) {
    if (stopping) return
    let record
    try { record = (await table()).get(id) } catch (error) { warn('opening for delivery failed: ' + messageOf(error)); return }
    if (record === undefined || record.status !== 'firing') return
    const stopController = new AbortController()
    const timeoutController = new AbortController()
    const timeoutTimer = timerService.timeout(() => timeoutController.abort(), deliveryTimeoutMs)
    let signal
    try {
      signal = typeof AbortSignal.any === 'function'
        ? AbortSignal.any([stopController.signal, timeoutController.signal])
        : stopController.signal
    } catch { signal = stopController.signal }
    activeDeliveries.set(id, { stopController, timeoutController })
    let waiter
    try {
      if (record.newSessionId === undefined) {
        const reconciled = await reconcileProposed(record, signal)
        if (stopping || stopController.signal.aborted) return
        if (reconciled.ok !== true) {
          if (reconciled.code === 'stopped') return
          await failDelivery(record, reconciled.code, {
            message: failureForCode(reconciled.code),
            ...(reconciled.newSessionId === undefined ? {} : { newSessionId: reconciled.newSessionId }),
          })
          return
        }
        const stored = await persistActualId(record, reconciled.actualId)
        if (stored === undefined) { scheduleReconcile(id); return }
        record = stored
      }
      if (stopping || stopController.signal.aborted) return

      // Acceptance evidence in the target's own durable log comes first on
      // recovery and retry, even if attachments have disappeared since.
      const before = await findAcceptance(record, signal)
      if (stopping || stopController.signal.aborted) return
      if (before.found === true) {
        await checkpointTarget(record.newSessionId)
        const started = await markStarted(record, before.acceptedAtMs)
        if (started === undefined) scheduleReconcile(id)
        return
      }
      if (before.notFound === true) {
        await failDelivery(record, 'destination-missing', { message: failureForCode('destination-missing') })
        return
      }
      if (before.unavailable === true || before.aborted === true) {
        if (!stopping) await failDelivery(record, 'ownership-ambiguous', { message: failureForCode('ownership-ambiguous') })
        return
      }
      const verified = await verifyTargetForPrompt(record, signal)
      if (verified.ok !== true) {
        await failDelivery(record, verified.code, { message: failureForCode(verified.code) })
        return
      }

      let content
      try {
        content = await buildContent(record, record.newSessionId, signal)
      } catch (error) {
        if (stopping || stopController.signal.aborted) return
        await failDelivery(record, 'attachments-unavailable', { message: failureForCode('attachments-unavailable') })
        return
      }
      if (stopping || stopController.signal.aborted) return

      const requestId = core.followupRequestId ? core.followupRequestId(record) : 'dsm-followup-' + record.executionId
      waiter = addAcceptanceWaiter(record.newSessionId, requestId, before.inheritedEventCount ?? 0)
      let result
      let thrown
      try {
        result = await ctx.sessionController.prompt({
          sessionId: record.newSessionId,
          requestId,
          mode: 'queue',
          content,
          clientTimeZone: record.timeZone,
        }, signal)
      } catch (error) {
        thrown = error
      }
      let evidence = result?.accepted === true
      let acceptedAtMs = Date.now()
      if (waiter.found === true) { evidence = true; acceptedAtMs = waiter.atMs ?? acceptedAtMs }
      if (!evidence && !stopping && !stopController.signal.aborted) {
        let afterSignal
        try {
          afterSignal = AbortSignal.any([stopController.signal, AbortSignal.timeout(5000)])
        } catch { afterSignal = stopController.signal }
        const after = await findAcceptance(record, afterSignal)
        if (after.found === true) { evidence = true; acceptedAtMs = after.acceptedAtMs ?? acceptedAtMs }
      }
      dropAcceptanceWaiter(waiter)
      if (evidence) {
        await checkpointTarget(record.newSessionId)
        const started = await markStarted(record, acceptedAtMs)
        if (started === undefined) scheduleReconcile(id)
        return
      }
      if (stopping || stopController.signal.aborted) return
      if (timeoutController.signal.aborted) {
        await failDelivery(record, 'prompt-unconfirmed', { message: failureForCode('prompt-unconfirmed') })
        return
      }
      if (thrown !== undefined) {
        const code = errorCodeText(thrown)
        if (code === 'session/not-found') {
          await failDelivery(record, 'destination-missing', { message: failureForCode('destination-missing') })
        } else if (code === 'session/attachment-invalid' || code === 'session/attachment-too-large') {
          await failDelivery(record, 'attachments-unavailable', { message: failureForCode('attachments-unavailable') })
        } else if (/timeout|abort|transport|unconfirmed/i.test(code)) {
          await failDelivery(record, 'prompt-unconfirmed', { message: failureForCode('prompt-unconfirmed') })
        } else if (typeof codeOf(thrown) === 'string') {
          await failDelivery(record, 'prompt-rejected', { message: failureForCode('prompt-rejected') })
        } else {
          await failDelivery(record, 'prompt-unconfirmed', { message: failureForCode('prompt-unconfirmed') })
        }
        return
      }
      await failDelivery(record, 'prompt-unconfirmed', { message: failureForCode('prompt-unconfirmed') })
    } catch (error) {
      if (!stopping && !stopController.signal.aborted) {
        warn('delivery ' + id + ' failed unexpectedly: ' + errorCodeText(error))
        try {
          const current = (await table()).get(id)
          if (current?.status === 'firing') await failDelivery(current, 'prompt-unconfirmed', { message: failureForCode('prompt-unconfirmed') })
        } catch { /* last durable state remains for reopen */ }
      }
    } finally {
      if (waiter !== undefined) dropAcceptanceWaiter(waiter)
      try { timeoutTimer?.() } catch { /* already fired */ }
      const active = activeDeliveries.get(id)
      if (active?.stopController === stopController) activeDeliveries.delete(id)
    }
  }

  // ---------------------------------------------------------------------
  // Routes and public operations
  // ---------------------------------------------------------------------

  async function listSources(request) {
    const url = new URL(request.url, 'http://localhost')
    const requested = url.searchParams.get('sessionId')
    const unavailable = engineUnavailable()
    if (requested !== null) {
      const looked = await lookupSource(requested)
      if (looked.ok !== true) return jsonError(looked.code, looked.message)
      const listed = await sourceRowsFromList(AbortSignal.timeout(listTimeoutMs))
      const wsForResponse = listed.ok === true ? listed.ws : await workspaces()
      return jsonOk({
        items: listed.ok === true ? listed.rows : [looked.row],
        workspaces: wsForResponse.map(workspace => ({ id: workspace.id, title: typeof workspace.title === 'string' ? workspace.title : '', path: typeof workspace.path === 'string' ? workspace.path : '' })),
        now: Date.now(),
        totalEligible: listed.ok === true ? listed.rows.length : 1,
        selected: looked.row,
        timing: looked.timing,
        available: unavailable === undefined,
        ...(unavailable === undefined ? {} : { reason: unavailable }),
      })
    }
    const listed = await sourceRowsFromList(AbortSignal.timeout(listTimeoutMs))
    if (listed.ok !== true) return jsonError(listed.code, listed.message)
    return jsonOk({
      items: listed.rows,
      workspaces: listed.ws.map(workspace => ({ id: workspace.id, title: typeof workspace.title === 'string' ? workspace.title : '', path: typeof workspace.path === 'string' ? workspace.path : '' })),
      now: Date.now(),
      totalEligible: listed.rows.length,
      available: unavailable === undefined,
      ...(unavailable === undefined ? {} : { reason: unavailable }),
    })
  }

  async function validateSourceForSave(sourceSessionId, workspacesList, summaries, archived) {
    if (!workspaceRegistryPresentSync()) { /* checked later by workspace validation */ }
    const summary = summaries.get(sourceSessionId)
    if (summary === undefined) return { ok: false, code: 'unknown-session', message: 'That conversation is no longer available.' }
    if (archived.includes(sourceSessionId) || summary.archived === true) return { ok: false, code: 'archived-session', message: 'That conversation is archived.' }
    if (!sourceEligible(summary, archived)) return { ok: false, code: 'unsupported-session', message: 'That kind of conversation cannot start a follow-up.' }
    return { ok: true }
  }

  function workspaceRegistryPresentSync() {
    try {
      const registry = service('workspaceRegistry')
      return registry !== undefined && registry !== null && typeof registry.list === 'function'
    } catch { return false }
  }

  async function createFollowup(validated) {
    const id = validated.id
    const inflight = inflightCreates.get(id)
    if (inflight !== undefined) {
      const previous = await inflight
      if (previous.ok !== true) return previous
      if (previous.record.submissionDigest === validated.submissionDigest) return previous
      return { ok: false, code: 'conflict', message: 'That queue request was already used for different content.' }
    }
    const task = createFresh(validated)
    inflightCreates.set(id, task)
    try { return await task } finally {
      if (inflightCreates.get(id) === task) inflightCreates.delete(id)
    }
  }

  async function createFresh(validated) {
    const currentTable = await table()
    const existing = currentTable.get(validated.id)
    if (existing !== undefined) {
      if (existing.submissionDigest === validated.submissionDigest) return { ok: true, record: existing, replayed: true }
      return { ok: false, code: 'conflict', message: 'That queue request was already used for different content.' }
    }
    const signal = AbortSignal.timeout(listTimeoutMs)
    const summaries = await loadSummaries(signal)
    if (summaries === undefined) return { ok: false, code: 'sources-unavailable', message: 'Couldn’t check the selected session. Try again.' }
    const archived = await archivedIds()
    const ws = await workspaces()
    const sourceCheck = await validateSourceForSave(validated.sourceSessionId, ws, summaries, archived)
    if (sourceCheck.ok !== true) return sourceCheck
    if (workspaceRegistryPresentSync()) {
      if (!ws.some(workspace => workspace.id === validated.targetWorkspaceId)) {
        return { ok: false, code: 'unknown-workspace', message: 'That destination workspace is no longer available.' }
      }
    } else {
      return { ok: false, code: 'followups-unavailable', message: 'The workspace service is unavailable, so follow-ups cannot be queued.' }
    }
    const records = await allRecords()
    if (records.filter(record => record.status === 'waiting' || record.status === 'firing').length >= maxPending) {
      return { ok: false, code: 'too-many-pending', message: 'At most ' + maxPending + ' follow-ups may wait at once.' }
    }
    // Resolve expiring staged IDs before saving images or creating anything.
    const files = []
    for (const fileId of validated.fileIds) {
      const staged = resolveStagedFile(fileId)
      if (staged === undefined) return { ok: false, code: 'unknown-file', message: 'One of the attached files is no longer available; attach it again.' }
      files.push({ attachmentId: fileId, name: staged.name, bytes: staged.bytes })
    }
    let images = []
    if (validated.images.length > 0) {
      try {
        images = await ctx.attachments.saveImages(validated.images.map(image => ({
          data: Buffer.from(image.data, 'base64'),
          mediaType: image.mediaType,
          ...(image.name === undefined ? {} : { name: image.name }),
        })))
      } catch (error) {
        return { ok: false, code: 'invalid-images', message: 'One of the attached images could not be saved.' }
      }
    }
    const nowMs = Date.now()
    const nowIso = isoAt(nowMs)
    let record
    try {
      record = core.parseFollowupRecord({
        id: validated.id,
        submissionDigest: validated.submissionDigest,
        executionId: options.randomUUID ? options.randomUUID() : (await import('node:crypto')).randomUUID(),
        proposedSessionId: 'session-' + (options.randomUUID ? options.randomUUID() : (await import('node:crypto')).randomUUID()),
        status: 'waiting',
        sourceSessionId: validated.sourceSessionId,
        targetWorkspaceId: validated.targetWorkspaceId,
        text: validated.text,
        images,
        files,
        timeZone: validated.timeZone,
        createdAt: nowIso,
        updatedAt: nowIso,
        attempts: 0,
      })
    } catch (error) {
      warn('minted follow-up record failed validation: ' + messageOf(error))
      return { ok: false, code: 'internal', message: 'The follow-up could not be saved.' }
    }
    try {
      // Recheck replay one last time synchronously before the put. Duplicate
      // in-flight saves are already coalesced by inflightCreates.
      const again = currentTable.get(validated.id)
      if (again !== undefined) {
        if (again.submissionDigest === validated.submissionDigest) return { ok: true, record: again, replayed: true }
        return { ok: false, code: 'conflict', message: 'That queue request was already used for different content.' }
      }
      await currentTable.put(record.id, record)
    } catch (error) {
      warn('saving a follow-up failed: ' + messageOf(error))
      return { ok: false, code: 'internal', message: 'The follow-up could not be saved. Your draft is still here; try again.' }
    }
    try {
      const root = ensureRoot(record.sourceSessionId)
      root.dirty = true
      scheduleRoot(root.id)
    } catch (error) {
      warn('starting observation after create failed: ' + messageOf(error))
    }
    return { ok: true, record, created: true }
  }

  async function handleCreate(request) {
    const body = await readJsonBody(request, maxBodyBytes)
    if (body.ok !== true) {
      return jsonError('invalid-request', 'The request body could not be read.')
    }
    const checked = core.validateFollowupCreate(body.value, Date.now())
    if (checked.ok !== true) return jsonError(publicCreateErrorCode(checked.code), checked.message ?? 'That follow-up is not valid.')
    const unavailable = engineUnavailable()
    if (unavailable !== undefined) {
      return jsonError('followups-unavailable', 'Follow-ups need services that are unavailable in this profile.')
    }
    try {
      const result = await createFollowup(checked.value)
      if (result.ok !== true) return jsonError(result.code, result.message)
      const row = await publicRowFor(result.record)
      return jsonOk({ followup: row, replayed: result.replayed === true })
    } catch (error) {
      warn('creating a follow-up failed: ' + messageOf(error))
      return jsonError('internal', 'The follow-up could not be saved. Your draft is still here; try again.')
    }
  }

  async function handleUpdate(request) {
    const body = await readJsonBody(request, maxBodyBytes)
    if (body.ok !== true) {
      return jsonError('invalid-request', 'The request body could not be read.')
    }
    const checked = core.validateFollowupEdit(body.value)
    if (checked.ok !== true) return jsonError(checked.code, checked.message)
    const edit = checked.value

    let result
    try {
      result = await serialize(async () => {
        const currentTable = await table()
        const current = currentTable.get(edit.id)
        if (current === undefined) return { ok: false, status: 404, code: 'not-found' }
        if (current.status !== 'waiting') {
          return { ok: false, status: 409, code: 'not-waiting', current }
        }
        if (current.updatedAt !== edit.updatedAt) {
          return { ok: false, status: 409, code: 'conflict', current }
        }
        if (edit.targetWorkspaceId !== undefined) {
          if (!workspaceRegistryPresentSync()) {
            return { ok: false, code: 'followups-unavailable', message: 'The workspace service is unavailable, so this follow-up cannot be changed.' }
          }
          const ws = await workspaces()
          if (!ws.some(workspace => workspace.id === edit.targetWorkspaceId)) {
            return { ok: false, code: 'unknown-workspace', message: 'That destination workspace is no longer available.' }
          }
        }

        const addedFiles = []
        if (edit.addFileIds !== undefined) {
          for (const fileId of edit.addFileIds) {
            const existing = current.files.find(ref => ref.attachmentId === fileId)
            if (existing !== undefined) {
              addedFiles.push({ ...existing })
              continue
            }
            const staged = resolveStagedFile(fileId)
            if (staged === undefined) {
              return { ok: false, code: 'unknown-file', message: 'One of the attached files is no longer available; attach it again.' }
            }
            addedFiles.push({ attachmentId: fileId, name: staged.name, bytes: staged.bytes })
          }
        }

        // Validate the merged result before saving new image bytes, so an
        // invalid edit (for example too many images) writes no attachments.
        let previewImages = []
        if (edit.addImages !== undefined) {
          previewImages = edit.addImages.map((image, index) => ({
            attachmentId: 'pending-image-' + index,
            mediaType: image.mediaType,
            bytes: core.estimateBase64Bytes(image.data),
            ...(image.name === undefined ? {} : { name: image.name }),
          }))
          const preview = core.mergeFollowupEdit(current, edit, { images: previewImages, files: addedFiles })
          if (preview.ok !== true) return preview
        }

        let addedImages = []
        if (edit.addImages !== undefined) {
          try {
            addedImages = await ctx.attachments.saveImages(edit.addImages.map(image => ({
              data: Buffer.from(image.data, 'base64'),
              mediaType: image.mediaType,
              ...(image.name === undefined ? {} : { name: image.name }),
            })))
          } catch (error) {
            return { ok: false, code: 'invalid-images', message: 'One of the attached images could not be saved.' }
          }
        }
        const merged = core.mergeFollowupEdit(current, edit, { images: addedImages, files: addedFiles })
        if (merged.ok !== true) return merged

        const updated = await guardedUpdate(current.id, { status: 'waiting', updatedAt: current.updatedAt }, () => ({
          text: merged.value.text,
          targetWorkspaceId: merged.value.targetWorkspaceId,
          images: merged.value.images,
          files: merged.value.files,
        }))
        if (updated.ok === true) return updated
        if (updated.code === 'not-found') return { ok: false, status: 404, code: 'not-found' }
        const latest = updated.current
        const code = latest?.status === 'waiting' ? 'conflict' : 'not-waiting'
        return { ok: false, status: 409, code, ...(latest === undefined ? {} : { current: latest }) }
      })
    } catch (error) {
      warn('editing ' + edit.id + ' failed: ' + messageOf(error))
      return jsonError('internal', 'The follow-up could not be updated.')
    }

    if (result.ok === true) {
      let row
      try {
        row = await publicRowFor(result.record)
      } catch (error) {
        warn('reading the edited follow-up row failed: ' + messageOf(error))
        row = publicRow(result.record, {})
      }
      return jsonOk({ followup: row })
    }
    if (result.current !== undefined) {
      let row
      try {
        row = await publicRowFor(result.current)
      } catch (error) {
        warn('reading the conflicted follow-up row failed: ' + messageOf(error))
        row = publicRow(result.current, {})
      }
      const message = result.code === 'not-waiting'
        ? 'This follow-up is no longer waiting to be edited.'
        : 'This follow-up changed before it could be saved.'
      return jsonConflict(result.code, message, row, result.status ?? 409)
    }
    if (result.code === 'not-found') return jsonError('not-found', 'That follow-up no longer exists.', 404)
    return jsonError(result.code, result.message ?? 'The follow-up could not be updated.', result.status ?? 200)
  }

  async function handleFollowupThumb(request) {
    const url = new URL(request.url, 'http://localhost')
    const id = url.searchParams.get('id')
    const attachmentId = url.searchParams.get('attachmentId')
    if (id === null || id.length === 0 || attachmentId === null || attachmentId.length === 0) {
      return jsonError('invalid-request', 'id and attachmentId query parameters are required.')
    }
    const record = (await table()).get(id)
    if (record === undefined) return jsonError('not-found', 'That follow-up no longer exists.', 404)
    const ref = record.images.find(image => image.attachmentId === attachmentId)
    if (ref === undefined) return jsonError('not-found', 'That image is not attached to this follow-up.', 404)
    try {
      const stored = await ctx.attachments.readImage(ref)
      const bytes = stored?.data
      if (bytes === undefined) return jsonError('not-found', 'That image is no longer stored.', 404)
      return new Response(bytes, {
        status: 200,
        headers: {
          'content-type': stored.ref?.mediaType ?? ref.mediaType,
          'cache-control': THUMB_CACHE_CONTROL,
        },
      })
    } catch (error) {
      return jsonError('not-found', messageOf(error), 404)
    }
  }

  async function handleList(request) {
    const url = new URL(request.url, 'http://localhost')
    const scope = parseScope(url)
    if (scope.error !== undefined) return jsonError('invalid-request', 'scope must be all or workspace, with workspaceId when scoped.')
    let records
    try { await prune(); records = await allRecords() } catch (error) {
      warn('listing follow-ups failed: ' + messageOf(error))
      return jsonError('followups-unavailable', 'Follow-ups could not be read right now.')
    }
    const now = Date.now()
    const scoped = records.filter(record => inScope(record, scope))
    const pending = scoped.filter(record => record.status === 'waiting' || record.status === 'firing').length
    const clearable = scoped.filter(record => record.status === 'started' || record.status === 'cancelled').length
    const visible = scoped.filter(record => visibleInList(record, now))
    const order = record => record.status === 'waiting' || record.status === 'firing' ? 0 : record.status === 'failed' ? 1 : 2
    visible.sort((left, right) => {
      const delta = order(left) - order(right)
      if (delta !== 0) return delta
      if (order(left) === 2) return settledAtMs(right) - settledAtMs(left)
      return Date.parse(left.createdAt) - Date.parse(right.createdAt) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    })
    let items
    try { items = await publicRowsFor(visible) } catch (error) {
      warn('reading names for follow-up rows failed: ' + messageOf(error))
      items = visible.map(record => publicRow(record, {}))
    }
    const unavailable = engineUnavailable()
    return jsonOk({
      items,
      pending,
      clearable,
      scope: scope.kind,
      ...(scope.kind === 'workspace' ? { workspaceId: scope.workspaceId } : {}),
      now,
      available: unavailable === undefined,
      ...(unavailable === undefined ? {} : { reason: unavailable }),
    })
  }

  async function readGuardedBody(request) {
    const body = await readJsonBody(request, 16 * 1024)
    if (body.ok !== true) return { error: jsonError('invalid-request', 'The request body could not be read.') }
    const id = typeof body.value?.id === 'string' ? body.value.id.trim() : ''
    const updatedAt = typeof body.value?.updatedAt === 'string' ? body.value.updatedAt : ''
    if (id.length === 0 || updatedAt.length === 0) return { error: jsonError('invalid-request', 'A follow-up id and updatedAt are required.') }
    return { id, updatedAt }
  }

  async function handleCancel(request) {
    const parsed = await readGuardedBody(request)
    if (parsed.error !== undefined) return parsed.error
    try {
      const result = await serialize(async () => {
        const currentTable = await table()
        const current = currentTable.get(parsed.id)
        if (current === undefined) return { ok: false, code: 'not-found' }
        if (current.status !== 'waiting' || current.updatedAt !== parsed.updatedAt) return { ok: false, code: 'conflict', current }
        const updated = await guardedUpdate(current.id, { status: 'waiting', updatedAt: current.updatedAt }, () => ({ status: 'cancelled' }))
        if (updated.ok === true) {
          waitingInfo.delete(current.id)
          const root = roots.get(current.sourceSessionId)
          if (root !== undefined) {
            const timer = root.quietTimers.get(current.id)
            if (timer !== undefined) { try { timer.cancel?.() } catch { /* already fired */ } }
            root.quietTimers.delete(current.id)
            root.deadlines.delete(current.id)
            root.ready.delete(current.id)
            void refreshRootMembership(current.sourceSessionId)
          }
        }
        return updated
      })
      if (result.ok === true) return jsonOk({ followup: await publicRowFor(result.record) })
      if (result.current !== undefined) {
        return jsonConflict('conflict', 'This follow-up changed before it could be cancelled.', await publicRowFor(result.current))
      }
      if (result.code === 'not-found') return jsonError('not-found', 'That follow-up no longer exists.')
      return jsonConflict('conflict', 'This follow-up changed before it could be cancelled.', undefined)
    } catch (error) {
      warn('cancelling ' + parsed.id + ' failed: ' + messageOf(error))
      return jsonError('internal', 'The follow-up could not be updated.')
    }
  }

  async function refreshRootMembership(rootId) {
    if (stopping) return
    try {
      const waiting = await waitingRecordsFor(rootId)
      if (waiting.length === 0) cleanupRoot(rootId)
      else {
        const root = roots.get(rootId)
        if (root !== undefined) scheduleRoot(rootId)
      }
    } catch (error) { warn('refreshing source membership failed: ' + messageOf(error)) }
  }

  async function handleRetry(request) {
    const parsed = await readGuardedBody(request)
    if (parsed.error !== undefined) return parsed.error
    let result
    try {
      result = await serialize(async () => {
        const currentTable = await table()
        const current = currentTable.get(parsed.id)
        if (current === undefined) return { ok: false, code: 'not-found' }
        if (current.status !== 'failed' || current.updatedAt !== parsed.updatedAt) return { ok: false, code: 'conflict', current }
        if (isPreClaimFailure(current)) {
          return await guardedUpdate(current.id, { status: 'failed', updatedAt: current.updatedAt }, () => ({
            status: 'waiting',
            claimedAt: undefined,
            failureCode: undefined,
            error: undefined,
          }))
        }
        if (recoveryActionFor(current) !== 'retry') return { ok: false, code: 'review-required', current }
        return await guardedUpdate(current.id, { status: 'failed', updatedAt: current.updatedAt }, (record, nowMs) => ({
          status: 'firing',
          claimedAt: isoAt(nowMs),
          attempts: record.attempts + 1,
          failureCode: undefined,
          error: undefined,
        }))
      })
    } catch (error) {
      warn('retrying ' + parsed.id + ' failed: ' + messageOf(error))
      return jsonError('internal', 'The follow-up could not be updated.')
    }
    if (result.ok === true) {
      const row = await publicRowFor(result.record)
      if (result.record.status === 'firing') {
        kickDelivery(result.record.id)
      } else if (result.record.status === 'waiting') {
        const root = ensureRoot(result.record.sourceSessionId)
        root.dirty = true
        scheduleRoot(root.id)
      }
      return jsonOk({ followup: row })
    }
    if (result.code === 'not-found') return jsonError('not-found', 'That follow-up no longer exists.')
    if (result.current !== undefined) {
      const row = await publicRowFor(result.current)
      if (result.code === 'review-required') return jsonConflict('review-required', 'This follow-up needs review in the destination session, not an automatic resend.', row)
      return jsonConflict('conflict', 'This follow-up changed before it could be retried.', row)
    }
    return jsonConflict('conflict', 'This follow-up changed before it could be retried.', undefined)
  }

  async function handleDismiss(request) {
    const parsed = await readGuardedBody(request)
    if (parsed.error !== undefined) return parsed.error
    try {
      const result = await serialize(async () => {
        const currentTable = await table()
        const current = currentTable.get(parsed.id)
        if (current === undefined) return { ok: false, code: 'not-found' }
        if (current.status !== 'failed' || current.updatedAt !== parsed.updatedAt) return { ok: false, code: 'conflict', current }
        await currentTable.delete(current.id)
        waitingInfo.delete(current.id)
        return { ok: true, record: current }
      })
      if (result.ok === true) {
        return jsonOk({ followup: null, dismissed: true, id: result.record.id })
      }
      if (result.code === 'not-found') return jsonError('not-found', 'That follow-up no longer exists.')
      if (result.current !== undefined) return jsonConflict('conflict', 'This follow-up changed before it could be dismissed.', await publicRowFor(result.current))
      return jsonConflict('conflict', 'This follow-up changed before it could be dismissed.', undefined)
    } catch (error) {
      warn('dismissing ' + parsed.id + ' failed: ' + messageOf(error))
      return jsonError('internal', 'The follow-up could not be updated.')
    }
  }

  async function clearSettled(scope) {
    return await serialize(async () => {
      let currentTable
      try { currentTable = await table() } catch (error) {
        warn('opening follow-ups for clear-history failed: ' + messageOf(error))
        return { removed: 0, failed: 0, unavailable: true }
      }
      const records = [...currentTable.entries()].map(([, record]) => record)
        .filter(record => inScope(record, scope) && (record.status === 'started' || record.status === 'cancelled'))
      let removed = 0
      let failed = 0
      for (const record of records) {
        try {
          const deleted = await currentTable.delete(record.id)
          if (deleted === true) removed += 1
        } catch (error) {
          failed += 1
          warn('clearing settled follow-up ' + record.id + ' failed: ' + messageOf(error))
        }
      }
      return { removed, failed }
    })
  }

  // ---------------------------------------------------------------------
  // Signals: invalidate and return. Never await a tree inside a hook.
  // ---------------------------------------------------------------------

  function resolveKnownRoot(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
    if (roots.has(sessionId)) return sessionId
    let current = memberRoots.get(sessionId)
    if (current !== undefined && roots.has(current)) return current
    let cursor = sessionId
    const seen = new Set()
    while (typeof cursor === 'string' && !seen.has(cursor)) {
      seen.add(cursor)
      const parent = parentLinks.get(cursor)
      if (parent === undefined) break
      if (roots.has(parent)) return parent
      cursor = parent
    }
    return undefined
  }

  function rememberParent(childId, parentId) {
    if (typeof childId !== 'string' || typeof parentId !== 'string') return
    parentLinks.set(childId, parentId)
    if (parentLinks.size > 5000) {
      const first = parentLinks.keys().next()
      if (first.done !== true) parentLinks.delete(first.value)
    }
  }

  function invalidateAttributed(sessionId, agent, conservativeUnknown = false) {
    if (roots.size === 0) return
    if (typeof sessionId === 'string') {
      if (roots.has(sessionId)) { invalidateRoot(sessionId); return }
      const known = resolveKnownRoot(sessionId)
      if (known !== undefined) { invalidateRoot(known); return }
    }
    const sub = subagentsService()
    if (agent !== undefined && sub !== undefined && typeof sub.rootOf === 'function') {
      try {
        const rootAgent = sub.rootOf(agent)
        if (rootAgent?.id !== undefined && roots.has(rootAgent.id)) {
          invalidateRoot(rootAgent.id)
          if (typeof agent?.id === 'string') memberRoots.set(agent.id, rootAgent.id)
          return
        }
        return
      } catch { /* uncertain attribution below */ }
    }
    const header = agent?.session?.header
    if (typeof header?.parentSession === 'string' && header.origin === 'subagent') {
      const fromParent = resolveKnownRoot(header.parentSession)
      if (fromParent !== undefined) {
        if (typeof header.id === 'string') rememberParent(header.id, header.parentSession)
        invalidateRoot(fromParent)
        return
      }
      if (header.origin === 'subagent' && conservativeUnknown) {
        for (const id of roots.keys()) invalidateRoot(id)
      }
      return
    }
    if (conservativeUnknown === true) {
      for (const id of roots.keys()) invalidateRoot(id)
    }
  }

  function addListener(name, handler) {
    if (typeof ctx.on !== 'function') return
    try {
      const remove = ctx.on(name, handler)
      if (typeof remove === 'function') listeners.push(remove)
    } catch (error) { warn('registering ' + name + ' listener failed: ' + messageOf(error)) }
  }

  function registerSignals() {
    addListener('session/event', (session, event) => {
      try {
        const sessionId = session?.id ?? session?.header?.id
        if (typeof sessionId === 'string') noteAcceptanceFromEvent(sessionId, event)
        invalidateAttributed(sessionId, undefined, false)
      } catch (error) { warn('handling session/event failed: ' + messageOf(error)) }
    })
    addListener('session/created', (session) => {
      try {
        const agentLike = { session, id: session?.id ?? session?.header?.id }
        invalidateAttributed(agentLike.id, agentLike, false)
      } catch (error) { warn('handling session/created failed: ' + messageOf(error)) }
    })
    addListener('session/disposed', (session) => {
      try {
        const agentLike = { session, id: session?.id ?? session?.header?.id }
        invalidateAttributed(agentLike.id, agentLike, false)
      } catch (error) { warn('handling session/disposed failed: ' + messageOf(error)) }
    })
    addListener('agent/created', (payload) => {
      try {
        const agent = payload?.agent ?? payload
        const id = agent?.id ?? agent?.session?.id
        invalidateAttributed(id, agent, true)
      } catch (error) { warn('handling agent/created failed: ' + messageOf(error)) }
    })
    addListener('agent/disposed', (payload) => {
      try {
        const agent = payload?.agent ?? payload
        const id = agent?.id ?? agent?.session?.id
        invalidateAttributed(id, agent, true)
      } catch (error) { warn('handling agent/disposed failed: ' + messageOf(error)) }
    })
    addListener('agent/status', (payload) => {
      try { invalidateAttributed(payload?.agent?.id, payload?.agent, false) } catch (error) { warn('handling agent/status failed: ' + messageOf(error)) }
    })
    for (const name of ['agent/inbox/inserted', 'agent/inbox/claimed', 'agent/inbox/discarded']) {
      addListener(name, (payload) => {
        try { invalidateAttributed(payload?.agent?.id, payload?.agent, false) } catch (error) { warn('handling ' + name + ' failed: ' + messageOf(error)) }
      })
    }
    for (const name of ['subagent/start', 'subagent/end']) {
      addListener(name, (info) => {
        try {
          if (!isRecord(info)) return
          if (typeof info.id === 'string' && typeof info.parentSessionId === 'string') rememberParent(info.id, info.parentSessionId)
          let rootId
          if (typeof info.runId === 'string') rootId = runRoots.get(info.runId)
          if (rootId === undefined && typeof info.parentSessionId === 'string') {
            rootId = roots.has(info.parentSessionId) ? info.parentSessionId : resolveKnownRoot(info.parentSessionId)
          }
          if (rootId === undefined && typeof info.id === 'string') rootId = resolveKnownRoot(info.id)
          if (rootId !== undefined) {
            if (typeof info.id === 'string') memberRoots.set(info.id, rootId)
            if (typeof info.runId === 'string') {
              runRoots.set(info.runId, rootId)
              if (runRoots.size > 5000) {
                const first = runRoots.keys().next()
                if (first.done !== true) runRoots.delete(first.value)
              }
            }
            invalidateRoot(rootId)
          }
        } catch (error) { warn('handling ' + name + ' failed: ' + messageOf(error)) }
      })
    }
    addListener('workspace/session-archived', (payload) => {
      try {
        const id = typeof payload === 'string' ? payload : payload?.sessionId ?? payload?.request?.sessionId
        if (typeof id === 'string') invalidateAttributed(id, undefined, false)
      } catch (error) { warn('handling workspace/session-archived failed: ' + messageOf(error)) }
    })
    addListener('goal/activation-changed', (payload) => {
      try {
        if (typeof payload?.sessionId === 'string') invalidateAttributed(payload.sessionId, undefined, false)
      } catch (error) { warn('handling goal/activation-changed failed: ' + messageOf(error)) }
    })
    addListener('goal/changed', (payload) => {
      try { invalidateAttributed(payload?.agent?.id, payload?.agent, false) } catch (error) { warn('handling goal/changed failed: ' + messageOf(error)) }
    })
    addListener('subagent/provider-removed', () => {
      try { for (const id of roots.keys()) invalidateRoot(id) } catch (error) { warn('handling subagent/provider-removed failed: ' + messageOf(error)) }
    })
  }

  async function start() {
    if (started || stopping) return
    started = true
    registerSignals()
    let domain
    try { domain = await opened() } catch (error) {
      warn('opening the follow-up domain failed; timed schedules stay available: ' + messageOf(error))
      return
    }
    if (stopping) return
    try { await prune() } catch (error) { warn('initial follow-up prune failed: ' + messageOf(error)) }
    let records
    try { records = await allRecords() } catch (error) { warn('loading follow-ups on startup failed: ' + messageOf(error)); return }
    if (stopping) return
    for (const record of records) {
      if (record.status === 'waiting') {
        const root = ensureRoot(record.sourceSessionId)
        root.dirty = true
        scheduleRoot(root.id)
      } else if (record.status === 'firing') {
        kickDelivery(record.id)
      }
    }
  }

  async function dispose() {
    if (stopping) return
    stopping = true
    for (const remove of listeners.splice(0)) { try { remove() } catch { /* already removed */ } }
    for (const root of roots.values()) {
      root.generation += 1
      clearQuiet(root)
      clearBackoff(root)
      try { root.abort?.abort() } catch { /* already aborted */ }
    }
    roots.clear()
    waitingInfo.clear()
    acceptWaiters.clear()
    for (const cancel of reconcileTimers.values()) { try { cancel?.() } catch { /* already fired */ } }
    reconcileTimers.clear()
    for (const active of activeDeliveries.values()) {
      try { active.stopController.abort() } catch { /* already aborted */ }
      try { active.timeoutController.abort() } catch { /* already aborted */ }
    }
    activeDeliveries.clear()
    const pending = opening
    opening = undefined
    handle = undefined
    if (pending !== undefined) {
      try { const domain = await pending; await domain.domain.close() } catch { /* teardown is best effort */ }
    }
  }

  return {
    start,
    dispose,
    handleCreate,
    handleUpdate,
    handleList,
    handleCancel,
    handleRetry,
    handleDismiss,
    handleFollowupThumb,
    handleSources: listSources,
    clearSettled,
    /** Test/diagnostic hooks with no UI contract. */
    _internals: {
      roots,
      waitingInfo,
      inspectSource,
      classifyTurnLog,
      engineUnavailable,
      publicRow,
      recoveryActionFor,
    },
  }
}
