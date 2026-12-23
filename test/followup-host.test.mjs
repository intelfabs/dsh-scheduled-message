/**
 * Follow-up sessions: deterministic Host smoke tests.
 *
 * The real index.js is loaded against an in-memory simulation of the passive
 * Session services. A fake clock drives ctx.timer.timeout directly, so the
 * three-second quiet window and long recovery timeouts are tested at exact
 * boundaries instead of by sleeping.
 */

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { register } from 'node:module'
import test from 'node:test'
import { createStorageDomainStub } from './support/storage-domain-stub.mjs'

const PREFIX = '/api/dsh-scheduled-message'
const FOLLOWUPS = {
  sources: PREFIX + '/followups/sources',
  create: PREFIX + '/followups/create',
  update: PREFIX + '/followups/update',
  list: PREFIX + '/followups/list',
  thumb: PREFIX + '/followups/thumb',
  cancel: PREFIX + '/followups/cancel',
  retry: PREFIX + '/followups/retry',
  dismiss: PREFIX + '/followups/dismiss',
}

const realNow = Date.now
const realSetImmediate = setImmediate

const clock = { now: Date.parse('2026-12-22T12:00:00.000Z') }

async function flush(rounds = 16) {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => realSetImmediate(resolve))
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createWorld(options = {}) {
  const sessions = new Map()
  const workspaces = options.workspaces ?? [
    { id: 'ws-shop', title: 'Shop', path: 'C:/work/shop', sessionIds: ['src-fix', 'src-review'] },
    { id: 'ws-docs', title: 'Docs', path: 'C:/work/docs', sessionIds: ['src-notes'] },
    { id: 'ws-same-1', title: 'Same', path: 'C:/one/same', sessionIds: ['src-same-1'] },
    { id: 'ws-same-2', title: 'Same', path: 'C:/two/same', sessionIds: ['src-same-2'] },
  ]
  const archived = options.archived ?? []
  const listeners = new Map()
  const routes = new Map()
  const timers = []
  let timerSeq = 0
  const prompts = []
  const creates = []
  const accepted = new Set()
  const emitter = (name, ...args) => {
    for (const listener of [...(listeners.get(name) ?? [])]) {
      try { const value = listener(...args); if (value && typeof value.catch === 'function') value.catch(() => undefined) } catch { /* test listener */ }
    }
  }

  const world = {
    sessions, workspaces, archived, clock, timers,
    routes, prompts, creates, accepted, emitter, listeners,
    promptMode: 'accept',
    createResult: undefined,
    createError: undefined,
    listError: undefined,
    listCalls: 0,
    stateError: undefined,
    descendants: new Map(),
    rootMap: new Map(),
    descendantsError: undefined,
    rootOfErrorIds: new Set(),
    goals: new Map(),
    goalsErrorIds: new Set(),
    treeWait: undefined,
    withSubagents: options.withSubagents !== false,
    withGoals: options.withGoals !== false,
    fileBytes: new Map(),
    imageBytes: new Map(),
    stagedUploads: new Map(),
    uploads: [],
    resolveCalls: [],
    saveImagesCalls: 0,
    saveImagesHook: undefined,
    beforeUpdate: undefined,
  }

  function addSession(input) {
    const session = {
      id: input.id,
      title: input.title ?? undefined,
      updatedAt: input.updatedAt ?? clock.now,
      blank: input.blank === true,
      origin: input.origin,
      archived: input.archived === true,
      live: input.live === true,
      running: input.running === true,
      status: input.running === true ? 'running' : 'idle',
      pendingInput: [...(input.pendingInput ?? [])],
      queue: [...(input.queue ?? [])],
      nextTurn: [...(input.nextTurn ?? input.queue ?? [])],
      nextStep: [...(input.nextStep ?? [])],
      events: [],
      revision: 1,
      inboxProjection: input.inboxProjection,
      runningDuringTreeWait: false,
    }
    if (input.events !== undefined) session.events = input.events.map((event, seq) => ({ seq, time: clock.now, ...event }))
    if (input.inboxProjection !== undefined) session.inboxProjection = input.inboxProjection
    if (input.root !== undefined) world.rootMap.set(session.id, input.root)
    if (input.goal !== undefined) world.goals.set(session.id, input.goal)
    sessions.set(session.id, session)
    if (input.workspaceId !== undefined) {
      const workspace = workspaces.find(candidate => candidate.id === input.workspaceId)
      if (workspace !== undefined && !workspace.sessionIds.includes(session.id)) workspace.sessionIds.push(session.id)
    }
    return session
  }

  function append(session, type, data, extra = {}) {
    const event = { seq: session.events.length, time: clock.now, type, data, ...extra }
    session.events.push(event)
    session.revision += 1
    emitter('session/event', { id: session.id, header: { id: session.id }, inheritedEventCount: 0, seq: session.events.length }, event)
    return event
  }

  function turnStart(session, turn, extra = {}) {
    return append(session, 'turn/start', { turn }, extra)
  }

  function assistant(session, turn, text, extra = {}, step = 0) {
    const content = typeof text === 'string'
      ? (text.length === 0 ? [] : [{ type: 'text', text }])
      : text
    return append(session, 'assistant/message', {
      turn, step, message: { role: 'assistant', content }, ...extra,
    }, extra.eventExtra)
  }

  function turnEnd(session, turn, kind = 'completed', extra = {}) {
    return append(session, 'turn/end', { turn, reason: { kind } }, extra)
  }

  function addCompleted(id, text = 'All done.', input = {}) {
    const session = addSession({ id, title: input.title ?? 'Completed work', updatedAt: input.updatedAt ?? clock.now, blank: false, live: true, workspaceId: input.workspaceId ?? 'ws-shop', ...input })
    turnStart(session, 1)
    assistant(session, 1, text)
    turnEnd(session, 1, 'completed')
    return session
  }

  world.addSession = addSession
  world.addCompleted = addCompleted
  world.append = append
  world.turnStart = turnStart
  world.assistant = assistant
  world.turnEnd = turnEnd

  const summaries = () => [...sessions.values()]
    .filter(session => !world.hideFromList?.has(session.id))
    .map(session => ({
      sessionId: session.id,
      updatedAt: session.updatedAt,
      blank: session.blank,
      ...(session.origin === undefined ? {} : { origin: session.origin }),
      running: session.running,
      agentAvailable: session.live,
      projections: session.title !== null && session.title !== undefined ? { kind: 'sequenced', asOfSeq: session.events.length - 1, values: { title: session.title } } : { kind: 'sequenced', asOfSeq: session.events.length - 1, values: {} },
    }))

  const sessionQuery = {
    async observeSession(sessionId, opts = {}) {
      if (world.observeError !== undefined) {
        const error = world.observeError
        world.observeError = undefined
        throw error
      }
      const session = sessions.get(sessionId)
      if (session === undefined) {
        const error = new Error('session not found')
        error.code = 'SESSION_QUERY_SESSION_NOT_FOUND'
        throw error
      }
      if (opts.signal?.aborted) {
        const error = new Error('aborted')
        error.code = 'SESSION_QUERY_ABORTED'
        throw error
      }
      const cursor = session.events.length - 1
      const inbox = session.inboxProjection ?? {
        'next-turn': session.live ? session.nextTurn : [],
        'next-step': session.live ? session.nextStep : [],
      }
      const projectionValues = { title: session.title ?? null, inbox }
      return {
        source: session.live ? 'live' : 'prepared',
        header: { id: session.id, origin: session.origin, createdAt: session.updatedAt },
        inheritedEventCount: session.inheritedEventCount ?? 0,
        cursor,
        ...(session.live ? {} : { revision: session.revision }),
        projections: opts.projectionMode === 'none' ? undefined : { values: projectionValues },
        data: {
          async readEvents(from, to) {
            if (opts.signal?.aborted) {
              const error = new Error('aborted')
              error.code = 'SESSION_QUERY_ABORTED'
              throw error
            }
            if (world.readHook !== undefined) await world.readHook(session, from, to)
            return session.events.slice(from, to)
          },
        },
        [Symbol.dispose]() { this.disposed = true },
      }
    },
  }

  const agentObjects = new Map()
  const agents = {
    get(id) {
      const session = sessions.get(id)
      if (session === undefined || !session.live) return undefined
      let agent = agentObjects.get(id)
      if (agent === undefined) {
        agent = {
          id: session.id,
          get status() { return session.running ? 'running' : 'idle' },
          get session() {
            return { id: session.id, seq: session.events.length, inheritedEventCount: session.inheritedEventCount ?? 0, header: { id: session.id, parentSession: session.parentSession, origin: session.origin } }
          },
          get inbox() { return { nextTurn: session.nextTurn, nextStep: session.nextStep } },
        }
        agentObjects.set(id, agent)
      }
      return agent
    },
    list() {
      return [...sessions.values()].filter(session => session.live).map(session => agents.get(session.id))
    },
  }

  const attachTarget = (request, actualId) => {
    const workspace = workspaces.find(candidate => candidate.id === request.workspaceId)
    if (workspace !== undefined && !workspace.sessionIds.includes(actualId)) workspace.sessionIds.unshift(actualId)
    if (!sessions.has(actualId)) {
      addSession({ id: actualId, live: true, blank: true, updatedAt: clock.now, workspaceId: request.workspaceId })
    }
  }

  world.acceptPrompt = request => {
    accepted.add(request.requestId)
    const session = sessions.get(request.sessionId)
    if (session !== undefined) {
      append(session, 'agent/inbox/spliced', {
        target: 'next-turn', start: 0, inserted: [{ id: 'msg-' + prompts.length, source: { kind: 'user', rpcId: request.requestId }, content: request.content }],
      })
    }
  }

  const sessionController = {
    async list(_request, _signal) {
      world.listCalls += 1
      if (world.listError !== undefined) {
        const error = world.listError
        world.listError = undefined
        throw error
      }
      return { items: summaries() }
    },
    async create(request) {
      creates.push(request)
      if (world.createError !== undefined) {
        const error = world.createError
        world.createError = undefined
        throw error
      }
      if (world.createHook !== undefined) return await world.createHook(request)
      const proposed = request.sessionId
      if (world.createResult !== undefined) {
        const actualId = typeof world.createResult === 'function' ? world.createResult(request) : world.createResult
        attachTarget(request, actualId)
        return { sessionId: actualId }
      }
      if (proposed !== undefined && sessions.has(proposed) && sessions.get(proposed).blank === true && workspaces.find(w => w.id === request.workspaceId)?.sessionIds.includes(proposed)) {
        return { sessionId: proposed }
      }
      const actualId = proposed ?? 'new-' + randomUUID()
      attachTarget(request, actualId)
      return { sessionId: actualId }
    },
    async prompt(request, signal) {
      prompts.push(request)
      if (world.promptMode === 'hang') {
        return await new Promise((_, reject) => {
          const onAbort = () => { const error = new Error('timeout'); error.name = 'AbortError'; reject(error) }
          if (signal?.aborted) onAbort()
          else signal?.addEventListener('abort', onAbort, { once: true })
        })
      }
      if (world.promptMode === 'throw-before') {
        const error = new Error('busy'); error.code = 'session/agent-busy'; throw error
      }
      if (world.promptMode === 'no-evidence') return {}
      world.acceptPrompt(request)
      if (world.promptMode === 'evidence-then-throw') {
        const error = new Error('response lost'); error.name = 'AbortError'; throw error
      }
      return { accepted: true }
    },
    async state(request) {
      if (world.stateError !== undefined) {
        if (world.stateError.count === undefined) world.stateError.count = 0
        world.stateError.count += 1
        if (world.stateError.always === true || world.stateError.count === 1) {
          const error = world.stateError.error ?? new Error('state failed')
          if (world.stateError.once !== true) { /* kept for always */ }
          throw error
        }
      }
      const session = sessions.get(request.sessionId)
      if (session === undefined) { const error = new Error('not found'); error.code = 'SESSION_NOT_FOUND'; throw error }
      return session.live
        ? { cursor: session.events.length - 1, active: true, running: session.running, queue: [...session.queue], pendingInput: [...session.pendingInput] }
        : { cursor: session.events.length - 1, active: false, running: false, queue: null, pendingInput: [...session.pendingInput] }
    },
  }

  const subagents = world.withSubagents ? {
    rootOf(agent) {
      if (world.rootOfErrorIds.has(agent.id)) throw new Error('stale ownership')
      const rootId = world.rootMap.get(agent.id)
      if (rootId === undefined) return agents.get(agent.id) ?? agent
      return agents.get(rootId) ?? { id: rootId }
    },
    async listDescendants(rootId) {
      if (world.descendantsError !== undefined) {
        const error = world.descendantsError
        world.descendantsError = undefined
        throw error
      }
      return world.descendants.get(rootId) ?? []
    },
    async waitForTreeWork(root) {
      const hook = world.treeWait
      if (typeof hook === 'function') return await hook(root)
      return false
    },
  } : undefined

  const goals = world.withGoals ? {
    get(agent) {
      if (world.goalsErrorIds.has(agent.id)) throw new Error('goal service failed')
      return world.goals.get(agent.id)
    },
  } : undefined

  let imageSeq = 0
  const attachments = {
    async saveImages(inputs) {
      world.saveImagesCalls += 1
      if (typeof world.saveImagesHook === 'function') await world.saveImagesHook(inputs)
      return inputs.map(input => {
        imageSeq += 1
        const ref = { attachmentId: 'img-' + imageSeq, mediaType: input.mediaType, bytes: input.data.byteLength, ...(input.name === undefined ? {} : { name: input.name }) }
        world.imageBytes.set(ref.attachmentId, input.data)
        return ref
      })
    },
    async readImage(ref, signal) {
      if (signal?.aborted) throw new Error('aborted')
      const data = world.imageBytes.get(ref.attachmentId)
      if (data === undefined) throw new Error('missing image')
      return { ref, data }
    },
    async saveFileStream({ data, name }) {
      const chunks = []
      for await (const chunk of data) chunks.push(Buffer.from(chunk))
      const bytes = Buffer.concat(chunks)
      const ref = { attachmentId: 'upload-' + (world.fileBytes.size + 1), name: name ?? 'upload.bin', bytes: bytes.byteLength }
      world.fileBytes.set(ref.attachmentId, bytes)
      return ref
    },
    async *readFileStream(ref, signal) {
      if (signal?.aborted) throw new Error('aborted')
      const data = world.fileBytes.get(ref.attachmentId)
      if (data === undefined) throw new Error('missing file')
      yield data
    },
  }

  const fileUploads = {
    resolve(agent, receiptId) {
      world.resolveCalls.push({ owner: agent?.session?.id ?? agent?.id, receiptId })
      const entry = world.stagedUploads.get(receiptId)
      return entry === undefined ? undefined : { type: entry.type, attachment: entry.attachment }
    },
    async uploadStream({ sessionId, data, name, signal }) {
      if (signal?.aborted) throw new Error('aborted')
      const chunks = []
      for await (const chunk of data) chunks.push(Buffer.from(chunk))
      const bytes = Buffer.concat(chunks)
      const ref = { attachmentId: 'file-' + (world.fileBytes.size + 1), name: name ?? 'file', bytes: bytes.byteLength }
      world.fileBytes.set(ref.attachmentId, bytes)
      const receiptId = 'out-' + (world.uploads.length + 1)
      world.stagedUploads.set(receiptId, { type: 'file', attachment: ref })
      world.uploads.push({ sessionId, receiptId })
      return { receiptId, file: ref }
    },
  }

  const storageDomain = createStorageDomainStub(undefined, {
    beforeUpdate: async (event) => {
      if (typeof world.beforeUpdate === 'function') await world.beforeUpdate(event)
    },
  })
  const workspaceRegistry = {
    list: () => workspaces,
    get: id => workspaces.find(workspace => workspace.id === id),
    get archivedSessionIds() { return archived },
  }
  const disposers = []
  const base = {
    storageDomain,
    sessionController,
    attachments,
    fileUploads,
    ...(world.withSubagents ? { subagents } : {}),
    ...(world.withGoals ? { goals } : {}),
    sessionQuery,
    agents,
    workspaceRegistry,
    connection: { fetch: { register(route) { routes.set(route.path, route); return async () => routes.delete(route.path) } } },
    timer: {
      timeout(callback, delay) {
        timerSeq += 1
        const entry = { id: timerSeq, callback, delay, due: clock.now + delay, active: true }
        timers.push(entry)
        return () => { entry.active = false }
      },
    },
    logger: { warn() {} },
  }
  const ctx = {
    ...base,
    on(name, listener) {
      let group = listeners.get(name)
      if (group === undefined) { group = new Set(); listeners.set(name, group) }
      group.add(listener)
      return () => group.delete(listener)
    },
    effect(factory) {
      const disposer = factory()
      if (typeof disposer === 'function') disposers.push(disposer)
      return disposer
    },
    inject(names, callback) {
      const scope = Object.create(ctx)
      scope.inject = (innerNames, innerCallback) => {
        const inner = Object.create(scope)
        return innerCallback(inner)
      }
      return callback(scope)
    },
    get(name) { return ctx[name] },
  }

  async function advance(ms) {
    // Let microtasks queued by emits at the current instant run at that
    // instant before jumping the clock, as a real event loop would.
    await flush(24)
    const target = clock.now + ms
    for (;;) {
      const due = timers.filter(entry => entry.active && entry.due <= target).sort((a, b) => a.due - b.due || a.id - b.id)[0]
      if (due === undefined) break
      due.active = false
      clock.now = due.due
      try { due.callback() } catch { /* callbacks schedule work through promises */ }
      await flush(24)
    }
    clock.now = target
    await flush(24)
  }

  async function call(route, options = {}) {
    const url = 'http://127.0.0.1' + route.path + (options.query ?? '')
    const init = { method: route.methods[0] }
    if (options.raw !== undefined) { init.body = options.raw; init.headers = { 'content-type': 'application/octet-stream' } }
    else if (options.body !== undefined) { init.body = JSON.stringify(options.body); init.headers = { 'content-type': 'application/json' } }
    const response = await route.fetch(new Request(url, init))
    return await response.json()
  }

  function routeFor(pathWithQuery) {
    const at = pathWithQuery.indexOf('?')
    return { path: at === -1 ? pathWithQuery : pathWithQuery.slice(0, at), query: at === -1 ? '' : pathWithQuery.slice(at) }
  }
  async function get(path, query = '') {
    const route = routeFor(path)
    return await call(routes.get(route.path), { query: query || route.query })
  }
  async function post(path, body) {
    const route = routeFor(path)
    return await call(routes.get(route.path), { query: route.query, body })
  }

  async function dispose() {
    for (const disposer of disposers.splice(0).reverse()) {
      try { await disposer() } catch { /* cleanup best effort */ }
    }
  }

  return { world, ctx, routes, storageDomain, timers, call, get, post, advance, flush, dispose }
}

function createBody(overrides = {}) {
  return {
    id: randomUUID(),
    sourceSessionId: 'src-fix',
    targetWorkspaceId: 'ws-shop',
    text: 'Review the checkout changes in this workspace.',
    images: [],
    fileIds: [],
    timeZone: 'Asia/Hong_Kong',
    ...overrides,
  }
}

register(new URL('./support/stub-loader.mjs', import.meta.url).href)
const { apply } = await import('../index.js')

async function boot(options = {}) {
  Date.now = () => clock.now
  const worldOptions = typeof options === 'function' ? options(clock) : options
  const harness = createWorld(worldOptions)
  apply(harness.ctx)
  await harness.flush(20)
  return harness
}

async function storedRows(harness) {
  const domain = harness.storageDomain.opened.find(entry => entry.spec.name === 'dsh_scheduled_message_followups')
  assert.ok(domain !== undefined, 'follow-up domain opened')
  return [...domain.table('followups').entries()].map(([, record]) => record)
}

async function postResponse(harness, path, body) {
  const route = harness.routes.get(path)
  const response = await route.fetch(new Request('http://127.0.0.1' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
  return { status: response.status, body: await response.json() }
}

test('follow-up Host smoke: passive sources, quiet window, gates, delivery and recovery', async () => {
  try {
    clock.now = Date.parse('2026-12-22T12:00:00.000Z')

    // --- passive sources -------------------------------------------------
    {
      const h = await boot(({ now }) => {
        // no-op; sessions are added below
        return {}
      })
      h.world.addSession({ id: 'src-fix', title: 'Fix checkout tests', updatedAt: clock.now - 1000, live: true, blank: false, workspaceId: 'ws-shop' })
      h.world.addSession({ id: 'src-review', title: 'Review release notes', updatedAt: clock.now - 2000, live: false, blank: false, workspaceId: 'ws-shop' })
      h.world.addSession({ id: 'src-notes', title: 'Draft notes', updatedAt: clock.now - 3000, live: false, blank: false, workspaceId: 'ws-docs' })
      h.world.addSession({ id: 'src-empty-old', title: 'Unused blank', updatedAt: clock.now - 500, live: false, blank: true, workspaceId: 'ws-docs' })
      h.world.addSession({ id: 'src-sub', title: 'Hidden helper', updatedAt: clock.now - 10, live: false, blank: false, origin: 'subagent' })
      h.world.addSession({ id: 'src-side', title: 'Hidden side', updatedAt: clock.now - 10, live: false, blank: false, origin: 'side' })
      h.world.addSession({ id: 'src-rewind', title: 'Rewind replacement', updatedAt: clock.now - 10, live: false, blank: false, origin: 'rewind' })
      const archivedSession = h.world.addSession({ id: 'src-arch', title: 'Archived', updatedAt: clock.now - 10, live: false, blank: false })
      h.world.archived.push(archivedSession.id)
      const listed = await h.get(FOLLOWUPS.sources)
      assert.equal(listed.ok, true)
      const ids = listed.value.items.map(row => row.id)
      assert.ok(ids.includes('src-rewind'), 'rewind accepted')
      assert.ok(!ids.includes('src-sub') && !ids.includes('src-side') && !ids.includes('src-arch'), 'ineligible origins/archive excluded')
      assert.deepEqual(ids.slice(0, 5), ['src-rewind', 'src-empty-old', 'src-fix', 'src-review', 'src-notes'], 'newest first including blank rows, ungrouped sessions, and across workspaces')
      const row = listed.value.items.find(item => item.id === 'src-fix')
      assert.equal(row.title, 'Fix checkout tests')
      assert.equal(row.workspaceId, 'ws-shop')
      assert.equal(row.workspacePath, 'C:/work/shop')
      const exact = await h.get(FOLLOWUPS.sources, '?sessionId=src-empty-old')
      assert.equal(exact.ok, true)
      assert.equal(exact.value.selected.blank, true)
      assert.equal(exact.value.timing, 'empty')
      const archivedLookup = await h.get(FOLLOWUPS.sources, '?sessionId=' + archivedSession.id)
      assert.equal(archivedLookup.error.code, 'archived-session')
      const missingLookup = await h.get(FOLLOWUPS.sources, '?sessionId=does-not-exist')
      assert.equal(missingLookup.error.code, 'unknown-session')
      const subLookup = await h.get(FOLLOWUPS.sources, '?sessionId=src-sub')
      assert.equal(subLookup.error.code, 'unsupported-session')
      h.world.addCompleted('src-fix', 'Done and verified.')
      const timed = await h.get(FOLLOWUPS.sources, '?sessionId=src-fix')
      assert.equal(timed.value.timing, 'already-answered')
      // A list failure is not an empty list, and exact lookup remains useful.
      h.world.listError = new Error('list down')
      const failed = await h.get(FOLLOWUPS.sources)
      assert.equal(failed.ok, false)
      assert.equal(failed.error.code, 'sources-unavailable')
      h.world.listError = new Error('list down')
      const stillLookedUp = await h.get(FOLLOWUPS.sources, '?sessionId=src-fix')
      assert.equal(stillLookedUp.ok, true)
      assert.equal(stillLookedUp.value.selected.id, 'src-fix')
      assert.equal(h.world.creates.length, 0, 'source reads never create sessions')
      await h.dispose()
    }

    // --- create dedupe, attachment-only, no side effects yet -------------
    {
      clock.now = Date.parse('2026-12-22T12:00:00.000Z')
      const h = await boot()
      h.world.addCompleted('src-fix', 'Done and verified.')
      h.world.addSession({ id: 'src-review', title: 'Review', updatedAt: clock.now - 10, live: false, blank: false, workspaceId: 'ws-shop' })
      h.world.addSession({ id: 'src-sub', title: 'Hidden helper', updatedAt: clock.now - 10, live: false, blank: false, origin: 'subagent' })
      h.world.addSession({ id: 'src-side', title: 'Hidden side', updatedAt: clock.now - 10, live: false, blank: false, origin: 'side' })
      const invalid = await h.post(FOLLOWUPS.create, createBody({ id: 'not-a-uuid' }))
      assert.equal(invalid.error.code, 'invalid-id')
      const empty = await h.post(FOLLOWUPS.create, createBody({ text: '   ' }))
      assert.equal(empty.error.code, 'empty')
      const unknownWorkspace = await h.post(FOLLOWUPS.create, createBody({ targetWorkspaceId: 'nope' }))
      assert.equal(unknownWorkspace.error.code, 'unknown-workspace')
      const unknownSource = await h.post(FOLLOWUPS.create, createBody({ sourceSessionId: 'nope' }))
      assert.equal(unknownSource.error.code, 'unknown-session')
      const archivedSource = h.world.addSession({ id: 'src-arch', live: false, blank: false })
      h.world.archived.push(archivedSource.id)
      assert.equal((await h.post(FOLLOWUPS.create, createBody({ sourceSessionId: 'src-arch' }))).error.code, 'archived-session')
      assert.equal((await h.post(FOLLOWUPS.create, createBody({ sourceSessionId: 'src-sub' }))).error.code, 'unsupported-session')
      assert.equal(h.world.creates.length, 0)
      assert.equal(h.world.prompts.length, 0)
      // Attachment-only with the editor's session-independent staged upload.
      const upload = h.routes.get(PREFIX + '/upload')
      const uploadEnvelope = await h.call(upload, { query: '?name=notes.txt', raw: new TextEncoder().encode('hello') })
      assert.equal(uploadEnvelope.ok, true)
      const fileId = uploadEnvelope.value.fileId
      const bare = await h.post(FOLLOWUPS.create, createBody({ sourceSessionId: 'src-review', text: '   ', fileIds: [fileId] }))
      assert.equal(bare.ok, true, JSON.stringify(bare))
      assert.equal(bare.value.followup.fileCount, 1)
      assert.equal(bare.value.followup.text, '')
      // Replay is identical; conflicting reuse is refused before restaging.
      const replayBody = createBody({ sourceSessionId: 'src-review', text: '', fileIds: [fileId] })
      const first = h.post(FOLLOWUPS.create, replayBody)
      const second = h.post(FOLLOWUPS.create, replayBody)
      const [one, two] = await Promise.all([first, second])
      assert.equal(one.ok, true)
      assert.equal(two.ok, true)
      assert.equal(one.value.followup.id, replayBody.id)
      assert.equal(two.value.followup.id, replayBody.id)
      assert.equal((await h.post(FOLLOWUPS.create, replayBody)).value.followup.id, replayBody.id)
      const rowsForReplay = (await storedRows(h)).filter(row => row.id === replayBody.id)
      assert.equal(rowsForReplay.length, 1)
      assert.equal(rowsForReplay[0].files.length, 1)
      assert.equal('receiptId' in rowsForReplay[0].files[0], false, 'no upload receipt stored')
      const conflict = await h.post(FOLLOWUPS.create, { ...replayBody, text: 'different' })
      assert.equal(conflict.ok, false)
      assert.equal(conflict.error.code, 'conflict')
      const rowsAfterConflict = (await storedRows(h)).filter(row => row.id === replayBody.id)
      assert.equal(rowsAfterConflict[0].text, '', 'conflicting replay did not mutate the row')
      // Old request without opt-in still only clears messages.
      const clearOld = await h.post(PREFIX + '/clear-history?scope=all', {})
      assert.equal(clearOld.ok, true)
      assert.deepEqual(Object.keys(clearOld.value), ['removed'])
      await h.dispose()
    }

    // --- deterministic quiet window and active/parked gates ---------------
    {
      clock.now = Date.parse('2026-12-22T12:00:00.000Z')
      const h = await boot()
      h.world.addCompleted('src-fix', 'First answer is complete.')
      const created = await h.post(FOLLOWUPS.create, createBody())
      assert.equal(created.ok, true, JSON.stringify(created))
      assert.equal(created.value.followup.status, 'waiting')
      await h.flush(30)
      assert.equal(h.world.creates.length, 0, 'creation alone never opens a session')
      assert.equal(h.world.prompts.length, 0, 'creation alone never prompts')
      await h.advance(2999)
      assert.equal(h.world.creates.length, 0, 'not eligible before the full window')
      assert.equal(h.world.prompts.length, 0)
      await h.advance(1)
      assert.equal(h.world.creates.length, 1, 'exactly one create at the window boundary')
      assert.equal(h.world.prompts.length, 1, 'exactly one prompt')
      const stored = (await storedRows(h)).find(row => row.id === created.value.followup.id)
      assert.equal(stored.status, 'started')
      assert.ok(stored.newSessionId)
      assert.ok(stored.promptAcceptedAt)
      assert.equal(h.world.prompts[0].requestId, 'dsm-followup-' + stored.executionId)
      assert.equal(h.world.prompts[0].sessionId, stored.newSessionId)
      assert.equal(h.world.prompts[0].mode, 'queue')
      assert.equal(h.world.prompts[0].clientTimeZone, 'Asia/Hong_Kong')
      assert.equal(h.world.accepted.has(h.world.prompts[0].requestId), true)
      assert.equal(JSON.stringify(h.world.prompts[0]).includes('Fix the checkout'), false)
      const list = await h.get(FOLLOWUPS.list)
      assert.equal(list.value.pending, 0)
      assert.equal(list.value.items[0].status, 'started')
      assert.equal(list.value.items[0].waitingReason, undefined)
      // A second entry on the same completed source still waits its own window.
      const h2 = await boot()
      h2.world.addCompleted('src-fix', 'Done.')
      const entryA = await h2.post(FOLLOWUPS.create, createBody({ text: 'A' }))
      await h2.flush(20)
      await h2.advance(2000)
      const entryB = await h2.post(FOLLOWUPS.create, createBody({ text: 'B' }))
      assert.equal(entryB.ok, true)
      await h2.flush(20)
      assert.equal(h2.world.prompts.length, 0)
      await h2.advance(999)
      assert.equal(h2.world.prompts.length, 0, 'A not before its own window')
      await h2.advance(1)
      assert.equal(h2.world.prompts.length, 1, 'A is not delayed by adding B')
      assert.equal(h2.world.prompts[0].content[0].text, 'A')
      await h2.advance(1999)
      assert.equal(h2.world.prompts.length, 1, 'B does not inherit A quiet time')
      await h2.advance(1)
      assert.equal(h2.world.prompts.length, 2, 'B fires at its own deadline')
      assert.equal(h2.world.prompts[1].content[0].text, 'B')
      await h2.dispose()
      // Parked input, approval clearing, armed goal, and later successful reply.
      const h3 = await boot()
      h3.world.addCompleted('src-fix', 'Done.')
      const fix = h3.world.sessions.get('src-fix')
      fix.running = false
      fix.queue.push({ id: 'queued' })
      fix.nextTurn.push({ id: 'queued' })
      const parked = await h3.post(FOLLOWUPS.create, createBody())
      await h3.flush(20)
      await h3.advance(5000)
      assert.equal(h3.world.prompts.length, 0, 'parked inbox blocks even if idle')
      let listed = await h3.get(FOLLOWUPS.list)
      assert.equal(listed.value.items[0].waitingReason, 'waiting-queued')
      fix.queue.length = 0; fix.nextTurn.length = 0; fix.running = false
      h3.world.emitter('agent/status', { agent: h3.world.ctxAgents?.get?.('src-fix') ?? { id: 'src-fix' }, status: 'idle' })
      await h3.flush(30)
      await h3.advance(2999)
      assert.equal(h3.world.prompts.length, 0)
      await h3.advance(1)
      assert.equal(h3.world.prompts.length, 1, 'new signal restarts a full window and succeeds')
      await h3.dispose()
      const h4 = await boot()
      const waiting = h4.world.addCompleted('src-fix', 'Finished but approval is forwarded.')
      waiting.running = true
      waiting.pendingInput.push('approval')
      const create4 = await h4.post(FOLLOWUPS.create, createBody())
      await h4.flush(20)
      await h4.advance(1000)
      let rows = await h4.get(FOLLOWUPS.list)
      assert.equal(rows.value.items[0].waitingReason, 'needs-approval', 'input request is shown over generic activity')
      waiting.pendingInput.length = 0
      waiting.running = false
      // No event announces that the approval cleared. The 2 s per-root recheck
      // discovers it at t=2 s, then the entry needs its own full 3 s window.
      await h4.advance(1000 + 2999)
      assert.equal(h4.world.prompts.length, 0, 'full fresh window after the silent clearance')
      await h4.advance(1001)
      assert.equal(h4.world.prompts.length, 1, 'backoff recheck recovers without an event')
      await h4.dispose()
      const h5 = await boot()
      const goalSession = h5.world.addCompleted('src-fix', 'Round done.')
      h5.world.goals.set('src-fix', { phase: 'active', activation: 'armed' })
      await h5.post(FOLLOWUPS.create, createBody())
      await h5.flush(20)
      await h5.advance(10000)
      assert.equal(h5.world.prompts.length, 0, 'armed goal between rounds blocks')
      let rows5 = await h5.get(FOLLOWUPS.list)
      assert.equal(rows5.value.items[0].waitingReason, 'waiting-goal')
      h5.world.goals.set('src-fix', { phase: 'active', activation: 'disarmed' })
      h5.world.emitter('goal/activation-changed', { sessionId: 'src-fix' })
      await h5.flush(30)
      await h5.advance(3000)
      assert.equal(h5.world.prompts.length, 1, 'disarming lets the quiet window complete')
      await h5.dispose()
      const h6 = await boot()
      const failed = h6.world.addSession({ id: 'src-fix', title: 'Broken turn', live: true, blank: false, workspaceId: 'ws-shop' })
      h6.world.turnStart(failed, 1)
      h6.world.assistant(failed, 1, 'Partial')
      h6.world.turnEnd(failed, 1, 'error')
      await h6.post(FOLLOWUPS.create, createBody())
      await h6.flush(20)
      await h6.advance(4000)
      assert.equal(h6.world.prompts.length, 0, 'failed turn does not fire')
      let rows6 = await h6.get(FOLLOWUPS.list)
      assert.equal(rows6.value.items[0].waitingReason, 'stopped-without-answer')
      h6.world.turnStart(failed, 2)
      h6.world.assistant(failed, 2, 'Now successful.')
      h6.world.turnEnd(failed, 2, 'completed')
      await h6.flush(30)
      await h6.advance(3000)
      assert.equal(h6.world.prompts.length, 1, 'later successful reply qualifies')
      await h6.dispose()
    }

    // --- C1 classification rejects borrowed, interrupted and empty output --
    {
      clock.now = Date.parse('2026-12-22T12:00:00.000Z')
      const h = await boot()
      h.world.addSession({ id: 'src-fix', title: 'Forked', live: true, blank: false, workspaceId: 'ws-shop' })
      const fix = h.world.sessions.get('src-fix')
      // Inherited completed turn and inherited assistant text cannot count.
      fix.inheritedEventCount = 3
      fix.events = [
        { seq: 0, time: clock.now, type: 'turn/start', data: { turn: 1 } },
        { seq: 1, time: clock.now, type: 'assistant/message', data: { turn: 1, step: 0, message: { content: [{ type: 'text', text: 'Inherited' }] } } },
        { seq: 2, time: clock.now, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
        { seq: 3, time: clock.now, type: 'turn/start', data: { turn: 2 } },
        { seq: 4, time: clock.now, type: 'tool/call', data: { turn: 2, step: 0, name: 'x', arguments: '{}' } },
        { seq: 5, time: clock.now, type: 'assistant/message', data: { turn: 2, step: 0, message: { content: [{ type: 'reasoning', text: 'thinking only' }, { type: 'tool-call', id: 't', name: 'x', arguments: '{}' }] } } },
        { seq: 6, time: clock.now, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
      ]
      fix.revision = 2
      await h.post(FOLLOWUPS.create, createBody())
      await h.flush(20)
      await h.advance(10000)
      assert.equal(h.world.prompts.length, 0, 'inherited, reasoning-only and tool-only output never qualifies')
      // A replacement copy of an earlier assistant event is ignored; appended final text still counts.
      h.world.append(fix, 'turn/start', { turn: 3 })
      h.world.append(fix, 'assistant/message', { turn: 3, step: 0, message: { content: [{ type: 'text', text: 'Real final' }] } }, { seq: 8, surfaceOp: 'append' })
      // Insert an older replacement after it (still within the same turn) carrying duplicate-looking text.
      fix.events.push({ seq: 8, time: clock.now, type: 'assistant/message', data: { turn: 2, step: 1, message: { content: [{ type: 'text', text: 'replacement copy' }] } }, surfaceOp: { op: 'replace' } })
      // Keep sequence contiguous for the classifier by rebuilding indices.
      fix.events = fix.events.map((event, index) => ({ ...event, seq: index }))
      h.world.turnEnd(fix, 3, 'completed')
      // The replacement above belongs to turn 2, not the last turn; the last appended turn 3 message is valid.
      await h.flush(30)
      await h.advance(3000)
      assert.equal(h.world.prompts.length, 1, 'appended visible assistant text qualifies despite a replacement event')
      await h.dispose()
      const h2 = await boot()
      const bad = h2.world.addSession({ id: 'src-fix', title: 'Interrupted', live: true, blank: false, workspaceId: 'ws-shop' })
      h2.world.turnStart(bad, 1)
      h2.world.assistant(bad, 1, 'Partial prefix', { interrupted: true })
      h2.world.turnEnd(bad, 1, 'completed')
      await h2.post(FOLLOWUPS.create, createBody())
      await h2.flush(20)
      await h2.advance(10000)
      assert.equal(h2.world.prompts.length, 0, 'interrupted final assistant message never qualifies')
      h2.world.turnStart(bad, 2)
      h2.world.assistant(bad, 2, '   ')
      h2.world.turnEnd(bad, 2, 'completed')
      await h2.flush(20)
      await h2.advance(4000)
      assert.equal(h2.world.prompts.length, 0, 'whitespace-only final message never borrows an earlier step')
      h2.world.turnStart(bad, 3)
      h2.world.assistant(bad, 3, 'Real reply')
      await h2.flush(30)
      await h2.advance(2999)
      assert.equal(h2.world.prompts.length, 0, 'open turn does not qualify')
      h2.world.turnEnd(bad, 3, 'completed')
      await h2.flush(30)
      await h2.advance(3000)
      assert.equal(h2.world.prompts.length, 1, 'turn ending completed then qualifies')
      await h2.dispose()
    }

    // --- subagents: idle, running, parked, unreadable, long wait -----------
    {
      clock.now = Date.parse('2026-12-22T12:00:00.000Z')
      const h = await boot()
      h.world.addCompleted('src-fix', 'Done.')
      h.world.addSession({ id: 'child-idle', live: true, blank: false, origin: 'subagent', root: 'src-fix' })
      h.world.descendants.set('src-fix', [{ kind: 'child', id: 'child-idle', parentId: 'src-fix', depth: 1, mode: 'continuable', label: 'helper', activity: 'running', hasChildren: false }])
      await h.post(FOLLOWUPS.create, createBody())
      await h.flush(20)
      await h.advance(3000)
      assert.equal(h.world.prompts.length, 1, 'idle resident child with empty inbox passes')
      await h.dispose()

      const h2 = await boot()
      h2.world.addCompleted('src-fix', 'Done.')
      const child = h2.world.addSession({ id: 'child-work', live: true, blank: false, origin: 'subagent', root: 'src-fix', running: true })
      h2.world.descendants.set('src-fix', [{ kind: 'child', id: 'child-work', parentId: 'src-fix', depth: 1, mode: 'continuable', label: 'worker', activity: 'running', hasChildren: false }])
      await h2.post(FOLLOWUPS.create, createBody())
      await h2.flush(20)
      await h2.advance(5000)
      assert.equal(h2.world.prompts.length, 0, 'running child blocks')
      assert.equal((await h2.get(FOLLOWUPS.list)).value.items[0].waitingReason, 'waiting-subagents')
      child.running = false
      h2.world.emitter('agent/status', { agent: { id: 'child-work', status: 'idle' }, status: 'idle' })
      await h2.flush(30)
      await h2.advance(3000)
      assert.equal(h2.world.prompts.length, 1, 'child idle signal restarts window then passes')
      await h2.dispose()

      const h3 = await boot()
      h3.world.addCompleted('src-fix', 'Done.')
      h3.world.addSession({ id: 'child-parked', live: true, blank: false, origin: 'subagent', root: 'src-fix', nextTurn: [{ id: 'parked' }] })
      h3.world.descendants.set('src-fix', [{ kind: 'child', id: 'child-parked', parentId: 'src-fix', depth: 1, mode: 'continuable', label: 'parked', activity: 'running', hasChildren: false }])
      await h3.post(FOLLOWUPS.create, createBody())
      await h3.flush(20)
      await h3.advance(5000)
      assert.equal(h3.world.prompts.length, 0, 'parked child inbox blocks even when idle')
      assert.equal((await h3.get(FOLLOWUPS.list)).value.items[0].waitingReason, 'waiting-queued')
      await h3.dispose()

      const h4 = await boot()
      h4.world.addCompleted('src-fix', 'Done.')
      h4.world.addSession({ id: 'child-cold', live: false, blank: false, origin: 'subagent', root: 'src-fix', inboxProjection: { 'next-turn': [{ id: 'queued' }], 'next-step': [] } })
      h4.world.descendants.set('src-fix', [{ kind: 'child', id: 'child-cold', parentId: 'src-fix', depth: 1, mode: 'continuable', label: 'cold', activity: 'inactive', hasChildren: false }])
      await h4.post(FOLLOWUPS.create, createBody())
      await h4.flush(20)
      await h4.advance(5000)
      assert.equal(h4.world.prompts.length, 0, 'cold continuable durable queue blocks without resuming child')
      // Historical disposed one-shot child does not block.
      const h5 = await boot()
      h5.world.addCompleted('src-fix', 'Done.')
      h5.world.descendants.set('src-fix', [{ kind: 'child', id: 'old-one-shot', parentId: 'src-fix', depth: 1, mode: 'one-shot', label: 'finished', activity: 'inactive', hasChildren: false }])
      await h5.post(FOLLOWUPS.create, createBody())
      await h5.flush(20)
      await h5.advance(3000)
      assert.equal(h5.world.prompts.length, 1, 'historical one-shot catalog row is not work in progress')
      await h5.dispose()

      const h6 = await boot()
      h6.world.addCompleted('src-fix', 'Done.')
      h6.world.descendantsError = new Error('catalog unavailable')
      await h6.post(FOLLOWUPS.create, createBody())
      await h6.flush(20)
      assert.equal((await h6.get(FOLLOWUPS.list)).value.items[0].waitingReason, 'unverified')
      await h6.advance(4000)
      assert.equal(h6.world.prompts.length, 0, 'failing subagent service is unknown, not absent/quiet')
      await h6.advance(1000)
      assert.equal(h6.world.prompts.length, 1, 'a later successful catalog read can recover')
      await h6.dispose()

      // A long tree wait must not block Cancel or a timed message's timer.
      const h7 = await boot()
      h7.world.addCompleted('src-fix', 'Done.')
      let releaseTree
      h7.world.treeWait = () => new Promise(resolve => { releaseTree = resolve })
      await h7.post(FOLLOWUPS.create, createBody())
      await h7.flush(20)
      await h7.advance(3000)
      assert.equal(typeof releaseTree, 'function', 'tree wait was entered after cheap checks passed')
      assert.equal(h7.world.prompts.length, 0)
      const row = (await h7.get(FOLLOWUPS.list)).value.items[0]
      // Cancel and list stay responsive because the long wait is outside the write chain.
      const cancelPromise = h7.post(FOLLOWUPS.cancel, { id: row.id, updatedAt: row.updatedAt })
      const cancelled = await Promise.race([cancelPromise, new Promise(resolve => realSetImmediate(() => resolve('blocked')))])
      assert.notEqual(cancelled, 'blocked', 'Cancel did not wait on tree work')
      assert.equal(cancelled.ok, true)
      assert.equal(cancelled.value.followup.status, 'cancelled')
      releaseTree?.(true)
      await h7.flush(30)
      assert.equal(h7.world.prompts.length, 0, 'cancelled entry never claims')
      await h7.dispose()
    }

    // --- acceptance evidence, stale Cancel, FIFO, target identity ----------
    {
      clock.now = Date.parse('2026-12-22T12:00:00.000Z')
      const h = await boot()
      h.world.addCompleted('src-fix', 'Done.')
      h.world.createResult = () => 'actual-different-' + (h.world.creates.length - 1)
      const first = await h.post(FOLLOWUPS.create, createBody({ text: 'first' }))
      const second = await h.post(FOLLOWUPS.create, createBody({ text: 'second' }))
      await h.flush(20)
      await h.advance(3000)
      assert.equal(h.world.creates.length, 2, 'two distinct entries each create once')
      assert.equal(h.world.creates[0].sessionId.startsWith('session-'), true)
      assert.equal(h.world.prompts.length, 2)
      const rows = await storedRows(h)
      const firstRow = rows.find(r => r.id === first.value.followup.id)
      const secondRow = rows.find(r => r.id === second.value.followup.id)
      assert.equal(firstRow.newSessionId, 'actual-different-0', 'returned ID persisted even when different from proposal')
      assert.equal(secondRow.newSessionId, 'actual-different-1')
      assert.equal(h.world.prompts[0].sessionId, 'actual-different-0')
      assert.equal(h.world.prompts[0].content[0].text, 'first', 'FIFO creation order')
      assert.equal(h.world.prompts[1].content[0].text, 'second')
      assert.equal(h.world.accepted.size, 2, 'accepted requests counted separately from API calls')
      // Cancel after started is refused with the actual row.
      const stale = await h.post(FOLLOWUPS.cancel, { id: firstRow.id, updatedAt: first.value.followup.updatedAt })
      assert.equal(stale.ok, false)
      assert.equal(stale.error.code, 'conflict')
      assert.equal(stale.error.current.status, 'started')
      // Clear history: default old request doesn't touch follow-ups, opt-in does.
      const oldClear = await h.post(PREFIX + '/clear-history?scope=all', {})
      assert.equal(oldClear.value.followupsRemoved, undefined)
      assert.equal((await h.get(FOLLOWUPS.list)).value.items.length, 2)
      const cleared = await h.post(PREFIX + '/clear-history?scope=workspace&workspaceId=ws-shop&includeFollowups=true', {})
      assert.equal(cleared.ok, true)
      assert.equal(cleared.value.followupsRemoved, 2)
      const afterClear = await h.get(FOLLOWUPS.list)
      assert.equal(afterClear.value.items.length, 0)
      assert.equal(afterClear.value.clearable, 0)
      await h.dispose()

      const h2 = await boot()
      h2.world.addCompleted('src-fix', 'Done.')
      h2.world.addCompleted('src-review', 'Review source done.', { workspaceId: 'ws-docs' })
      // Scope by DESTINATION workspace, independent of the source workspace.
      await h2.post(FOLLOWUPS.create, createBody({ sourceSessionId: 'src-fix', targetWorkspaceId: 'ws-docs', text: 'Cross workspace' }))
      await h2.post(FOLLOWUPS.create, createBody({ sourceSessionId: 'src-review', targetWorkspaceId: 'ws-shop', text: 'Shop destination' }))
      await h2.flush(20)
      const shop = await h2.get(FOLLOWUPS.list, '?scope=workspace&workspaceId=ws-shop')
      const docs = await h2.get(FOLLOWUPS.list, '?scope=workspace&workspaceId=ws-docs')
      assert.deepEqual(shop.value.items.map(item => item.text), ['Shop destination'])
      assert.deepEqual(docs.value.items.map(item => item.text), ['Cross workspace'])
      assert.equal(shop.value.pending, 1)
      assert.equal(docs.value.pending, 1)
      await h2.advance(3000)
      assert.equal(h2.world.prompts.length, 2)
      await h2.dispose()

      // Evidence in the target's own log counts even if the response is lost.
      const h3 = await boot()
      h3.world.addCompleted('src-fix', 'Done.')
      h3.world.promptMode = 'evidence-then-throw'
      await h3.post(FOLLOWUPS.create, createBody())
      await h3.flush(20)
      await h3.advance(3000)
      let [row3] = await storedRows(h3)
      assert.equal(row3.status, 'started', 'rpcId insertion evidence beats a lost response')
      await h3.dispose()

      // Missing response and no evidence is failed, not started.
      const h4 = await boot()
      h4.world.addCompleted('src-fix', 'Done.')
      h4.world.promptMode = 'no-evidence'
      await h4.post(FOLLOWUPS.create, createBody())
      await h4.flush(20)
      await h4.advance(3000)
      let [row4] = await storedRows(h4)
      assert.equal(row4.status, 'failed')
      assert.equal(row4.failureCode, 'prompt-unconfirmed')
      assert.equal(row4.promptAcceptedAt, undefined)
      await h4.dispose()

      // A timeout without evidence fails with Review, never records success.
      const h5 = await boot()
      h5.world.addCompleted('src-fix', 'Done.')
      h5.world.promptMode = 'hang'
      await h5.post(FOLLOWUPS.create, createBody())
      await h5.flush(20)
      await h5.advance(3000)
      let [row5] = await storedRows(h5)
      assert.equal(row5.status, 'firing')
      await h5.advance(120000)
      ;[row5] = await storedRows(h5)
      assert.equal(row5.status, 'failed')
      assert.equal(row5.failureCode, 'prompt-unconfirmed')
      assert.equal(row5.promptAcceptedAt, undefined)
      const listed5 = await h5.get(FOLLOWUPS.list)
      assert.equal(listed5.value.items[0].recoveryAction, 'review')
      // Review action is not blindly resent by Retry.
      const retry5 = await h5.post(FOLLOWUPS.retry, { id: row5.id, updatedAt: row5.updatedAt })
      assert.equal(retry5.ok, false)
      assert.equal(retry5.error.code, 'review-required')
      assert.equal(h5.world.prompts.length, 1)
      await h5.dispose()

      // Definite pre-admission rejection is a recoverable Retry with same identities.
      const h6 = await boot()
      h6.world.addCompleted('src-fix', 'Done.')
      const created6 = await h6.post(FOLLOWUPS.create, createBody({ text: 'Retry once' }))
      // First no-evidence sets failed review; instead use a definite throw before response.
      h6.world.promptMode = 'throw-before'
      await h6.flush(20)
      await h6.advance(3000)
      let [row6] = await storedRows(h6)
      assert.equal(row6.status, 'failed')
      assert.equal(row6.failureCode, 'prompt-rejected')
      assert.equal((await h6.get(FOLLOWUPS.list)).value.items[0].recoveryAction, 'retry')
      const execId = row6.executionId
      const proposedId = row6.proposedSessionId
      h6.world.promptMode = 'accept'
      const retried = await h6.post(FOLLOWUPS.retry, { id: row6.id, updatedAt: row6.updatedAt })
      assert.equal(retried.ok, true, JSON.stringify(retried))
      await h6.flush(30)
      ;[row6] = await storedRows(h6)
      assert.equal(row6.status, 'started')
      assert.equal(row6.executionId, execId)
      assert.equal(row6.proposedSessionId, proposedId)
      assert.equal(h6.world.creates.length, 1, 'retry did not create another session')
      assert.equal(h6.world.prompts[1].requestId, h6.world.prompts[0].requestId, 'same idempotent request id')
      await h6.dispose()
    }

    // --- crash-style reload recovery using the same stub backing -----------
    {
      clock.now = Date.parse('2026-12-22T12:00:00.000Z')
      const h = await boot()
      const src = h.world.addCompleted('src-fix', 'Done.')
      const created = await h.post(FOLLOWUPS.create, createBody({ text: 'Recover me' }))
      const id = created.value.followup.id
      await h.flush(20)
      await h.advance(3000)
      let stored = (await storedRows(h)).find(row => row.id === id)
      assert.equal(stored.status, 'started')
      h.world.prompts.length = 0
      // Put the same durable row back into firing, simulating a crash after
      // the prompt was accepted but before the started write.
      const domain = h.storageDomain.opened.find(entry => entry.spec.name === 'dsh_scheduled_message_followups')
      const followupTable = domain.table('followups')
      followupTable.putRaw(id, { ...stored, status: 'firing', claimedAt: stored.claimedAt ?? new Date(clock.now).toISOString(), promptAcceptedAt: undefined })
      // Inject a fresh context that reopens the same backing; preserve the
      // target's own durable rpcId evidence from the earlier accepted prompt.
      await h.dispose()
      const reopened = createWorld()
      reopened.world.sessions.clear()
      for (const [sid, session] of h.world.sessions) reopened.world.sessions.set(sid, session)
      reopened.world.workspaces.forEach((ws, index) => { ws.sessionIds = [...h.world.workspaces[index].sessionIds] })
      // Share the same stub by swapping its open handle is not needed: copy
      // backing records into the fresh stub's tables via putRaw.
      const newDomain = await reopened.storageDomain.open(domain.spec)
      newDomain.table('followups').putRaw(id, followupTable.raw(id))
      const newMessages = await reopened.storageDomain.open(h.storageDomain.opened.find(entry => entry.spec.name === 'dsh_scheduled_message').spec)
      for (const [key, value] of h.storageDomain.opened.find(entry => entry.spec.name === 'dsh_scheduled_message').table('messages').entries()) {
        await newMessages.table('messages').put(key, value)
      }
      reopened.world.listCalls = 0
      apply(reopened.ctx)
      await reopened.flush(40)
      await reopened.advance(0)
      const recovered = (await storedRows(reopened)).find(row => row.id === id)
      assert.equal(recovered.status, 'started', 'reopen finds earlier rpcId acceptance and marks started')
      assert.equal(reopened.world.prompts.length, 0, 'recovery does not prompt again after acceptance evidence')
      await reopened.dispose()
    }

    // --- recovery matrix: proposed identity, review, archives, pre-claim retry
    {
      // A parent-only profile without subagents/goals still follows the parent.
      const hParentOnly = await boot({ withSubagents: false, withGoals: false })
      hParentOnly.world.addCompleted('src-fix', 'Parent is done.')
      const parentOnly = await hParentOnly.post(FOLLOWUPS.create, createBody({ text: 'Parent only' }))
      assert.equal(parentOnly.ok, true, JSON.stringify(parentOnly))
      await hParentOnly.flush(20)
      await hParentOnly.advance(3000)
      assert.equal(hParentOnly.world.prompts.length, 1, 'no subagent service means parent-only checks, not unverified')
      await hParentOnly.dispose()

      // Missing required passive services disables only follow-ups; timed schedules still register.
      const hUnavailable = await boot({ withSubagents: false, withGoals: false })
      hUnavailable.ctx.sessionQuery = undefined
      await hUnavailable.dispose()
      apply(hUnavailable.ctx)
      await hUnavailable.flush(20)
      const unavailable = await hUnavailable.post(FOLLOWUPS.create, createBody())
      assert.equal(unavailable.ok, false)
      assert.equal(unavailable.error.code, 'followups-unavailable')
      assert.equal(hUnavailable.routes.has(PREFIX + '/create'), true, 'timed-message routes remain registered')
      await hUnavailable.dispose()

      clock.now = Date.parse('2026-12-22T12:00:00.000000Z'.slice(0, 23) + 'Z')
      // A firing row with no stored actual id: absent proposal is created with
      // the same immutable proposal, persisted, and prompted once.
      const hAbsent = await boot()
      hAbsent.world.addCompleted('src-fix', 'Done.')
      const madeAbsent = await hAbsent.post(FOLLOWUPS.create, createBody({ text: 'Absent target recovery' }))
      const idAbsent = madeAbsent.value.followup.id
      let recordAbsent = (await storedRows(hAbsent)).find(row => row.id === idAbsent)
      const rawTableAbsent = hAbsent.storageDomain.opened.find(entry => entry.spec.name === 'dsh_scheduled_message_followups').table('followups')
      rawTableAbsent.putRaw(idAbsent, { ...recordAbsent, status: 'firing', claimedAt: new Date(clock.now).toISOString(), attempts: 1 })
      await hAbsent.dispose()
      apply(hAbsent.ctx)
      await hAbsent.flush(40)
      await hAbsent.advance(0)
      recordAbsent = (await storedRows(hAbsent)).find(row => row.id === idAbsent)
      assert.equal(recordAbsent.status, 'started', 'firing without actual id recovers to started')
      assert.equal(hAbsent.world.creates.length, 1)
      assert.equal(hAbsent.world.creates[0].sessionId, recordAbsent.proposedSessionId)
      assert.equal(hAbsent.world.prompts.length, 1)
      assert.equal(hAbsent.world.prompts[0].sessionId, recordAbsent.proposedSessionId)
      await hAbsent.dispose()

      // Existing verified reusable blank in the target workspace is adopted,
      // not created a second time.
      const hBlank = await boot()
      hBlank.world.addCompleted('src-fix', 'Done.')
      const madeBlank = await hBlank.post(FOLLOWUPS.create, createBody({ text: 'Blank target recovery' }))
      const idBlank = madeBlank.value.followup.id
      let recordBlank = (await storedRows(hBlank)).find(row => row.id === idBlank)
      hBlank.world.addSession({ id: recordBlank.proposedSessionId, live: true, blank: true, workspaceId: 'ws-shop' })
      hBlank.storageDomain.opened.find(entry => entry.spec.name === 'dsh_scheduled_message_followups').table('followups').putRaw(idBlank, { ...recordBlank, status: 'firing', claimedAt: new Date(clock.now).toISOString(), attempts: 1 })
      await hBlank.dispose()
      apply(hBlank.ctx)
      await hBlank.flush(40)
      await hBlank.advance(0)
      recordBlank = (await storedRows(hBlank)).find(row => row.id === idBlank)
      assert.equal(recordBlank.status, 'started')
      assert.equal(recordBlank.newSessionId, recordBlank.proposedSessionId)
      assert.equal(hBlank.world.creates.length, 0, 'verified reusable blank is not created again')
      assert.equal(hBlank.world.prompts.length, 1)
      await hBlank.dispose()

      // An occupied non-blank proposal is ownership-ambiguous: Review, never prompt.
      const hOccupied = await boot()
      hOccupied.world.addCompleted('src-fix', 'Done.')
      const madeOccupied = await hOccupied.post(FOLLOWUPS.create, createBody({ text: 'Occupied proposal' }))
      const idOccupied = madeOccupied.value.followup.id
      let recordOccupied = (await storedRows(hOccupied)).find(row => row.id === idOccupied)
      hOccupied.world.addSession({ id: recordOccupied.proposedSessionId, live: true, blank: false, workspaceId: 'ws-shop', title: 'Not ours' })
      hOccupied.storageDomain.opened.find(entry => entry.spec.name === 'dsh_scheduled_message_followups').table('followups').putRaw(idOccupied, { ...recordOccupied, status: 'firing', claimedAt: new Date(clock.now).toISOString(), attempts: 1 })
      await hOccupied.dispose()
      apply(hOccupied.ctx)
      await hOccupied.flush(40)
      await hOccupied.advance(0)
      recordOccupied = (await storedRows(hOccupied)).find(row => row.id === idOccupied)
      assert.equal(recordOccupied.status, 'failed')
      assert.equal(recordOccupied.failureCode, 'ownership-ambiguous')
      assert.equal(recordOccupied.promptAcceptedAt, undefined)
      assert.equal(hOccupied.world.creates.length, 0, 'unexpected occupant is never replaced')
      assert.equal(hOccupied.world.prompts.length, 0, 'unexpected occupant is never prompted')
      const occupiedRow = (await hOccupied.get(FOLLOWUPS.list)).value.items[0]
      assert.equal(occupiedRow.recoveryAction, 'review')
      const reviewRetry = await hOccupied.post(FOLLOWUPS.retry, { id: occupiedRow.id, updatedAt: occupiedRow.updatedAt })
      assert.equal(reviewRetry.error.code, 'review-required')
      assert.equal(hOccupied.world.prompts.length, 0)
      const dismissed = await hOccupied.post(FOLLOWUPS.dismiss, { id: occupiedRow.id, updatedAt: occupiedRow.updatedAt })
      assert.equal(dismissed.ok, true)
      assert.equal((await hOccupied.get(FOLLOWUPS.list)).value.items.length, 0)
      assert.equal((await storedRows(hOccupied)).length, 0, 'dismiss removes only the failed row')
      await hOccupied.dispose()

      // Real target archived after the actual id was stored: Review, no prompt.
      const hArchived = await boot()
      hArchived.world.addCompleted('src-fix', 'Done.')
      const madeArchived = await hArchived.post(FOLLOWUPS.create, createBody({ text: 'Archive target' }))
      const idArchived = madeArchived.value.followup.id
      await hArchived.flush(20)
      await hArchived.advance(3000)
      let recordArchived = (await storedRows(hArchived)).find(row => row.id === idArchived)
      assert.equal(recordArchived.status, 'started')
      hArchived.world.prompts.length = 0
      hArchived.world.archived.push(recordArchived.newSessionId)
      // Simulate the prompt still being pending across restart, with no accepted evidence.
      const acceptedTarget = hArchived.world.sessions.get(recordArchived.newSessionId)
      acceptedTarget.events.length = 0
      hArchived.storageDomain.opened.find(entry => entry.spec.name === 'dsh_scheduled_message_followups').table('followups').putRaw(idArchived, { ...recordArchived, status: 'firing', claimedAt: recordArchived.claimedAt, promptAcceptedAt: undefined })
      await hArchived.dispose()
      apply(hArchived.ctx)
      await hArchived.flush(40)
      await hArchived.advance(0)
      recordArchived = (await storedRows(hArchived)).find(row => row.id === idArchived)
      assert.equal(recordArchived.status, 'failed')
      assert.equal(recordArchived.failureCode, 'destination-archived')
      assert.equal(hArchived.world.prompts.length, 0, 'archived destination is not prompted')
      await hArchived.dispose()

      // Pre-claim source archive fails without creating a session. After the
      // source becomes valid again, Retry returns to waiting and rechecks all gates.
      const hSource = await boot()
      hSource.world.addCompleted('src-fix', 'Done.')
      const madeSource = await hSource.post(FOLLOWUPS.create, createBody({ text: 'Source can return' }))
      const idSource = madeSource.value.followup.id
      await hSource.flush(20)
      hSource.world.archived.push('src-fix')
      hSource.world.emitter('workspace/session-archived', { sessionId: 'src-fix' })
      await hSource.flush(30)
      let recordSource = (await storedRows(hSource)).find(row => row.id === idSource)
      assert.equal(recordSource.status, 'failed')
      assert.equal(recordSource.failureCode, 'source-archived')
      assert.equal(recordSource.claimedAt, undefined)
      assert.equal(recordSource.attempts, 0)
      assert.equal(hSource.world.creates.length, 0, 'archived source fails before claim')
      let rowSource = (await hSource.get(FOLLOWUPS.list)).value.items[0]
      assert.equal(rowSource.recoveryAction, 'retry')
      hSource.world.archived.length = 0
      const retrySource = await hSource.post(FOLLOWUPS.retry, { id: rowSource.id, updatedAt: rowSource.updatedAt })
      assert.equal(retrySource.ok, true)
      assert.equal(retrySource.value.followup.status, 'waiting')
      await hSource.flush(30)
      await hSource.advance(2999)
      assert.equal(hSource.world.prompts.length, 0, 'pre-claim Retry does not bypass the quiet window')
      await hSource.advance(1)
      assert.equal(hSource.world.prompts.length, 1, 'revalidated source delivers after full window')
      recordSource = (await storedRows(hSource)).find(row => row.id === idSource)
      assert.equal(recordSource.attempts, 1)
      assert.equal(hSource.world.creates.length, 1)
      await hSource.dispose()

      // Staged upload IDs expire; queueing does not silently drop the file.
      const hFile = await boot()
      hFile.world.addCompleted('src-fix', 'Done.')
      const env = await hFile.call(hFile.routes.get(PREFIX + '/upload'), { query: '?name=old.txt', raw: new TextEncoder().encode('old') })
      await hFile.advance(24 * 60 * 60 * 1000 + 1)
      const expired = await hFile.post(FOLLOWUPS.create, createBody({ text: '', fileIds: [env.value.fileId] }))
      assert.equal(expired.ok, false)
      assert.equal(expired.error.code, 'unknown-file')
      await hFile.dispose()
    }
  } finally {
    Date.now = realNow
  }
})

test('waiting follow-up edit updates in place and delivery uses the edited text, destination and attachments', async () => {
  try {
    clock.now = Date.parse('2026-12-22T12:00:00.000Z')
    const h = await boot()
    try {
      h.world.addCompleted('src-fix', 'Done and verified.')
      const upload = async (name, text) => {
        const envelope = await h.call(h.routes.get(PREFIX + '/upload'), {
          query: '?name=' + encodeURIComponent(name),
          raw: new TextEncoder().encode(text),
        })
        assert.equal(envelope.ok, true)
        return envelope.value.fileId
      }
      const oldFileA = await upload('old-a.txt', 'old-a-bytes')
      const oldFileB = await upload('old-b.txt', 'old-b-bytes')
      const createPayload = createBody({
        text: 'Original wording.',
        images: [{ mediaType: 'image/png', data: Buffer.from('old-image-bytes').toString('base64'), name: 'old.png' }],
        fileIds: [oldFileA, oldFileB],
      })
      const created = await h.post(FOLLOWUPS.create, createPayload)
      assert.equal(created.ok, true, JSON.stringify(created))
      const initialRow = created.value.followup
      const id = initialRow.id
      const initialRecord = (await storedRows(h)).find(row => row.id === id)
      assert.equal(initialRecord.images.length, 1)
      assert.equal(initialRecord.files.length, 2)
      assert.equal(h.world.creates.length, 0, 'create alone does not start a session')

      await h.advance(1000)
      const newFileId = await upload('new.txt', 'new-file-bytes')
      const newImageData = Buffer.from('new-image-bytes').toString('base64')
      const edited = await h.post(FOLLOWUPS.update, {
        id,
        updatedAt: initialRow.updatedAt,
        text: '  Edited wording.  ',
        targetWorkspaceId: 'ws-docs',
        addImages: [{ mediaType: 'image/png', data: newImageData, name: 'new.png' }],
        addFileIds: [newFileId, oldFileB],
        removeAttachmentIds: [initialRecord.images[0].attachmentId, oldFileA],
      })
      assert.equal(edited.ok, true, JSON.stringify(edited))
      const row = edited.value.followup
      assert.equal(row.id, id)
      assert.equal(row.status, 'waiting')
      assert.equal(row.text, 'Edited wording.')
      assert.equal(row.targetWorkspaceId, 'ws-docs')
      assert.equal(row.sourceSessionId, 'src-fix')
      assert.equal(row.attempts, 0)
      assert.ok(Date.parse(row.updatedAt) > Date.parse(initialRow.updatedAt), 'edit advances updatedAt')
      assert.equal(row.images.length, 1)
      assert.equal(row.images[0].name, 'new.png')
      assert.notEqual(row.images[0].attachmentId, initialRecord.images[0].attachmentId)
      assert.deepEqual(row.files.map(file => file.attachmentId), [oldFileB, row.files[1].attachmentId])
      assert.equal(row.files[0].name, 'old-b.txt')
      assert.equal(row.files[0].bytes, initialRecord.files[1].bytes)
      assert.equal(row.files[1].name, 'new.txt')

      const stored = (await storedRows(h)).find(record => record.id === id)
      assert.equal(stored.text, 'Edited wording.')
      assert.equal(stored.targetWorkspaceId, 'ws-docs')
      assert.equal(stored.updatedAt, row.updatedAt)
      for (const key of [
        'id', 'submissionDigest', 'executionId', 'proposedSessionId', 'sourceSessionId',
        'timeZone', 'status', 'createdAt', 'attempts',
      ]) {
        assert.equal(stored[key], initialRecord[key], key + ' stayed unchanged')
      }
      assert.equal(stored.images.length, 1)
      assert.equal(stored.files.length, 2)
      assert.equal(stored.files.filter(file => file.attachmentId === oldFileB).length, 1,
        'adding an id already on the record reuses it instead of duplicating the ref')
      assert.equal(h.world.imageBytes.has(initialRecord.images[0].attachmentId), true,
        'removing a ref does not delete stored image bytes')
      assert.equal(h.world.fileBytes.has(oldFileA), true, 'removing a ref does not delete stored file bytes')
      assert.equal(h.world.creates.length, 0, 'editing never creates or starts a session')
      assert.equal(h.world.prompts.length, 0)

      const replay = await h.post(FOLLOWUPS.create, createPayload)
      assert.equal(replay.ok, true, JSON.stringify(replay))
      assert.equal(replay.value.replayed, true)
      assert.equal(replay.value.followup.id, id, 'original create replay returns the same record')
      assert.equal(replay.value.followup.text, 'Edited wording.', 'replay returns the current edited record')
      assert.equal(replay.value.followup.targetWorkspaceId, 'ws-docs')
      assert.equal(replay.value.followup.updatedAt, row.updatedAt)

      // The edit did not re-arm the quiet timer: the original deadline still holds.
      await h.advance(1999)
      assert.equal(h.world.creates.length, 0, 'no early delivery before the original deadline')
      await h.advance(1)
      assert.equal(h.world.creates.length, 1, 'exactly one new session is created at the original deadline')
      assert.equal(h.world.prompts.length, 1)
      assert.equal(h.world.prompts[0].content[0].text, 'Edited wording.')
      const imageParts = h.world.prompts[0].content.filter(part => part.type === 'image')
      assert.equal(imageParts.length, 1, 'only the added image is delivered; the removed image is gone')
      assert.equal(imageParts[0].data, newImageData)
      assert.equal(imageParts[0].name, 'new.png')
      const fileParts = h.world.prompts[0].content.filter(part => part.type === 'file')
      assert.equal(fileParts.length, 2, 'the reused file and the newly staged file are delivered')
      const deliveredNames = fileParts.map(part => h.world.stagedUploads.get(part.receiptId)?.attachment?.name)
      assert.deepEqual(deliveredNames, ['old-b.txt', 'new.txt'])
      assert.equal(h.world.creates[0].workspaceId, 'ws-docs', 'delivery uses the edited destination workspace')
      const delivered = (await storedRows(h)).find(record => record.id === id)
      assert.equal(delivered.status, 'started')
      assert.equal(delivered.executionId, initialRecord.executionId)
      assert.equal(delivered.attempts, 1)
    } finally {
      await h.dispose()
    }
  } finally {
    Date.now = realNow
  }
})

test('follow-up edit validates the merged record, refuses stale or non-waiting rows, and leaves them untouched', async () => {
  try {
    clock.now = Date.parse('2026-12-22T12:00:00.000Z')
    const h = await boot()
    try {
      h.world.addCompleted('src-fix', 'Done and verified.')
      const created = await h.post(FOLLOWUPS.create, createBody({ text: 'Original wording.' }))
      assert.equal(created.ok, true)
      const row = created.value.followup
      const id = row.id
      const before = (await storedRows(h)).find(record => record.id === id)

      const invalidCases = [
        [{ id, updatedAt: row.updatedAt, extra: 'nope', text: 'x' }, 'invalid-request'],
        [{ id, updatedAt: row.updatedAt, text: 42 }, 'invalid-text'],
        [{ id, updatedAt: row.updatedAt, text: 'a'.repeat(200_001) }, 'text-too-long'],
        [{ id, updatedAt: row.updatedAt, addImages: [{ mediaType: 'image/png', data: '' }] }, 'invalid-images'],
        [{ id, updatedAt: row.updatedAt, addFileIds: 'not-an-array' }, 'invalid-files'],
        [{ id, updatedAt: row.updatedAt, removeAttachmentIds: [42] }, 'invalid-attachment-ids'],
        [{ id, updatedAt: row.updatedAt, targetWorkspaceId: 'ws-missing' }, 'unknown-workspace'],
        [{ id, updatedAt: row.updatedAt, text: '   ' }, 'empty'],
        [{ id, updatedAt: row.updatedAt, addFileIds: ['stage-missing'] }, 'unknown-file'],
        [{ id, updatedAt: row.updatedAt }, 'nothing-to-update'],
      ]
      for (const [body, code] of invalidCases) {
        const response = await h.post(FOLLOWUPS.update, body)
        assert.equal(response.ok, false, code)
        assert.equal(response.error.code, code, JSON.stringify(body))
      }
      let unchanged = (await storedRows(h)).find(record => record.id === id)
      assert.deepEqual(unchanged, before, 'rejected edits did not mutate the stored record')

      const first = await h.post(FOLLOWUPS.update, { id, updatedAt: row.updatedAt, text: 'First edit.' })
      assert.equal(first.ok, true)
      const edited = first.value.followup
      const staleResponse = await postResponse(h, FOLLOWUPS.update, {
        id, updatedAt: row.updatedAt, text: 'Stale overwrite.',
      })
      assert.equal(staleResponse.status, 409)
      assert.equal(staleResponse.body.ok, false)
      assert.equal(staleResponse.body.error.code, 'conflict')
      assert.equal(staleResponse.body.error.current.text, 'First edit.')
      assert.equal(staleResponse.body.error.current.updatedAt, edited.updatedAt)
      unchanged = (await storedRows(h)).find(record => record.id === id)
      assert.equal(unchanged.text, 'First edit.')
      assert.equal(unchanged.updatedAt, edited.updatedAt)

      const cancelled = await h.post(FOLLOWUPS.cancel, { id, updatedAt: edited.updatedAt })
      assert.equal(cancelled.ok, true)
      assert.equal(cancelled.value.followup.status, 'cancelled')
      const nonWaiting = await postResponse(h, FOLLOWUPS.update, {
        id, updatedAt: cancelled.value.followup.updatedAt, text: 'Too late.',
      })
      assert.equal(nonWaiting.status, 409)
      assert.equal(nonWaiting.body.error.code, 'not-waiting')
      assert.equal(nonWaiting.body.error.current.status, 'cancelled')
      assert.equal(nonWaiting.body.error.current.text, 'First edit.')
      unchanged = (await storedRows(h)).find(record => record.id === id)
      assert.equal(unchanged.status, 'cancelled')
      assert.equal(unchanged.text, 'First edit.')

      const missing = await postResponse(h, FOLLOWUPS.update, {
        id: randomUUID(), updatedAt: row.updatedAt, text: 'No record.',
      })
      assert.equal(missing.status, 404)
      assert.equal(missing.body.error.code, 'not-found')
      assert.equal(h.world.creates.length, 0)
      assert.equal(h.world.prompts.length, 0)
    } finally {
      await h.dispose()
    }
  } finally {
    Date.now = realNow
  }
})

test('follow-up edit and claim races: an edit before claim is delivered, and a winning claim refuses edits', async () => {
  try {
    clock.now = Date.parse('2026-12-22T12:00:00.000Z')
    {
      const h = await boot()
      try {
        h.world.addCompleted('src-fix', 'Done and verified.')
        const created = await h.post(FOLLOWUPS.create, createBody({ text: 'Before edit.' }))
        const row = created.value.followup
        await h.advance(2999)
        assert.equal(h.world.creates.length, 0)

        const entered = deferred()
        const release = deferred()
        h.world.saveImagesHook = async () => {
          entered.resolve()
          await release.promise
        }
        const newImageData = Buffer.from('race-image').toString('base64')
        const editPromise = h.post(FOLLOWUPS.update, {
          id: row.id,
          updatedAt: row.updatedAt,
          text: 'Edited just before claim.',
          addImages: [{ mediaType: 'image/png', data: newImageData, name: 'race.png' }],
        })
        await entered.promise
        // The edit now holds the write chain while saving its image. Let the
        // quiet timer fire so the claim queues behind the edit.
        await h.advance(1)
        release.resolve()
        const edited = await editPromise
        assert.equal(edited.ok, true, JSON.stringify(edited))
        h.world.saveImagesHook = undefined
        await h.flush(80)
        await h.advance(0)
        assert.equal(h.world.creates.length, 1, 'the queued claim sees the edited record and wins once')
        assert.equal(h.world.prompts.length, 1)
        assert.equal(h.world.prompts[0].content[0].text, 'Edited just before claim.')
        assert.equal(h.world.prompts[0].content.find(part => part.type === 'image')?.data, newImageData)
        const stored = (await storedRows(h)).find(record => record.id === row.id)
        assert.equal(stored.status, 'started')
        assert.equal(stored.text, 'Edited just before claim.')
        assert.equal(stored.attempts, 1)
      } finally {
        await h.dispose()
      }
    }
    {
      clock.now = Date.parse('2026-12-22T12:00:00.000Z')
      const h = await boot()
      try {
        h.world.addCompleted('src-fix', 'Done and verified.')
        const created = await h.post(FOLLOWUPS.create, createBody({ text: 'Claimed first.' }))
        const row = created.value.followup
        await h.advance(3000)
        assert.equal(h.world.creates.length, 1)
        assert.equal(h.world.prompts.length, 1)
        const afterClaim = (await storedRows(h)).find(record => record.id === row.id)
        assert.equal(afterClaim.status, 'started')
        const refused = await postResponse(h, FOLLOWUPS.update, {
          id: row.id,
          updatedAt: afterClaim.updatedAt,
          text: 'Must not overwrite.',
          targetWorkspaceId: 'ws-docs',
        })
        assert.equal(refused.status, 409)
        assert.equal(refused.body.error.code, 'not-waiting')
        assert.equal(refused.body.error.current.status, 'started')
        assert.equal(refused.body.error.current.text, 'Claimed first.')
        const stored = (await storedRows(h)).find(record => record.id === row.id)
        assert.equal(stored.text, 'Claimed first.')
        assert.equal(stored.targetWorkspaceId, 'ws-shop')
        assert.equal(stored.status, 'started')
        assert.equal(h.world.prompts[0].content[0].text, 'Claimed first.')
        assert.equal(h.world.creates.length, 1)
        assert.equal(h.world.prompts.length, 1)
      } finally {
        await h.dispose()
      }
    }
  } finally {
    Date.now = realNow
  }
})

test('a claim conflict caused by a concurrent edit marks the root dirty and retries with the new version', async () => {
  try {
    clock.now = Date.parse('2026-12-22T12:00:00.000Z')
    const h = await boot()
    try {
      h.world.addCompleted('src-fix', 'Done and verified.')
      const created = await h.post(FOLLOWUPS.create, createBody({ text: 'Before the external edit.' }))
      const row = created.value.followup
      let injected = false
      h.world.beforeUpdate = async ({ specName, key, map }) => {
        if (injected || specName !== 'dsh_scheduled_message_followups' || key !== row.id) return
        const raw = map.get(key)
        if (raw?.status !== 'waiting') return
        injected = true
        map.set(key, {
          ...raw,
          text: 'External edit during claim.',
          updatedAt: new Date(Date.parse(raw.updatedAt) + 1000).toISOString(),
        })
      }
      await h.advance(3000)
      assert.equal(injected, true, 'the claim hit a changed version')
      assert.equal(h.world.creates.length, 0, 'the conflicting claim did not create a session')
      assert.equal(h.world.prompts.length, 0)
      const waiting = (await storedRows(h)).find(record => record.id === row.id)
      assert.equal(waiting.status, 'waiting')
      assert.equal(waiting.text, 'External edit during claim.')

      h.world.beforeUpdate = undefined
      await h.advance(3000)
      assert.equal(h.world.creates.length, 1, 'the root was rechecked and claimed the new version')
      assert.equal(h.world.prompts.length, 1)
      assert.equal(h.world.prompts[0].content[0].text, 'External edit during claim.')
    } finally {
      await h.dispose()
    }
  } finally {
    Date.now = realNow
  }
})

test('follow-up thumbnail serves only images attached to that follow-up with private caching', async () => {
  try {
    clock.now = Date.parse('2026-12-22T12:00:00.000Z')
    const h = await boot()
    try {
      h.world.addCompleted('src-fix', 'Done.')
      const data = Buffer.from('old-image-bytes').toString('base64')
      const created = await h.post(FOLLOWUPS.create, createBody({ images: [{ mediaType: 'image/png', data }] }))
      assert.equal(created.ok, true)
      const row = created.value.followup
      const imageId = row.images[0].attachmentId
      const route = h.routes.get(FOLLOWUPS.thumb)
      const getThumb = query => route.fetch(new Request('http://127.0.0.1' + FOLLOWUPS.thumb + query))

      const ok = await getThumb('?id=' + encodeURIComponent(row.id) + '&attachmentId=' + encodeURIComponent(imageId))
      assert.equal(ok.status, 200)
      assert.equal(ok.headers.get('content-type'), 'image/png')
      assert.equal(ok.headers.get('cache-control'), 'private, max-age=3600')
      assert.equal(Buffer.from(await ok.arrayBuffer()).toString(), 'old-image-bytes')

      const missing = await getThumb('?id=' + encodeURIComponent(row.id) + '&attachmentId=not-attached')
      assert.equal(missing.status, 404)
      assert.equal((await missing.json()).error.code, 'not-found')
      const missingRecord = await getThumb('?id=' + randomUUID() + '&attachmentId=' + encodeURIComponent(imageId))
      assert.equal(missingRecord.status, 404)
      const missingParams = await getThumb('?id=' + encodeURIComponent(row.id))
      assert.equal((await missingParams.json()).error.code, 'invalid-request')

      const removed = await h.post(FOLLOWUPS.update, {
        id: row.id,
        updatedAt: row.updatedAt,
        text: 'Image removed.',
        removeAttachmentIds: [imageId],
      })
      assert.equal(removed.ok, true)
      const gone = await getThumb('?id=' + encodeURIComponent(row.id) + '&attachmentId=' + encodeURIComponent(imageId))
      assert.equal(gone.status, 404, 'a removed ref is no longer served')
      assert.equal(h.world.imageBytes.has(imageId), true, 'thumbnail access does not delete bytes')
    } finally {
      await h.dispose()
    }
  } finally {
    Date.now = realNow
  }
})
