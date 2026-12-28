/**
 * Host smoke test: drive index.js end to end against in-memory services.
 *
 * The storage-domain remap has to be installed before the Host half is
 * imported, so this module registers it and then imports index.js dynamically.
 * Running this file directly prints the summary line test/host.test.mjs greps
 * for; the test file imports runHostSmoke to run the same assertions under
 * node:test instead of spawning a child process.
 *
 * Every assertion is about observable behaviour of the shipped Host half: which
 * routes it owns, what it stores, when it delivers, and what it refuses.
 *
 * @module dsh-scheduled-message/test/support/host-smoke
 */

import assert from 'node:assert/strict'
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import * as localeCore from '../../lib/core.js'
import { createStorageDomainStub } from './storage-domain-stub.mjs'

const PREFIX = '/api/dsh-scheduled-message'

const ROUTES = [
  [PREFIX + '/create', 'POST', 'streaming'],
  [PREFIX + '/list', 'GET', 'buffered'],
  [PREFIX + '/list-all', 'GET', 'buffered'],
  [PREFIX + '/clear-history', 'POST', 'buffered'],
  [PREFIX + '/get', 'GET', 'buffered'],
  [PREFIX + '/update', 'POST', 'streaming'],
  [PREFIX + '/upload', 'POST', 'streaming'],
  [PREFIX + '/thumb', 'GET', 'buffered'],
  [PREFIX + '/targets', 'GET', 'buffered'],
  [PREFIX + '/repeating', 'GET', 'buffered'],
  [PREFIX + '/cancel', 'POST', 'buffered'],
  [PREFIX + '/reschedule', 'POST', 'buffered'],
  [PREFIX + '/send-now', 'POST', 'buffered'],
  [PREFIX + '/retry', 'POST', 'buffered'],
  [PREFIX + '/continue-more', 'POST', 'buffered'],
  [PREFIX + '/auto-stop', 'POST', 'buffered'],
  [PREFIX + '/followups/sources', 'GET', 'buffered'],
  [PREFIX + '/followups/create', 'POST', 'streaming'],
  [PREFIX + '/followups/update', 'POST', 'streaming'],
  [PREFIX + '/followups/list', 'GET', 'buffered'],
  [PREFIX + '/followups/thumb', 'GET', 'buffered'],
  [PREFIX + '/followups/cancel', 'POST', 'buffered'],
  [PREFIX + '/followups/retry', 'POST', 'buffered'],
  [PREFIX + '/followups/dismiss', 'POST', 'buffered'],
]

let assertions = 0

/** Resolve one condition, counting the assertion. */
function ok(condition, message) {
  assertions += 1
  assert.ok(condition, message)
}

/** Compare one value, counting the assertion. */
function equal(actual, expected, message) {
  assertions += 1
  assert.deepEqual(actual, expected, message)
}

let hostModule

/**
 * Install the storage-domain remap once, then load the Host half.
 * @returns the Host module.
 */
async function loadHost() {
  if (hostModule === undefined) {
    register(new URL('./stub-loader.mjs', import.meta.url).href)
    hostModule = await import('../../index.js')
  }
  return hostModule
}

/** The workspaces the fake registry serves. */
const WORKSPACES = [
  {
    id: 'ws-a',
    path: 'C:/work/a',
    title: 'Workspace A',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sessionIds: ['session-a', 'session-b'],
  },
  {
    id: 'ws-b',
    path: 'C:/work/b',
    title: 'Workspace B',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sessionIds: ['session-c'],
  },
  {
    id: 'ws-c',
    path: 'C:/work/c',
    title: 'Workspace C',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sessionIds: ['aaaaaaaa-1111-4111-8111-111111111111', 'bbbbbbbb-2222-4222-8222-222222222222'],
  },
]

/** Archived session ids the fake registry serves. */
const ARCHIVED = ['bbbbbbbb-2222-4222-8222-222222222222']

/**
 * Build one Host context around in-memory services.
 * @param options - withSchedule and withRegistry switches, both defaulting on.
 * @returns the context, the fakes and the helpers a scenario needs.
 */
function createHost(options = {}) {
  const log = []
  const storageDomain = createStorageDomainStub(log)
  const routes = new Map()
  const prompts = []
  const uploads = []
  const staged = new Map()
  const imageBytes = new Map()
  const fileBytes = new Map()
  const listeners = new Map()
  const workspaces = options.workspaces ?? WORKSPACES
  const archived = options.archived ?? ARCHIVED
  const state = {
    timer: null,
    promptError: null,
    scheduleTasks: [],
    createCalls: [],
    listCalls: 0,
    listError: null,
    summaries: [],
    uploaded: [],
    resolveAgentCalls: [],
    resolveCalls: [],
    scheduleListCalls: [],
    scheduleListError: null,
    scheduleListValue: { items: [], shown: 0, total: 0, limit: 100, offset: 0 },
    registryListError: null,
    liveSessions: new Map(),
    storedHeaders: [],
  }
  let imageSeq = 0

  const sessionController = {
    async resolveAgent(sessionId) {
      state.resolveAgentCalls.push(sessionId)
      if (sessionId === 'missing-session') return { error: { message: 'session missing' } }
      return { agent: { session: { id: sessionId } } }
    },
    async prompt(request) {
      if (state.promptError !== null) {
        const error = state.promptError
        state.promptError = null
        throw error
      }
      prompts.push(request)
      return { accepted: true }
    },
    async create(request) {
      state.createCalls.push(request)
      const sessionId = 'new-session-' + state.createCalls.length
      const workspace = workspaces.find(candidate => candidate.id === request.workspaceId)
      if (workspace !== undefined) workspace.sessionIds = [sessionId, ...workspace.sessionIds]
      return { sessionId }
    },
    async list(_request, _signal) {
      state.listCalls += 1
      if (state.listError !== null) {
        const error = state.listError
        state.listError = null
        throw error
      }
      return { items: state.summaries }
    },
  }

  const attachments = {
    imageLimits: {
      maxImageBytes: 5_000_000,
      maxImagesPerMessage: 10,
      maxMessageImageBytes: 20_000_000,
      maxImagePixels: 40_000_000,
      maxImageDimension: 8_000,
      mediaTypes: ['image/png', 'image/jpeg'],
    },
    async saveImages(inputs) {
      return inputs.map((input) => {
        imageSeq += 1
        const ref = {
          attachmentId: 'image-' + imageSeq,
          mediaType: input.mediaType,
          bytes: input.data.byteLength,
          width: 1,
          height: 1,
          ...(input.name === undefined ? {} : { name: input.name }),
        }
        imageBytes.set(ref.attachmentId, input.data)
        return ref
      })
    },
    async readImage(ref) {
      const data = imageBytes.get(ref.attachmentId)
      if (data === undefined) throw new Error('missing image ' + ref.attachmentId)
      return { ref, data }
    },
    async *readFileStream(ref) {
      const data = fileBytes.get(ref.attachmentId)
      if (data === undefined) throw new Error('missing file ' + ref.attachmentId)
      yield data
    },
    async saveFileStream({ data, name }) {
      const chunks = []
      let total = 0
      for await (const chunk of data) {
        const bytes = Buffer.from(chunk)
        chunks.push(bytes)
        total += bytes.byteLength
      }
      const ref = { attachmentId: 'upload-' + (state.uploaded.length + 1), name: name ?? 'upload.bin', bytes: total }
      fileBytes.set(ref.attachmentId, Buffer.concat(chunks))
      state.uploaded.push(ref)
      return ref
    },
  }

  const fileUploads = {
    // A receipt is staged inside exactly one conversation. Resolving it with
    // another conversation's agent must fail, or a wrong-agent bug would pass.
    resolve(agent, receiptId) {
      const owner = agent?.session?.id
      state.resolveCalls.push({ sessionId: owner, receiptId })
      const entry = staged.get(receiptId)
      if (entry === undefined || entry.owner !== owner) return undefined
      return { type: entry.type, attachment: entry.attachment }
    },
    async uploadStream({ sessionId, data, name }) {
      const chunks = []
      for await (const chunk of data) chunks.push(chunk)
      const bytes = Buffer.concat(chunks)
      const ref = { attachmentId: 'file-' + (fileBytes.size + 1), name: name ?? 'file', bytes: bytes.byteLength }
      fileBytes.set(ref.attachmentId, bytes)
      const receiptId = 'out-receipt-' + (uploads.length + 1)
      staged.set(receiptId, { type: 'file', attachment: ref, owner: sessionId })
      uploads.push({ sessionId, receiptId })
      return { receiptId, file: ref }
    },
  }

  const schedule = {
    async create(request) {
      state.scheduleTasks.push(request)
      return { id: 'schedule-' + state.scheduleTasks.length }
    },
    async list(request) {
      state.scheduleListCalls.push(request)
      if (state.scheduleListError !== null) {
        const error = state.scheduleListError
        state.scheduleListError = null
        throw error
      }
      return state.scheduleListValue
    },
  }

  const workspaceRegistry = {
    list() {
      if (state.registryListError !== null) {
        const error = state.registryListError
        state.registryListError = null
        throw error
      }
      return workspaces
    },
    get archivedSessionIds() {
      return archived
    },
  }

  const base = {
    storageDomain,
    sessionController,
    attachments,
    fileUploads,
    ...(options.withSessions === false ? {} : {
      sessions: {
        get(id) { return state.liveSessions.get(id) },
        list() { return [...state.liveSessions.values()] },
      },
    }),
    ...(options.withPersistence === false ? {} : {
      sessionPersistence: {
        async list() { return state.storedHeaders },
      },
    }),
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
          }
        },
      },
    },
    timer: {
      timeout(callback, delay) {
        state.timer = { callback, delay }
        return () => {
          if (state.timer?.callback === callback) state.timer = null
        }
      },
    },
    logger: { warn: message => log.push(['warn', String(message)]) },
    ...(options.withSchedule === false ? {} : { schedule }),
    ...(options.withRegistry === false ? {} : { workspaceRegistry }),
  }

  const ctx = {
    ...base,
    on(name, listener) {
      let group = listeners.get(name)
      if (group === undefined) {
        group = new Set()
        listeners.set(name, group)
      }
      group.add(listener)
      return () => group.delete(listener)
    },
    effect(factory) {
      return factory()
    },
    inject(names, callback) {
      const scope = Object.create(ctx)
      scope.inject = (innerNames, innerCallback) => {
        // The Automation service is optional: without it the Host must not run
        // this scope at all, exactly as Cordis waits for a missing service.
        if (innerNames.includes('schedule') && options.withSchedule === false) return undefined
        const inner = Object.create(scope)
        if (innerNames.includes('schedule')) inner.schedule = schedule
        return innerCallback(inner)
      }
      return callback(scope)
    },
    get(name) {
      return ctx[name]
    },
  }

  return {
    ctx,
    /**
     * Emit one Host event to the plugin exactly as Cordis would call listeners.
     * @param name - event name.
     * @param args - positional event arguments.
     */
    emit(name, ...args) {
      for (const listener of [...(listeners.get(name) ?? [])]) listener(...args)
    },
    state,
    routes,
    prompts,
    uploads,
    staged,
    storageDomain,
    log,
    workspaces,
    /**
     * Stage one inbound file receipt the composer would have uploaded.
     * @param name - display name.
     * @param text - the file bytes, as text.
     * @param owner - the conversation that uploaded it; `session-a` by default.
     * @returns the receipt id.
     */
    stageFile(name, text, owner = 'session-a') {
      const ref = { attachmentId: 'in-file-' + (fileBytes.size + 1), name, bytes: Buffer.byteLength(text) }
      fileBytes.set(ref.attachmentId, Buffer.from(text))
      const receiptId = 'in-receipt-' + (staged.size + 1)
      staged.set(receiptId, { type: 'file', attachment: ref, owner })
      return receiptId
    },
  }
}

/** The fake context of one running Host. */
let active = undefined

/** The record table of the running Host. */
function tableOf(host) {
  return host.storageDomain.opened[0].table('messages')
}

/**
 * Wait for one condition, failing the scenario when it never holds.
 * @param predicate - predicate to poll.
 * @param label - what is being waited for.
 * @param timeoutMs - longest wait.
 */
async function until(predicate, label, timeoutMs = 5000) {
  const start = Date.now()
  for (;;) {
    if (await predicate()) return
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for ' + label)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

/**
 * Issue one request against a registered route.
 * @param route - registered route.
 * @param options - query suffix or JSON body or raw body.
 * @returns the response.
 */
function call(route, options = {}) {
  const url = 'http://127.0.0.1' + route.path + (options.query ?? '')
  const init = { method: route.methods[0] }
  if (options.raw !== undefined) {
    init.body = options.raw
    init.headers = { 'content-type': 'application/octet-stream' }
  } else if (options.json !== undefined) {
    init.body = options.json
    init.headers = { 'content-type': 'application/json' }
  } else if (options.body !== undefined) {
    init.body = JSON.stringify(options.body)
    init.headers = { 'content-type': 'application/json' }
  }
  return route.fetch(new Request(url, init))
}

/**
 * Call one route and decode its JSON envelope.
 * @param route - registered route.
 * @param options - query suffix, JSON body or raw body.
 * @returns the envelope.
 */
async function body(route, options) {
  const response = await call(route, options)
  return await response.json()
}

/**
 * One registered route, asserting it exists.
 * @param routes - route map.
 * @param path - route path.
 * @returns the route.
 */
function routeOf(routes, path) {
  const route = routes.get(path)
  assert.ok(route !== undefined, 'route ' + path + ' is not registered')
  return route
}

/**
 * Fire the armed timer once, as the Host's own callback would.
 * @param host - running Host.
 */
async function fireWhenArmed(host) {
  await until(() => host.state.timer !== null, 'a timer to be armed')
  const armed = host.state.timer
  host.state.timer = null
  armed.callback()
}

/** Create one record through /create. */
async function schedule(host, overrides = {}) {
  const created = await body(routeOf(host.routes, PREFIX + '/create'), {
    body: {
      sessionId: overrides.sessionId ?? 'session-a',
      dueAt: overrides.dueAt ?? new Date(Date.now() + 120_000).toISOString(),
      timeZone: overrides.timeZone ?? 'Asia/Hong_Kong',
      text: overrides.text ?? 'text',
      ...(overrides.images === undefined ? {} : { images: overrides.images }),
      ...(overrides.fileReceipts === undefined ? {} : { fileReceipts: overrides.fileReceipts }),
      ...(overrides.repeat === undefined ? {} : { repeat: overrides.repeat }),
      ...(overrides.autoContinue === undefined ? {} : { autoContinue: overrides.autoContinue }),
    },
  })
  if (created.ok !== true) return { created }
  if (created.value.kind !== 'once') return { created }
  const id = created.value.message.id
  if (overrides.duePast === true || overrides.status !== undefined) {
    const table = tableOf(host)
    const current = table.get(id)
    await table.put(id, {
      ...current,
      ...(overrides.status === undefined ? {} : { status: overrides.status }),
      ...(overrides.duePast === true ? { dueAt: new Date(Date.now() - 1000).toISOString() } : {}),
    })
  }
  return { created, id }
}

/** Push one stored record into the past, keeping everything else. */
async function makeDue(host, id, extra = {}) {
  const table = tableOf(host)
  await table.put(id, { ...table.get(id), ...extra, dueAt: new Date(Date.now() - 1000).toISOString() })
}

/** Read the current stored record, asserting it exists. */
function stored(host, id) {
  const record = tableOf(host).get(id)
  assert.ok(record !== undefined, 'record ' + id + ' is stored')
  return record
}

/**
 * Run the whole Host scenario.
 * @returns the number of assertions that passed.
 */
export async function runHostSmoke() {
  const { apply } = await loadHost()
  assertions = 0

  const host = createHost()
  active = host
  apply(host.ctx)

  // 1. Routes.
  equal([...host.routes.keys()].sort(), ROUTES.map(([path]) => path).sort(), 'the Host owns exactly the timed-message and follow-up routes')
  for (const [path, method, mode] of ROUTES) {
    const route = routeOf(host.routes, path)
    ok(route.methods.includes(method), path + ' accepts ' + method)
    equal(route.requestBody, mode, path + ' body mode')
  }

  await until(() => host.storageDomain.opened.length > 0, 'the durable domain to open')
  const table = tableOf(host)
  const created = (path) => routeOf(host.routes, PREFIX + path)

  // 2. The domain declares the v2 shape and still opens v1 records.
  const openedSpec = host.storageDomain.opened[0].spec
  equal(openedSpec.version, 2, 'the domain is version 2')
  equal(openedSpec.compatibleVersions, [1], 'v1 records stay readable')

  // 3. Rejections before any durable write.
  const createRoute = created('/create')
  const tooSoon = await body(createRoute, {
    body: { sessionId: 'session-a', dueAt: new Date(Date.now() + 5_000).toISOString(), timeZone: 'Asia/Hong_Kong', text: 'hi' },
  })
  equal(tooSoon.error?.code, 'too-soon', 'a time under thirty seconds ahead is refused')

  const empty = await body(createRoute, {
    body: { sessionId: 'session-a', dueAt: new Date(Date.now() + 60_000).toISOString(), timeZone: 'Asia/Hong_Kong', text: '   ' },
  })
  equal(empty.error?.code, 'empty', 'an empty message is refused')

  const badZone = await body(createRoute, {
    body: { sessionId: 'session-a', dueAt: new Date(Date.now() + 60_000).toISOString(), timeZone: 'Mars/Olympus', text: 'hi' },
  })
  equal(badZone.error?.code, 'invalid-time-zone', 'an unknown zone is refused')

  const unknownSession = await body(createRoute, {
    body: { sessionId: 'missing-session', dueAt: new Date(Date.now() + 60_000).toISOString(), timeZone: 'UTC', text: 'hi' },
  })
  equal(unknownSession.error?.code, 'unknown-session', 'a conversation that cannot be resolved is refused')

  const repeatWithImage = await body(createRoute, {
    body: {
      sessionId: 'session-a',
      dueAt: new Date(Date.now() + 60_000).toISOString(),
      timeZone: 'UTC',
      text: 'hi',
      repeat: 'daily',
      images: [{ mediaType: 'image/png', data: Buffer.from('png').toString('base64') }],
    },
  })
  equal(repeatWithImage.error?.code, 'repeat-with-attachments', 'Repeat refuses attachments')

  const unknownReceipt = await body(createRoute, {
    body: { sessionId: 'session-a', dueAt: new Date(Date.now() + 60_000).toISOString(), timeZone: 'UTC', text: 'hi', fileReceipts: ['nope'] },
  })
  equal(unknownReceipt.error?.code, 'unknown-receipt', 'a receipt the Host never staged is refused')

  equal(table.size, 0, 'no refused request wrote a record')

  // 4. Create a text-only one-shot.
  const first = await schedule(host, { text: '  hello there  ' })
  equal(first.created.ok, true, 'a text-only message is accepted')
  equal(first.created.value.kind, 'once', 'it is a one-shot')
  equal(first.created.value.message.text, 'hello there', 'the stored text is trimmed')
  equal(first.created.value.message.status, 'pending', 'the record starts pending')
  equal(first.created.value.message.target, { kind: 'session', sessionId: 'session-a' }, 'a created record carries a v2 target')
  ok(host.state.timer !== null, 'a timer is armed for it')

  const listed = await body(created('/list'), { query: '?sessionId=session-a' })
  equal(listed.value.items.length, 1, 'the strip lists the pending record')
  equal(listed.value.items[0].id, first.id, 'the list names the created record')
  const otherSession = await body(created('/list'), { query: '?sessionId=session-b' })
  equal(otherSession.value.items.length, 0, 'another conversation does not see it')

  // 5. Delivery.
  await makeDue(host, first.id)
  await fireWhenArmed(host)
  await until(() => table.get(first.id)?.status === 'sent', 'the record to be sent')
  equal(host.prompts.length, 1, 'exactly one prompt was delivered')
  equal(host.prompts[0].requestId, 'dsm-' + first.id, 'the request id is derived from the record id')
  equal(host.prompts[0].mode, 'queue', 'delivery queues behind a running agent instead of steering it')
  equal(host.prompts[0].clientTimeZone, 'Asia/Hong_Kong', 'the captured zone is replayed')
  equal(host.prompts[0].content, [{ type: 'text', text: 'hello there' }], 'the text arrives unchanged')
  equal(table.get(first.id).late, false, 'an on-time delivery is not marked late')
  ok(typeof table.get(first.id).sentAt === 'string', 'the record keeps its send time')

  // 6. A failed delivery is reported, then retried with the same request id.
  const failing = await schedule(host, { text: 'fail me', duePast: true })
  host.state.promptError = Object.assign(new Error('the agent refused'), { code: 'session/refused' })
  await fireWhenArmed(host)
  await until(() => table.get(failing.id)?.status === 'failed', 'the failure to be stored')
  ok(String(table.get(failing.id).error).includes('session/refused'), 'the diagnostic reaches the record')

  const retried = await body(created('/retry'), { body: { id: failing.id } })
  equal(retried.ok, true, 'a failed record can be retried')
  await until(() => table.get(failing.id)?.status === 'sent', 'the retry to settle')
  equal(host.prompts.at(-1).requestId, 'dsm-' + failing.id, 'the retry reuses the record request id')

  // 7. Send now, then cancel.
  const immediate = await schedule(host, { text: 'right away' })
  const sentNow = await body(created('/send-now'), { body: { id: immediate.id } })
  equal(sentNow.value.message.status, 'sent', 'Send now delivers immediately')
  equal(host.prompts.at(-1).content[0].text, 'right away', 'Send now carries the stored text')

  const doomed = await schedule(host, { text: 'never' })
  const cancelled = await body(created('/cancel'), { body: { id: doomed.id } })
  equal(cancelled.value.message.status, 'cancelled', 'Cancel stops a pending record')
  const afterCancel = await body(created('/list'), { query: '?sessionId=session-a' })
  ok(!afterCancel.value.items.some(item => item.id === doomed.id), 'a cancelled record leaves the strip')

  const cancelSettled = await body(created('/cancel'), { body: { id: immediate.id } })
  equal(cancelSettled.error?.code, 'not-pending', 'a settled record refuses further mutations')
  const cancelUnknown = await body(created('/cancel'), { body: { id: 'nope' } })
  equal(cancelUnknown.error?.code, 'not-found', 'an unknown record is reported')

  // An orphaned `sending` row left by an interrupted plugin can be deleted.
  const orphan = await schedule(host, { text: 'orphaned', status: 'sending' })
  const promptCountBeforeOrphanCancel = host.prompts.length
  const cancelOrphan = await body(created('/cancel'), { body: { id: orphan.id } })
  equal(cancelOrphan.value.message.status, 'cancelled', 'Cancel clears an orphaned sending record')
  equal(host.prompts.length, promptCountBeforeOrphanCancel, 'cancelling an orphan does not prompt')

  // 8. Rescheduling moves the stored instant and refuses a stale one.
  const movable = await schedule(host, { text: 'move me' })
  const target = new Date(Date.now() + 3_600_000).toISOString()
  const moved = await body(created('/reschedule'), { body: { id: movable.id, dueAt: target } })
  equal(moved.value.message.dueAt, target, 'the new instant is stored')
  const staleMove = await body(created('/reschedule'), {
    body: { id: movable.id, dueAt: new Date(Date.now() + 1000).toISOString() },
  })
  equal(staleMove.error?.code, 'too-soon', 'a new instant under thirty seconds ahead is refused')
  await body(created('/cancel'), { body: { id: movable.id } })

  // 9. Crash recovery: a record left in sending is delivered at startup.
  const crashed = await schedule(host, { text: 'after crash', status: 'sending', duePast: true })
  await fireWhenArmed(host)
  await until(() => table.get(crashed.id)?.status === 'sent', 'the crash-left record to settle')
  equal(host.prompts.at(-1).requestId, 'dsm-' + crashed.id, 'the recovered delivery keeps its request id')

  // 10. Images and files survive to delivery.
  const imageBase64 = Buffer.from('image-bytes').toString('base64')
  const fileReceipt = host.stageFile('note.txt', 'file-bytes')
  const attached = await schedule(host, {
    text: 'look',
    images: [{ mediaType: 'image/png', data: imageBase64, name: 'shot.png' }],
    fileReceipts: [fileReceipt],
    duePast: true,
  })
  equal(attached.created.ok, true, 'a message with an image and a file is accepted')
  equal(attached.created.value.message.imageCount, 1, 'the record counts one image')
  equal(attached.created.value.message.fileCount, 1, 'the record counts one file')
  equal(attached.created.value.message.images[0].attachmentId, 'image-1', 'the wire record carries the image ref')
  await fireWhenArmed(host)
  await until(() => table.get(attached.id)?.status === 'sent', 'the attachment message to settle')
  const content = host.prompts.at(-1).content
  equal(content[0].text, 'look', 'the text is still first')
  equal(content[1].type, 'image', 'the image part is rebuilt')
  equal(content[1].data, imageBase64, 'the stored image bytes are re-encoded')
  equal(content[1].name, 'shot.png', 'the display name survives')
  equal(content[2].type, 'file', 'the file part is re-staged')
  equal(content[2].receiptId, 'out-receipt-1', 'the file is uploaded again and cited by receipt')
  equal(host.uploads[0].sessionId, 'session-a', 'the file is uploaded against the target session')

  // 11. Repeat creates an automation task instead of a record.
  const before = table.size
  const automation = await schedule(host, { text: 'stand up', repeat: 'weekdays' })
  equal(automation.created.value.kind, 'automation', 'Repeat answers with an automation task')
  equal(table.size, before, 'Repeat writes no scheduled-message record')
  equal(host.state.scheduleTasks.length, 1, 'one automation task was created')
  const task = host.state.scheduleTasks[0]
  equal(task.title, 'stand up', 'the title summarises the message')
  equal(task.target, { kind: 'session', sessionId: 'session-a' }, 'the task delivers to the same conversation')
  ok(task.timing.rrule.startsWith('DTSTART;TZID=Asia/Hong_Kong:'), 'the rule pins the chosen zone')
  ok(task.timing.rrule.includes('BYDAY=MO,TU,WE,TH,FR'), 'weekdays map onto BYDAY')

  // 11b. /repeating lists session-targeted Automation tasks read-only.
  const repeatingRoute = created('/repeating')
  host.state.scheduleListValue = {
    items: [
      {
        id: 'task-b',
        kind: 'rrule',
        title: 'Beta',
        rrule: 'RRULE:FREQ=DAILY',
        status: 'active',
        target: { kind: 'session', sessionId: 'session-a' },
      },
      {
        id: 'task-a',
        kind: 'rrule',
        title: 'Alpha',
        rrule: 'RRULE:FREQ=WEEKLY',
        status: 'paused',
        target: { kind: 'session', sessionId: 'session-b' },
      },
      { id: 'task-c', kind: 'after', title: 'Reserved conversation', status: 'active', target: { kind: 'new_once', sessionId: 'reserved' } },
      { id: 'task-d', kind: 'at', title: 'Fresh conversation each time', status: 'active', target: { kind: 'new', create: {} } },
      { title: 'no identity', status: 'active', target: { kind: 'session', sessionId: 'session-a' } },
      { id: 'task-e', status: 'active', target: { kind: 'session', sessionId: 'session-a' } },
      null,
    ],
    shown: 7,
    total: 7,
    limit: 100,
    offset: 0,
  }
  const repeating = await body(repeatingRoute, {})
  equal(repeating.ok, true, '/repeating answers a value')
  equal(repeating.value.available, true, 'the Automation service is reported available')
  equal(repeating.value.items.map(item => item.id), ['task-a', 'task-b'], 'only session-targeted tasks are listed, ordered by title then id')
  equal(repeating.value.items[0],
    { id: 'task-a', title: 'Alpha', targetSessionId: 'session-b', rrule: 'RRULE:FREQ=WEEKLY', enabled: false },
    'a paused task maps to exactly the documented fields')
  equal(repeating.value.items[1],
    { id: 'task-b', title: 'Beta', targetSessionId: 'session-a', rrule: 'RRULE:FREQ=DAILY', enabled: true },
    'an active task maps to exactly the documented fields')
  const manyTasks = []
  for (let index = 0; index < 60; index += 1) {
    manyTasks.push({
      id: 'bulk-' + index,
      kind: 'rrule',
      title: 'task-' + String(index).padStart(2, '0'),
      rrule: 'RRULE:FREQ=DAILY',
      status: 'active',
      target: { kind: 'session', sessionId: 'session-a' },
    })
  }
  host.state.scheduleListValue = { items: manyTasks, shown: 60, total: 60, limit: 100, offset: 0 }
  const cappedRepeating = await body(repeatingRoute, {})
  equal(cappedRepeating.value.items.length, 50, '/repeating caps the list at fifty')
  equal(cappedRepeating.value.items.at(-1).title, 'task-49', 'the cap keeps the first fifty by title')
  host.state.scheduleListError = new Error('the schedule service is unavailable')
  const failedRepeating = await body(repeatingRoute, {})
  equal(failedRepeating.ok, true, 'a failing listing is still an envelope')
  equal(failedRepeating.value, { available: false, items: [] }, 'a failing listing reports unavailability')
  host.state.scheduleListValue = { items: [], shown: 0, total: 0, limit: 100, offset: 0 }

  // 12. A keeper record keeps a timer armed for the rest of the scenario.
  const keeper = await schedule(host, { text: 'keeper' })

  // 13. /get returns one record whatever its status.
  equal((await body(created('/get'), { query: '' })).error?.code, 'invalid-id', '/get needs an id')
  equal((await body(created('/get'), { query: '?id=' })).error?.code, 'invalid-id', 'an empty id is refused')
  equal((await body(created('/get'), { query: '?id=nope' })).error?.code, 'not-found', 'an unknown id is reported')
  const gotFirst = await body(created('/get'), { query: '?id=' + first.id })
  equal(gotFirst.value.message.id, first.id, '/get returns a settled record')
  equal(gotFirst.value.message.target, { kind: 'session', sessionId: 'session-a' }, '/get carries the target')
  ok(typeof gotFirst.value.now === 'number', '/get reports its reading clock')
  const gotKeeper = await body(created('/get'), { query: '?id=' + keeper.id })
  equal(gotKeeper.value.message.targetLabel.workspaceTitle, 'Workspace A', '/get labels the workspace')

  // 14. /list-all filters, orders and labels.
  const listed2 = await body(created('/list-all'), { query: '?scope=all' })
  ok(listed2.value.items.length >= 5, 'list-all returns every visible record')
  const dues = listed2.value.items.map(item => Date.parse(item.dueAt))
  equal(dues, [...dues].sort((left, right) => left - right), 'list-all is ordered by dueAt ascending')
  ok(listed2.value.items.some(item => item.status === 'cancelled'), 'a cancelled record inside the window is listed')
  ok(listed2.value.items.some(item => item.status === 'sent'), 'a sent record inside the window is listed')
  ok(Number.isInteger(listed2.value.finished), 'list-all reports how many finished entries the store holds')
  ok(listed2.value.items.every(item => item.target.kind === 'session' || item.target.kind === 'new'), 'every row carries a target')
  equal((await body(created('/list-all'), { query: '?scope=nope' })).error?.code, 'invalid-request', 'an unknown scope is refused')
  equal((await body(created('/list-all'), { query: '?scope=workspace' })).error?.code, 'invalid-request', 'scope=workspace needs a workspaceId')
  equal((await body(created('/list-all'), { query: '?scope=workspace&workspaceId=ws-missing' })).value.items, [], 'an unknown workspace selects nothing')
  const scoped = await body(created('/list-all'), { query: '?scope=workspace&workspaceId=ws-a' })
  ok(scoped.value.items.length > 0, 'the workspace scope keeps its own records')
  ok(scoped.value.items.every(item => item.sessionId === 'session-a'), 'the workspace scope excludes other conversations')
  equal(scoped.value.items[0].targetLabel.workspaceTitle, 'Workspace A', 'a scoped row names its workspace')
  const otherWorkspace = await body(created('/list-all'), { query: '?scope=workspace&workspaceId=ws-b' })
  equal(otherWorkspace.value.items, [], 'another workspace selects nothing yet')

  // 15. A settled record leaves the tab after 24 h but stays readable.
  await table.put(first.id, { ...table.get(first.id), sentAt: new Date(Date.now() - 25 * 3_600_000).toISOString() })
  const aged = await body(created('/list-all'), { query: '?scope=all' })
  ok(!aged.value.items.some(item => item.id === first.id), 'a sent record older than 24 h leaves the tab')
  const agedGet = await body(created('/get'), { query: '?id=' + first.id })
  equal(agedGet.value.message.id, first.id, '/get still returns an aged record')
  ok(aged.value.finished > 0, 'a settled record outside the 24 h window still counts as finished')

  // 16. /update merges, refuses staleness and re-validates the result.
  const updateRoute = created('/update')
  const editable = await schedule(host, { text: 'edit me' })
  const editableBefore = stored(host, editable.id)
  const newDue = new Date(Date.now() + 7_200_000).toISOString()
  const edited = await body(updateRoute, {
    body: { id: editable.id, expectedUpdatedAt: editableBefore.updatedAt, dueAt: newDue, text: '  edited text  ' },
  })
  equal(edited.ok, true, '/update accepts a text and time change')
  equal(edited.value.message.text, 'edited text', 'the edited text is trimmed and stored')
  equal(edited.value.message.dueAt, newDue, 'the edited instant is stored')
  ok(Date.parse(edited.value.message.updatedAt) > Date.parse(editableBefore.updatedAt), 'updatedAt strictly increases')
  ok(typeof edited.value.now === 'number', '/update reports its reading clock')

  const conflict = await body(updateRoute, {
    body: { id: editable.id, expectedUpdatedAt: editableBefore.updatedAt, text: 'later' },
  })
  equal(conflict.error?.code, 'conflict', 'a stale edit is refused')
  equal(stored(host, editable.id).text, 'edited text', 'a refused edit never overwrites')

  const current = stored(host, editable.id)
  equal((await body(updateRoute, { body: { id: editable.id, expectedUpdatedAt: current.updatedAt } })).error?.code,
    'nothing-to-update', 'an empty edit is refused')
  equal((await body(updateRoute, {
    body: { id: editable.id, expectedUpdatedAt: current.updatedAt, dueAt: new Date(Date.now() + 1000).toISOString() },
  })).error?.code, 'too-soon', 'an edit into the next thirty seconds is refused')
  equal((await body(updateRoute, {
    body: { id: editable.id, expectedUpdatedAt: current.updatedAt, target: { kind: 'new', cwd: 'relative/path' } },
  })).error?.code, 'invalid-target', 'a relative cwd is refused')
  equal((await body(updateRoute, {
    body: { id: 'missing', expectedUpdatedAt: new Date().toISOString(), text: 'x' },
  })).error?.code, 'not-found', 'an unknown record is reported')
  equal((await body(updateRoute, {
    body: { id: first.id, expectedUpdatedAt: stored(host, first.id).updatedAt, text: 'x' },
  })).error?.code, 'not-pending', 'a settled record refuses an edit')

  // 17. Removing the last attachment and the text leaves nothing to send.
  const imageOnly = await schedule(host, { text: 'has image', images: [{ mediaType: 'image/png', data: imageBase64 }] })
  const imageOnlyStored = stored(host, imageOnly.id)
  equal(imageOnlyStored.images.length, 1, 'the record holds one image')
  const imageId = imageOnlyStored.images[0].attachmentId
  const emptied = await body(updateRoute, {
    body: { id: imageOnly.id, expectedUpdatedAt: imageOnlyStored.updatedAt, text: '', removeAttachmentIds: [imageId] },
  })
  equal(emptied.error?.code, 'empty', 'an edit that leaves nothing to send is refused')
  const removed = await body(updateRoute, {
    body: { id: imageOnly.id, expectedUpdatedAt: imageOnlyStored.updatedAt, removeAttachmentIds: [imageId] },
  })
  equal(removed.ok, true, 'removing an attachment is accepted')
  equal(removed.value.message.images.length, 0, 'the removed image leaves the record')
  equal(removed.value.message.text, 'has image', 'the text survives the removal')
  const ignoredRemoval = await body(updateRoute, {
    body: { id: imageOnly.id, expectedUpdatedAt: removed.value.message.updatedAt, removeAttachmentIds: ['nothing-here'] },
  })
  equal(ignoredRemoval.ok, true, 'an unmatched attachment id is ignored')

  // 18. Moving a record moves it between strips.
  const movedRecord = await body(updateRoute, {
    body: { id: imageOnly.id, expectedUpdatedAt: ignoredRemoval.value.message.updatedAt, target: { kind: 'session', sessionId: 'session-b' } },
  })
  equal(movedRecord.value.message.target, { kind: 'session', sessionId: 'session-b' }, 'the target is replaced')
  equal(movedRecord.value.message.sessionId, 'session-b', 'the resolved session follows the target')
  const stripB = await body(created('/list'), { query: '?sessionId=session-b' })
  ok(stripB.value.items.some(item => item.id === imageOnly.id), 'a moved record joins the new strip')
  const stripA = await body(created('/list'), { query: '?sessionId=session-a' })
  ok(!stripA.value.items.some(item => item.id === imageOnly.id), 'a moved record leaves the old strip')

  // 18b. Images are appended, and the remaining update codes are reported.
  const appendedImage = await body(updateRoute, {
    body: {
      id: imageOnly.id,
      expectedUpdatedAt: movedRecord.value.message.updatedAt,
      addImages: [{ mediaType: 'image/png', data: imageBase64, name: 'added.png' }],
    },
  })
  equal(appendedImage.ok, true, 'an added image is accepted')
  equal(appendedImage.value.message.images.length, 1, 'the added image is appended to the record')
  equal(appendedImage.value.message.images[0].name, 'added.png', 'the added image keeps its name')
  equal((await body(updateRoute, { body: { expectedUpdatedAt: new Date().toISOString(), text: 'x' } })).error?.code,
    'invalid-id', '/update needs an id')
  equal((await body(updateRoute, {
    body: {
      id: imageOnly.id,
      expectedUpdatedAt: appendedImage.value.message.updatedAt,
      text: 'x'.repeat(200_001),
    },
  })).error?.code, 'text-too-long', 'an over-long text is refused')
  equal((await body(updateRoute, {
    body: { id: imageOnly.id, expectedUpdatedAt: appendedImage.value.message.updatedAt, addImages: [{ mediaType: 'image/png' }] },
  })).error?.code, 'invalid-images', 'an image without bytes is refused')

  // 19. /upload stores bytes and turns away an empty or missing body.
  const uploadRoute = created('/upload')
  const uploaded = await body(uploadRoute, { raw: Buffer.from('file-bytes-here'), query: '?name=' + encodeURIComponent('spec.pdf') })
  equal(uploaded.ok, true, '/upload accepts a file')
  equal(uploaded.value.name, 'spec.pdf', 'the display name round-trips')
  equal(uploaded.value.bytes, 15, 'the byte count is exact')
  ok(typeof uploaded.value.fileId === 'string', 'the file id is an attachment id')
  equal((await body(uploadRoute, {})).error?.code, 'invalid-request', 'an upload without a body is refused')
  equal((await body(uploadRoute, { raw: Buffer.alloc(0), query: '?name=empty.bin' })).error?.code,
    'empty-body', 'an empty upload is refused')

  // 20. The staged table is bounded; the oldest upload stops being claimable.
  const uploadIds = []
  for (let index = 0; index < 201; index += 1) {
    const one = await body(uploadRoute, { raw: Buffer.from('u' + index), query: '?name=f' + index + '.bin' })
    uploadIds.push(one.value.fileId)
  }
  const fileHosted = await schedule(host, { text: 'file target' })
  const fileHostedStored = stored(host, fileHosted.id)
  const evicted = await body(updateRoute, {
    body: { id: fileHosted.id, expectedUpdatedAt: fileHostedStored.updatedAt, addFileIds: [uploaded.value.fileId] },
  })
  equal(evicted.error?.code, 'unknown-file', 'an upload older than the bound is no longer claimable')
  const fileAdded = await body(updateRoute, {
    body: { id: fileHosted.id, expectedUpdatedAt: fileHostedStored.updatedAt, addFileIds: [uploadIds.at(-1)] },
  })
  equal(fileAdded.ok, true, 'a staged upload is claimable')
  equal(fileAdded.value.message.files.length, 1, 'the claimed file joins the record')
  equal(fileAdded.value.message.files[0].name, 'f200.bin', 'the claimed file keeps its name')
  equal(fileAdded.value.message.files[0].bytes, 4, 'the claimed file keeps its size')

  // 21. /thumb serves the stored image bytes and 404s otherwise.
  const thumbRoute = created('/thumb')
  const thumbRecord = await schedule(host, { text: 'thumbs', images: [{ mediaType: 'image/png', data: imageBase64 }] })
  const thumbRef = stored(host, thumbRecord.id).images[0]
  const thumbResponse = await call(thumbRoute, { query: '?id=' + thumbRecord.id + '&attachmentId=' + thumbRef.attachmentId })
  equal(thumbResponse.status, 200, '/thumb answers the image')
  equal(thumbResponse.headers.get('content-type'), 'image/png', '/thumb reports the stored media type')
  equal(thumbResponse.headers.get('cache-control'), 'private, max-age=3600', '/thumb is privately cacheable')
  equal(Buffer.from(await thumbResponse.arrayBuffer()).toString(), 'image-bytes', '/thumb serves the stored bytes')
  const unknownThumb = await call(thumbRoute, { query: '?id=' + thumbRecord.id + '&attachmentId=nope' })
  equal(unknownThumb.status, 404, 'an unknown attachment is a 404')
  equal((await unknownThumb.json()).error.code, 'not-found', 'the 404 keeps the JSON envelope')
  const unknownRecordThumb = await call(thumbRoute, { query: '?id=nope&attachmentId=nope' })
  equal(unknownRecordThumb.status, 404, 'an unknown record is a 404')
  equal((await body(thumbRoute, { query: '?id=x' })).error?.code, 'invalid-request', '/thumb needs both parameters')

  // 22. /targets names workspaces and their live conversations.
  const targets = await body(created('/targets'), {})
  equal(targets.value.registryAvailable, true, '/targets distinguishes a healthy registry from a missing one')
  equal(targets.value.workspaces.length, 3, '/targets lists every workspace')
  const wsA = targets.value.workspaces.find(item => item.id === 'ws-a')
  equal(wsA.title, 'Workspace A', 'a workspace carries its title')
  equal(wsA.path, 'C:/work/a', 'a workspace carries its path')
  const wsC = targets.value.workspaces.find(item => item.id === 'ws-c')
  equal(wsC.sessions.map(item => item.id), ['aaaaaaaa-1111-4111-8111-111111111111'], 'an archived conversation is filtered out')
  equal(wsC.sessions[0].label, 'aaaaaaaa', 'a conversation without a title is labelled by its short id')
  equal(wsC.sessions[0].title, undefined, 'no title is invented')
  host.state.summaries = [
    { sessionId: 'session-a', updatedAt: 1000, running: false, blank: false, agentAvailable: true },
    { sessionId: 'session-b', updatedAt: 5000, running: true, blank: true, agentAvailable: true },
    { sessionId: 'session-c', updatedAt: 3000, running: false, blank: false, agentAvailable: true },
  ]
  const joined = await body(created('/targets'), {})
  const joinedA = joined.value.workspaces.find(item => item.id === 'ws-a')
  equal(joinedA.sessions.map(item => item.id), ['session-b', 'session-a'], 'conversations are newest first')
  equal(joinedA.sessions[0].running, true, 'the running flag is joined from the summary')
  equal(joinedA.sessions[0].blank, true, 'the blank flag is joined from the summary')
  equal(joinedA.sessions[0].updatedAt, 5000, 'the activity instant is joined from the summary')
  host.state.listError = new Error('session listing unavailable')
  const degraded = await body(created('/targets'), {})
  const degradedA = degraded.value.workspaces.find(item => item.id === 'ws-a')
  equal(degradedA.sessions.map(item => item.id), ['session-a', 'session-b'], 'without a listing the ids and their order survive')
  ok(degradedA.sessions.every(item => item.updatedAt === undefined && item.running === undefined && item.blank === undefined),
    'without a listing the joined fields are omitted')
  host.state.summaries = []

  // 23. A kind-new record opens its conversation once and names it before prompting.
  const herald = await schedule(host, { text: 'new conversation' })
  const heraldBefore = stored(host, herald.id)
  const toNew = await body(updateRoute, {
    body: { id: herald.id, expectedUpdatedAt: heraldBefore.updatedAt, target: { kind: 'new', cwd: 'C:/work/a', workspaceId: 'ws-a' } },
  })
  equal(toNew.value.message.target.kind, 'new', 'the record now targets a new conversation')
  equal(toNew.value.message.sessionId, undefined, 'a new-conversation record owns no session yet')
  const newScoped = await body(created('/list-all'), { query: '?scope=workspace&workspaceId=ws-a' })
  ok(newScoped.value.items.some(item => item.id === herald.id), 'an unopened new-conversation record belongs to its workspace')

  await makeDue(host, herald.id)
  const createsBefore = host.state.createCalls.length
  await fireWhenArmed(host)
  await until(() => table.get(herald.id)?.status === 'sent', 'the new-conversation message to settle')
  equal(host.state.createCalls.length, createsBefore + 1, 'one conversation is created')
  equal(host.state.createCalls.at(-1), { workspaceId: 'ws-a' }, 'the named workspace wins and cwd is not sent with it')
  const heraldSession = stored(host, herald.id).sessionId
  ok(typeof heraldSession === 'string', 'the created session id is stored on the record')
  equal(host.prompts.at(-1).sessionId, heraldSession, 'the message is prompted into the new conversation')
  equal(host.prompts.at(-1).requestId, 'dsm-' + herald.id, 'the delivery keeps its request id')

  // 24. A crash after session creation reuses the conversation.
  const crashedNew = await schedule(host, { text: 'crash after create' })
  const crashedNewBefore = stored(host, crashedNew.id)
  await body(updateRoute, {
    body: { id: crashedNew.id, expectedUpdatedAt: crashedNewBefore.updatedAt, target: { kind: 'new', cwd: 'C:/work/a' } },
  })
  await makeDue(host, crashedNew.id)
  host.state.promptError = new Error('the agent refused the new conversation')
  const createsCrash = host.state.createCalls.length
  await fireWhenArmed(host)
  await until(() => table.get(crashedNew.id)?.status === 'failed', 'the failed new-conversation delivery')
  equal(host.state.createCalls.length, createsCrash + 1, 'the conversation was created once')
  const persisted = stored(host, crashedNew.id).sessionId
  ok(typeof persisted === 'string', 'the session id is durable before the prompt')
  ok(String(stored(host, crashedNew.id).error).includes('refused'), 'the readable reason is stored')
  const retriedNew = await body(created('/retry'), { body: { id: crashedNew.id } })
  equal(retriedNew.ok, true, 'the failed new-conversation record can be retried')
  await until(() => table.get(crashedNew.id)?.status === 'sent', 'the retried new-conversation delivery')
  equal(host.state.createCalls.length, createsCrash + 1, 'the retry reuses the conversation instead of creating another')
  equal(host.prompts.at(-1).sessionId, persisted, 'the retry prompts the stored conversation')
  equal(host.prompts.at(-1).requestId, 'dsm-' + crashedNew.id, 'the retry keeps one request id')

  // 25. A record left between creation and prompt is finished, not recreated.
  const halfDone = await schedule(host, { text: 'half done' })
  await table.put(halfDone.id, {
    ...stored(host, halfDone.id),
    target: { kind: 'new', cwd: 'C:/work/a' },
    sessionId: 'session-already-created',
    status: 'sending',
    dueAt: new Date(Date.now() - 1000).toISOString(),
  })
  const createsHalf = host.state.createCalls.length
  await fireWhenArmed(host)
  await until(() => table.get(halfDone.id)?.status === 'sent', 'the half-delivered record to settle')
  equal(host.state.createCalls.length, createsHalf, 'a stored session id is never created again')
  equal(host.prompts.at(-1).sessionId, 'session-already-created', 'the stored conversation receives the message')

  // 26. An archived or vanished destination fails with a reason instead of throwing.
  const archivedTarget = await schedule(host, { text: 'archived target' })
  await makeDue(host, archivedTarget.id, { target: { kind: 'session', sessionId: ARCHIVED[0] } })
  await fireWhenArmed(host)
  await until(() => table.get(archivedTarget.id)?.status === 'failed', 'the archived target to fail')
  ok(String(stored(host, archivedTarget.id).error).includes('archived'), 'an archived conversation is reported')
  equal(host.prompts.filter(item => item.sessionId === ARCHIVED[0]).length, 0, 'nothing is prompted to an archived conversation')

  const goneWorkspace = await schedule(host, { text: 'gone workspace' })
  await table.put(goneWorkspace.id, {
    ...stored(host, goneWorkspace.id),
    target: { kind: 'new', cwd: 'C:/gone', workspaceId: 'ws-gone' },
    sessionId: undefined,
  })
  await makeDue(host, goneWorkspace.id)
  const createsGone = host.state.createCalls.length
  await fireWhenArmed(host)
  await until(() => table.get(goneWorkspace.id)?.status === 'failed', 'the vanished workspace to fail')
  ok(String(stored(host, goneWorkspace.id).error).includes('workspace'), 'a vanished workspace is reported')
  equal(host.state.createCalls.length, createsGone, 'no conversation is created for a vanished workspace')

  // 27. A record stored by v1 opens, lists and delivers after the upgrade.
  const legacyId = 'legacy-record-1'
  const legacyIso = new Date(Date.now() - 60_000).toISOString()
  tableOf(host).putRaw(legacyId, {
    id: legacyId,
    sessionId: 'session-a',
    dueAt: new Date(Date.now() - 1000).toISOString(),
    timeZone: 'Asia/Hong_Kong',
    text: 'from v1',
    images: [],
    files: [],
    createdAt: legacyIso,
    updatedAt: legacyIso,
    status: 'pending',
  })
  const legacyRead = stored(host, legacyId)
  equal(legacyRead.target, { kind: 'session', sessionId: 'session-a' }, 'a v1 record is migrated to a session target')
  equal(legacyRead.sessionId, 'session-a', 'the migrated record still names its conversation')
  const legacyStrip = await body(created('/list'), { query: '?sessionId=session-a' })
  ok(legacyStrip.value.items.some(item => item.id === legacyId), 'a v1 record joins the strip')
  const legacyGet = await body(created('/get'), { query: '?id=' + legacyId })
  equal(legacyGet.value.message.id, legacyId, 'a v1 record is readable through /get')
  await fireWhenArmed(host)
  await until(() => table.get(legacyId)?.status === 'sent', 'the v1 record to be delivered')
  equal(host.prompts.at(-1).requestId, 'dsm-' + legacyId, 'a v1 record delivers with the same request id')
  equal(host.prompts.at(-1).content, [{ type: 'text', text: 'from v1' }], 'a v1 record delivers its text')
  equal(stored(host, legacyId).target, { kind: 'session', sessionId: 'session-a' }, 'the migrated record is written back as v2')

  // 30. Two messages to one conversation at the same instant: both are accepted,
  // in due order, each with its own request id.
  const twinDue = new Date(Date.now() + 120_000).toISOString()
  const twinA = await schedule(host, { text: 'twin a', dueAt: twinDue })
  const twinB = await schedule(host, { text: 'twin b', dueAt: twinDue })
  equal(twinA.created.ok, true, 'the first of two simultaneous messages is accepted')
  equal(twinB.created.ok, true, 'the second one is accepted too')
  equal(twinA.created.value.message.status, 'pending', 'the second one is not blocked by the first')
  await makeDue(host, twinA.id)
  await makeDue(host, twinB.id)
  const twinsFrom = host.prompts.length
  await fireWhenArmed(host)
  await until(() => table.get(twinA.id)?.status === 'sent' && table.get(twinB.id)?.status === 'sent',
    'both simultaneous messages to settle')
  const twins = host.prompts.slice(twinsFrom)
  equal(twins.length, 2, 'two queue prompts are delivered')
  equal(twins.every(item => item.mode === 'queue'), true, 'both queue behind the conversation')
  equal(new Set(twins.map(item => item.requestId)).size, 2, 'each delivery has its own request id')
  equal(twins.map(item => item.content[0].text), ['twin a', 'twin b'], 'ties keep insertion order')

  // 31. Exactly once: a settled record refuses every delivery route.
  const settledFrom = host.prompts.length
  equal((await body(created('/retry'), { body: { id: twinA.id } })).error?.code, 'not-pending',
    'a delivered record cannot be retried')
  equal((await body(created('/send-now'), { body: { id: twinA.id } })).error?.code, 'not-pending',
    'a delivered record cannot be sent again')
  equal(host.prompts.length, settledFrom, 'no second prompt is issued')
  equal(host.prompts.filter(item => item.requestId === 'dsm-' + twinA.id).length, 1, 'one record is prompted once')

  // 32. A running turn is neither waited on nor mistaken for a state change.
  host.state.summaries = [{ sessionId: 'session-a', updatedAt: Date.now(), running: true, blank: false }]
  const busyOne = await schedule(host, { text: 'while busy' })
  await makeDue(host, busyOne.id)
  const busyFrom = host.prompts.length
  await fireWhenArmed(host)
  await until(() => table.get(busyOne.id)?.status === 'sent', 'the message queued behind a running turn to settle')
  equal(host.prompts.length, busyFrom + 1, 'it is delivered instead of being held back')
  equal(host.prompts.at(-1).mode, 'queue', 'delivery queues behind the running turn')
  equal(stored(host, busyOne.id).status, 'sent', 'the record reports acceptance, not a running state')
  ok(!['running', 'started', 'completed'].includes(stored(host, busyOne.id).status), 'no invented status is written')
  const runningTargets = await body(created('/targets'), {})
  equal(runningTargets.value.workspaces.find(item => item.id === 'ws-a').sessions[0].running, true,
    'the running flag the UI shows comes from the Session summary')
  host.state.summaries = []

  // 33. Create can address a new conversation without opening it.
  const newTargetDue = new Date(Date.now() + 120_000).toISOString()
  const createsAtCreate = host.state.createCalls.length
  const born = await body(created('/create'), {
    body: {
      target: { kind: 'new', cwd: 'C:/work/a', workspaceId: 'ws-a' },
      dueAt: newTargetDue,
      timeZone: 'Asia/Hong_Kong',
      text: 'open later',
    },
  })
  equal(born.ok, true, 'a create addressed to a new conversation is accepted')
  equal(born.value.kind, 'once', 'it is a one-shot record')
  equal(born.value.message.target.kind, 'new', 'the stored destination is a new conversation')
  equal(born.value.message.sessionId, undefined, 'no conversation exists yet')
  equal(host.state.createCalls.length, createsAtCreate, 'creating a record opens no conversation')
  const bornId = born.value.message.id
  await makeDue(host, bornId)
  await fireWhenArmed(host)
  await until(() => table.get(bornId)?.status === 'sent', 'the new-conversation message to settle')
  equal(host.state.createCalls.length, createsAtCreate + 1, 'delivery opens exactly one conversation')
  equal(host.state.createCalls.at(-1), { workspaceId: 'ws-a' }, 'the named workspace travels alone')
  const bornSession = stored(host, bornId).sessionId
  ok(typeof bornSession === 'string', 'the opened conversation is stored on the record')
  equal(host.prompts.at(-1).sessionId, bornSession, 'the message lands in the conversation it opened')
  equal(host.prompts.at(-1).requestId, 'dsm-' + bornId, 'the request id still comes from the record')
  await table.put(bornId, { ...stored(host, bornId), status: 'failed', error: 'the turn refused it' })
  await body(created('/retry'), { body: { id: bornId } })
  await until(() => table.get(bornId)?.status === 'sent', 'the retried new-conversation delivery')
  equal(host.state.createCalls.length, createsAtCreate + 1, 'the retry reuses the conversation')

  // 33b. A new-conversation create carries a staged file by naming its uploader.
  const sourceReceipt = host.stageFile('carried.txt', 'carried-bytes', 'session-a')
  const carryDue = new Date(Date.now() + 120_000).toISOString()
  const carried = await body(created('/create'), {
    body: {
      target: { kind: 'new', cwd: 'C:/work/a', workspaceId: 'ws-a' },
      sourceSessionId: 'session-a',
      dueAt: carryDue,
      timeZone: 'Asia/Hong_Kong',
      text: 'carry this',
      fileReceipts: [sourceReceipt],
    },
  })
  equal(carried.ok, true, 'a new conversation may take a staged file')
  equal(carried.value.kind, 'once', 'it is a one-shot record')
  equal(carried.value.message.target.kind, 'new', 'the stored destination stays a new conversation')
  equal(carried.value.message.sessionId, undefined, 'the uploader is not stored as the destination')
  equal(carried.value.message.fileCount, 1, 'the durable file ref is counted')
  equal(carried.value.message.files[0].name, 'carried.txt', 'the ref keeps its name')
  equal(host.state.resolveCalls.at(-1), { sessionId: 'session-a', receiptId: sourceReceipt },
    'the receipt is resolved with the agent of sourceSessionId')
  const carriedId = carried.value.message.id
  equal(stored(host, carriedId).files.length, 1, 'the record stores one file ref')
  equal(stored(host, carriedId).sessionId, undefined, 'the record still owns no session')

  const createsCarried = host.state.createCalls.length
  const uploadsCarried = host.uploads.length
  await makeDue(host, carriedId)
  await fireWhenArmed(host)
  await until(() => table.get(carriedId)?.status === 'sent', 'the carried-file message to settle')
  equal(host.state.createCalls.length, createsCarried + 1, 'delivery opens exactly one conversation')
  const carriedSession = stored(host, carriedId).sessionId
  ok(typeof carriedSession === 'string', 'the opened conversation is stored on the record')
  equal(host.uploads.length, uploadsCarried + 1, 'the stored file is uploaded once')
  equal(host.uploads.at(-1).sessionId, carriedSession, 'uploadStream targets the conversation it opened')
  const carriedContent = host.prompts.at(-1).content
  equal(carriedContent.length, 2, 'the prompt carries the text and the file')
  equal(carriedContent[0], { type: 'text', text: 'carry this' }, 'the text arrives first')
  equal(carriedContent[1].type, 'file', 'the fresh receipt is a file part')
  equal(carriedContent[1].receiptId, host.uploads.at(-1).receiptId, 'the part cites the receipt uploaded for this conversation')
  ok(carriedContent[1].receiptId !== sourceReceipt, 'the browser receipt is not reused')

  const unknownSource = await body(created('/create'), {
    body: {
      target: { kind: 'new', cwd: 'C:/work/a' },
      sourceSessionId: 'missing-session',
      dueAt: carryDue,
      timeZone: 'UTC',
      text: 'x',
      fileReceipts: [host.stageFile('ghost.txt', 'x', 'missing-session')],
    },
  })
  equal(unknownSource.error?.code, 'unknown-session', 'a source conversation that cannot be resolved is refused')
  const bogusReceipt = await body(created('/create'), {
    body: {
      target: { kind: 'new', cwd: 'C:/work/a' },
      sourceSessionId: 'session-a',
      dueAt: carryDue,
      timeZone: 'UTC',
      text: 'x',
      fileReceipts: ['nope'],
    },
  })
  equal(bogusReceipt.error?.code, 'unknown-receipt', 'a receipt the Host never staged is refused')
  const foreignReceipt = host.stageFile('foreign.txt', 'x', 'session-b')
  const foreign = await body(created('/create'), {
    body: {
      target: { kind: 'new', cwd: 'C:/work/a' },
      sourceSessionId: 'session-a',
      dueAt: carryDue,
      timeZone: 'UTC',
      text: 'x',
      fileReceipts: [foreignReceipt],
    },
  })
  equal(foreign.error?.code, 'unknown-receipt', 'a receipt uploaded in another conversation is refused')

  const imageOnlyNew = await body(created('/create'), {
    body: {
      target: { kind: 'new', cwd: 'C:/work/a' },
      dueAt: carryDue,
      timeZone: 'UTC',
      text: 'x',
      images: [{ mediaType: 'image/png', data: imageBase64 }],
    },
  })
  equal(imageOnlyNew.ok, true, 'an image-only new-conversation draft needs no sourceSessionId')
  equal(imageOnlyNew.value.message.imageCount, 1, 'the image is stored on the new-conversation record')

  const resolvesBefore = host.state.resolveAgentCalls.length
  const vacantSource = await body(created('/create'), {
    body: {
      target: { kind: 'new', cwd: 'C:/work/a' },
      sourceSessionId: 'session-a',
      dueAt: carryDue,
      timeZone: 'UTC',
      text: 'x',
    },
  })
  equal(vacantSource.ok, true, 'sourceSessionId without file receipts is accepted')
  equal(host.state.resolveAgentCalls.length, resolvesBefore, 'and resolves no agent')
  equal(vacantSource.value.message.fileCount, 0, 'no file ref is invented')

  // 33c. The editor adds a file to a new-conversation record, moves it there and
  // back, and delivery still carries the file into the conversation it opens.
  const editorBorn = await body(created('/create'), {
    body: {
      target: { kind: 'new', cwd: 'C:/work/a', workspaceId: 'ws-a' },
      dueAt: carryDue,
      timeZone: 'Asia/Hong_Kong',
      text: 'editor carry',
    },
  })
  const editorId = editorBorn.value.message.id
  const editorUpload = await body(uploadRoute, { raw: Buffer.from('editor-bytes'), query: '?name=' + encodeURIComponent('editor.pdf') })
  const editorAdded = await body(updateRoute, {
    body: { id: editorId, expectedUpdatedAt: stored(host, editorId).updatedAt, addFileIds: [editorUpload.value.fileId] },
  })
  equal(editorAdded.ok, true, 'a new-conversation record accepts a file in the editor')
  equal(editorAdded.value.message.target.kind, 'new', 'adding a file does not change the destination')
  equal(editorAdded.value.message.files.length, 1, 'the file ref joins the record')
  equal(editorAdded.value.message.sessionId, undefined, 'the record still owns no session')
  const movedToSession = await body(updateRoute, {
    body: {
      id: editorId,
      expectedUpdatedAt: editorAdded.value.message.updatedAt,
      target: { kind: 'session', sessionId: 'session-a' },
    },
  })
  equal(movedToSession.value.message.target, { kind: 'session', sessionId: 'session-a' }, 'the record moves to a conversation')
  equal(movedToSession.value.message.files.length, 1, 'the file survives the move')
  const movedBack = await body(updateRoute, {
    body: {
      id: editorId,
      expectedUpdatedAt: movedToSession.value.message.updatedAt,
      target: { kind: 'new', cwd: 'C:/work/a', workspaceId: 'ws-a' },
    },
  })
  equal(movedBack.value.message.target.kind, 'new', 'the record moves back to a new conversation')
  equal(movedBack.value.message.sessionId, undefined, 'the session id is dropped with the target')
  equal(movedBack.value.message.files.length, 1, 'the file survives the move back')
  await makeDue(host, editorId)
  const createsEditor = host.state.createCalls.length
  await fireWhenArmed(host)
  await until(() => table.get(editorId)?.status === 'sent', 'the editor-carried file to settle')
  equal(host.state.createCalls.length, createsEditor + 1, 'delivery opens one conversation')
  const editorSession = stored(host, editorId).sessionId
  equal(host.uploads.at(-1).sessionId, editorSession, 'the editor file is uploaded into the opened conversation')
  equal(host.prompts.at(-1).content.at(-1).type, 'file', 'the moved file still reaches the prompt')

  // 34. A create body names one destination, and a dead one fails at create time.
  const soon = new Date(Date.now() + 120_000).toISOString()
  const bothDestinations = await body(created('/create'), {
    body: { sessionId: 'session-a', target: { kind: 'session', sessionId: 'session-a' }, dueAt: soon, timeZone: 'UTC', text: 'x' },
  })
  equal(bothDestinations.error?.code, 'invalid-request', 'a body carrying both destinations is refused')
  const noDestination = await body(created('/create'), { body: { dueAt: soon, timeZone: 'UTC', text: 'x' } })
  equal(noDestination.error?.code, 'invalid-session', 'a body carrying neither is refused')
  const relativeNew = await body(created('/create'), {
    body: { target: { kind: 'new', cwd: 'relative/path' }, dueAt: soon, timeZone: 'UTC', text: 'x' },
  })
  equal(relativeNew.error?.code, 'invalid-target', 'a new conversation needs an absolute cwd')
  const deadWorkspace = await body(created('/create'), {
    body: { target: { kind: 'new', cwd: 'C:/gone', workspaceId: 'ws-gone' }, dueAt: soon, timeZone: 'UTC', text: 'x' },
  })
  equal(deadWorkspace.error?.code, 'unknown-workspace', 'a vanished workspace fails at create time, not at delivery')
  const receiptForNew = await body(created('/create'), {
    body: {
      target: { kind: 'new', cwd: 'C:/work/a' },
      dueAt: soon,
      timeZone: 'UTC',
      text: 'x',
      fileReceipts: [host.stageFile('late.txt', 'bytes')],
    },
  })
  equal(receiptForNew.error?.code, 'invalid-request',
    'a new conversation with attached files needs the conversation that uploaded them')
  const repeatNew = await body(created('/create'), {
    body: { target: { kind: 'new', cwd: 'C:/work/a' }, repeat: 'daily', dueAt: soon, timeZone: 'UTC', text: 'x' },
  })
  equal(repeatNew.error?.code, 'repeat-with-new-conversation', 'a repeating task needs an existing conversation')

  // 28. Without the Automation service, Repeat is refused instead of crashing.
  const soloHost = createHost({ withSchedule: false })
  apply(soloHost.ctx)
  await until(() => soloHost.storageDomain.opened.length > 0, 'the second Host domain to open')
  const noSchedule = await body(routeOf(soloHost.routes, PREFIX + '/create'), {
    body: { sessionId: 'session-a', dueAt: new Date(Date.now() + 120_000).toISOString(), timeZone: 'UTC', text: 'x', repeat: 'daily' },
  })
  equal(noSchedule.error?.code, 'repeat-unavailable', 'Repeat reports the missing service')
  const soloOnce = await body(routeOf(soloHost.routes, PREFIX + '/create'), {
    body: { sessionId: 'session-a', dueAt: new Date(Date.now() + 120_000).toISOString(), timeZone: 'UTC', text: 'still works' },
  })
  equal(soloOnce.value.kind, 'once', 'a one-shot still works without the Automation service')
  const soloRepeating = await body(routeOf(soloHost.routes, PREFIX + '/repeating'), {})
  equal(soloRepeating.ok, true, '/repeating answers without the Automation service')
  equal(soloRepeating.value, { available: false, items: [] }, 'a missing Automation service reports unavailability')

  // 29. Without a workspace registry the target list degrades instead of failing.
  const registrylessHost = createHost({ withRegistry: false })
  apply(registrylessHost.ctx)
  await until(() => registrylessHost.storageDomain.opened.length > 0, 'the third Host domain to open')
  const noTargets = await body(routeOf(registrylessHost.routes, PREFIX + '/targets'), {})
  equal(noTargets.ok, true, '/targets still answers without a registry')
  equal(noTargets.value.workspaces, [], '/targets names no workspace without a registry')
  equal(noTargets.value.registryAvailable, false, 'a missing registry is explicitly unavailable, not truthfully empty')
  const noTargetsWithHint = await body(routeOf(registrylessHost.routes, PREFIX + '/targets'), { query: '?sessionId=session-a' })
  equal(noTargetsWithHint.value.sessionResolution, 'unavailable', 'a targeted lookup without a registry cannot pretend to resolve')
  const noLabels = await schedule(registrylessHost, { text: 'no registry' })
  equal(noLabels.created.ok, true, 'a message can still be scheduled without a registry')

  // 29a. A throwing registry and a genuinely empty registry are distinguishable.
  const failingRegistryHost = createHost()
  apply(failingRegistryHost.ctx)
  await until(() => failingRegistryHost.storageDomain.opened.length > 0, 'the registry-failure Host domain to open')
  failingRegistryHost.state.registryListError = new Error('registry read exploded')
  const failedRegistryTargets = await body(routeOf(failingRegistryHost.routes, PREFIX + '/targets'), { query: '?sessionId=session-a' })
  equal(failedRegistryTargets.ok, true, '/targets keeps its envelope when the registry throws')
  equal(failedRegistryTargets.value.workspaces, [], 'the failed listing is empty')
  equal(failedRegistryTargets.value.registryAvailable, false, 'the failed listing is marked unavailable')
  equal(failedRegistryTargets.value.sessionResolution, 'unavailable', 'the failed listing cannot resolve a session')
  ok(failingRegistryHost.log.some(([level, text]) => level === 'warn' && text.includes('reading workspaces failed')),
    'the registry failure is logged as a warning')
  const recoveredRegistryTargets = await body(routeOf(failingRegistryHost.routes, PREFIX + '/targets'), {})
  equal(recoveredRegistryTargets.value.registryAvailable, true, 'a later successful read reports the registry available again')

  const emptyRegistryHost = createHost({ workspaces: [] })
  apply(emptyRegistryHost.ctx)
  await until(() => emptyRegistryHost.storageDomain.opened.length > 0, 'the empty-registry Host domain to open')
  const emptyRegistryTargets = await body(routeOf(emptyRegistryHost.routes, PREFIX + '/targets'), {})
  equal(emptyRegistryTargets.value.workspaces, [], 'an empty registry lists no workspaces')
  equal(emptyRegistryTargets.value.registryAvailable, true, 'an empty healthy registry is distinguishable from a failure')

  // 29b. A targeted lookup may surface a live/stored session missing from filtered membership.
  const resolverWorkspaces = [
    { id: 'ws-a', path: 'C:/work/a', title: 'Workspace A', sessionIds: ['session-a'] },
    { id: 'ws-b', path: 'C:/work/b', title: 'Workspace B', sessionIds: ['session-b'] },
    { id: 'ws-c', path: 'C:/work/c', title: 'Workspace C', sessionIds: ['session-c'] },
  ]
  const resolverHost = createHost({ workspaces: resolverWorkspaces, archived: ['session-archived'] })
  apply(resolverHost.ctx)
  await until(() => resolverHost.storageDomain.opened.length > 0, 'the resolver Host domain to open')
  const resolverRoute = routeOf(resolverHost.routes, PREFIX + '/targets')
  resolverHost.state.summaries = [
    { sessionId: 'session-new', title: 'Fresh new conversation', updatedAt: 9000, running: true, blank: false },
  ]
  resolverHost.state.liveSessions.set('session-new', { header: { id: 'session-new', cwd: 'C:/work/a' } })
  const plainResolverTargets = await body(resolverRoute, {})
  equal(plainResolverTargets.value.workspaces.find(item => item.id === 'ws-a').sessions.map(item => item.id),
    ['session-a'], 'a plain /targets request keeps its existing membership answer')
  const resolvedTargets = await body(resolverRoute, { query: '?sessionId=session-new' })
  equal(resolvedTargets.value.sessionResolution, 'resolved', 'a live header cwd resolves the missing session to a real workspace')
  const resolvedA = resolvedTargets.value.workspaces.find(item => item.id === 'ws-a')
  equal(resolvedA.sessions.map(item => item.id), ['session-new', 'session-a'],
    'the verified session is added to its owning workspace and sorted newest first')
  equal(resolvedA.sessions[0].title, 'Fresh new conversation', 'the resolver joins the existing summary fields')
  equal(resolvedA.sessions[0].running, true, 'the resolver keeps the running flag')
  equal(resolvedA.sessions[0].blank, false, 'the resolver keeps the blank flag')
  equal(resolvedA.sessions[0].updatedAt, 9000, 'the resolver keeps the activity instant')
  equal(resolvedA.sessions[0].label, 'Fresh new conversation', 'the row carries the same label/title pair as listed rows')
  const stillPlain = await body(resolverRoute, {})
  equal(stillPlain.value.workspaces.find(item => item.id === 'ws-a').sessions.map(item => item.id), ['session-a'],
    'resolution never mutates durable or registry membership')

  const listedTargets = await body(resolverRoute, { query: '?sessionId=session-b' })
  equal(listedTargets.value.sessionResolution, 'listed', 'a session already in the list is reported as listed')
  equal(listedTargets.value.workspaces.find(item => item.id === 'ws-b').sessions.map(item => item.id), ['session-b'],
    'an already-listed session is never duplicated')

  const unknownTargets = await body(resolverRoute, { query: '?sessionId=session-unknown' })
  equal(unknownTargets.value.sessionResolution, 'not-found', 'an unknown session fails closed')
  ok(unknownTargets.value.workspaces.every(item => item.sessions.every(session => session.id !== 'session-unknown')),
    'an unknown session is never attached to a workspace')

  resolverHost.state.liveSessions.set('session-archived', { header: { id: 'session-archived', cwd: 'C:/work/a' } })
  const archivedTargets = await body(resolverRoute, { query: '?sessionId=session-archived' })
  equal(archivedTargets.value.sessionResolution, 'archived', 'an archived session fails closed even when it has a cwd')
  ok(archivedTargets.value.workspaces.every(item => item.sessions.every(session => session.id !== 'session-archived')),
    'an archived session is never added')

  resolverWorkspaces.push({ id: 'ws-a-alias', path: 'C:/work/a', title: 'Duplicate path', sessionIds: [] })
  resolverHost.state.liveSessions.set('session-ambiguous', { header: { id: 'session-ambiguous', cwd: 'C:/work/a' } })
  const ambiguousTargets = await body(resolverRoute, { query: '?sessionId=session-ambiguous' })
  equal(ambiguousTargets.value.sessionResolution, 'ambiguous', 'two workspaces with the same path fail closed')
  ok(ambiguousTargets.value.workspaces.every(item => item.sessions.every(session => session.id !== 'session-ambiguous')),
    'an ambiguous session is not guessed into either workspace')
  resolverWorkspaces.pop()

  resolverHost.state.storedHeaders = [{ header: { id: 'session-stored', cwd: 'C:\\work\\c' } }]
  const storedTargets = await body(resolverRoute, { query: '?sessionId=session-stored' })
  equal(storedTargets.value.sessionResolution, 'resolved', 'a stored header is the fallback for a conversation that is not live')
  ok(storedTargets.value.workspaces.find(item => item.id === 'ws-c').sessions.some(session => session.id === 'session-stored'),
    'the stored conversation resolves to its cwd workspace')

  const noLookupHost = createHost({ withSessions: false, withPersistence: false })
  apply(noLookupHost.ctx)
  await until(() => noLookupHost.storageDomain.opened.length > 0, 'the no-session-lookup Host domain to open')
  const unavailableResolve = await body(routeOf(noLookupHost.routes, PREFIX + '/targets'), { query: '?sessionId=session-unlisted' })
  equal(unavailableResolve.value.sessionResolution, 'unavailable', 'missing live and stored lookup services are distinguishable from unknown')
  ok(unavailableResolve.value.workspaces.every(item => item.sessions.every(session => session.id !== 'session-unlisted')),
    'unavailable lookup services never fabricate membership')

  // 30. /clear-history drops finished entries and nothing else.
  const clearHost = createHost()
  apply(clearHost.ctx)
  await until(() => clearHost.storageDomain.opened.length > 0, 'the clear-history Host domain to open')
  const clearTable = tableOf(clearHost)
  const clearRoute = routeOf(clearHost.routes, PREFIX + '/clear-history')
  const clearSettled = await schedule(clearHost, { text: 'settled' })
  const clearDropped = await schedule(clearHost, { text: 'dropped' })
  const clearWaiting = await schedule(clearHost, { text: 'waiting' })
  const clearFailed = await schedule(clearHost, { text: 'failed' })
  const clearCrashed = await schedule(clearHost, { text: 'crashed' })
  const waitingBefore = clearTable.get(clearWaiting.id)
  await clearTable.put(clearSettled.id, { ...clearTable.get(clearSettled.id), status: 'sent', sentAt: new Date().toISOString() })
  await clearTable.put(clearDropped.id, { ...clearTable.get(clearDropped.id), status: 'cancelled' })
  await clearTable.put(clearFailed.id, { ...clearTable.get(clearFailed.id), status: 'failed', error: 'delivery failed' })
  await clearTable.put(clearCrashed.id, { ...clearTable.get(clearCrashed.id), status: 'sending' })

  const clearListRoute = routeOf(clearHost.routes, PREFIX + '/list-all')
  const beforeClear = await body(clearListRoute, { query: '?scope=all' })
  equal(beforeClear.value.finished, 2, '/list-all counts exactly what Clear history would delete')
  ok(beforeClear.value.items.length >= 2, 'the finished rows are also listed inside the 24 h window')
  equal((await body(clearRoute, { query: '?scope=nope', body: {} })).error?.code, 'invalid-request',
    'an unknown scope is refused by /clear-history')
  equal((await body(clearRoute, { query: '?scope=workspace&workspaceId=ws-missing', body: {} })).value,
    { removed: 0 }, 'a scope with no finished entry removes nothing')
  equal(clearTable.size, 5, 'a refused or empty clear writes nothing')

  const cleared = await body(clearRoute, { body: {} })
  equal(cleared.ok, true, '/clear-history answers an envelope')
  equal(cleared.value, { removed: 2 }, 'only the settled entries are removed')
  equal(clearTable.get(clearSettled.id), undefined, 'an accepted entry is deleted from the list')
  equal(clearTable.get(clearDropped.id), undefined, 'a cancelled entry is deleted from the list')
  equal(clearTable.get(clearWaiting.id).status, 'pending', 'a waiting message survives untouched')
  equal(clearTable.get(clearWaiting.id).dueAt, waitingBefore.dueAt, 'a waiting message keeps its instant')
  equal(clearTable.get(clearFailed.id).status, 'failed', 'a failed message stays for Retry')
  equal(clearTable.get(clearCrashed.id).status, 'sending', 'a crash-left sending record stays unresolved')
  const clearedAgain = await body(clearRoute, { body: {} })
  equal(clearedAgain.value, { removed: 0 }, 'a second clear removes nothing')
  equal(clearTable.size, 3, 'only the three unfinished records remain in the store')
  const afterClear = await body(clearListRoute, { query: '?scope=all' })
  equal(afterClear.value.finished, 0, 'the tab stops offering Clear history once nothing is finished')
  equal(afterClear.value.items.length, 3, 'the list still shows the three unfinished rows')
  equal((await body(clearRoute, { query: '?scope=workspace&workspaceId=ws-a', body: {} })).value,
    { removed: 0 }, 'a workspace scope answers with that scope count')

  // 31. The six behaviours a user checks by hand before a release.
  const checkHost = createHost()
  apply(checkHost.ctx)
  await until(() => checkHost.storageDomain.opened.length > 0, 'the checklist Host domain to open')
  const checkTable = tableOf(checkHost)
  const checkRoute = (path) => routeOf(checkHost.routes, PREFIX + path)
  const listAllIn = async (query) => (await body(checkRoute('/list-all'), { query })).value
  const clearIn = async (query) => (await body(checkRoute('/clear-history'), { query, body: {} })).value

  // 31a. All scope: the accepted/cancelled rows leave, the waiting and failed ones stay.
  const clSentA = await schedule(checkHost, { text: 'accepted in A' })
  const clSentB = await schedule(checkHost, { text: 'accepted in B', sessionId: 'session-c' })
  const clWaiting = await schedule(checkHost, { text: 'still waiting' })
  const clFailing = await schedule(checkHost, { text: 'fails once', duePast: true })
  const clDoomed = await schedule(checkHost, { text: 'cancelled before clearing' })
  checkHost.state.promptError = Object.assign(new Error('the agent refused'), { code: 'session/refused' })
  await fireWhenArmed(checkHost)
  await until(() => checkTable.get(clFailing.id)?.status === 'failed', 'the checklist failure to be stored')
  await body(checkRoute('/cancel'), { body: { id: clDoomed.id } })
  await body(checkRoute('/send-now'), { body: { id: clSentA.id } })
  await body(checkRoute('/send-now'), { body: { id: clSentB.id } })
  const waitingDueAt = checkTable.get(clWaiting.id).dueAt
  const promptsBeforeClear = checkHost.prompts.length

  const clBefore = await listAllIn('?scope=all')
  equal(clBefore.finished, 3, 'two accepted rows and one cancelled row are offered')
  ok(clBefore.items.some(row => row.status === 'cancelled'), 'the cancelled row is listed before the clear')
  const clCleared = await clearIn('?scope=all')
  equal(clCleared, { removed: 3 }, 'All scope removes exactly the finished rows')
  const clAfter = await listAllIn('?scope=all')
  equal(clAfter.finished, 0, 'nothing finished is left to offer')
  equal(clAfter.items.filter(row => row.status === 'sent' || row.status === 'cancelled'), [],
    'no accepted or cancelled row is left in the list')
  ok(!clAfter.items.some(row => row.id === clDoomed.id), 'a cancelled row leaves the list on clear')
  equal(checkTable.get(clWaiting.id).status, 'pending', 'the waiting record survives the clear')
  equal(checkTable.get(clWaiting.id).dueAt, waitingDueAt, 'the waiting record keeps its instant')
  equal(checkTable.get(clFailing.id).status, 'failed', 'the failed record survives the clear')
  equal(checkHost.prompts.length, promptsBeforeClear, 'clearing history never re-opens a conversation')

  // 31b. The waiting record still fires at its instant, and the offer comes back.
  await makeDue(checkHost, clWaiting.id)
  await fireWhenArmed(checkHost)
  await until(() => checkTable.get(clWaiting.id)?.status === 'sent', 'the waiting record to fire after a clear')
  equal(checkHost.prompts.at(-1).requestId, 'dsm-' + clWaiting.id, 'the delivery is the waiting record')
  const clBack = await listAllIn('?scope=all')
  equal(clBack.finished, 1, 'a settled delivery offers Clear history again')
  await clearIn('?scope=all')

  // 31c. This workspace: only that workspace's finished rows go.
  const clWsA = await schedule(checkHost, { text: 'accepted in workspace A' })
  const clWsB = await schedule(checkHost, { text: 'accepted in workspace B', sessionId: 'session-c' })
  await body(checkRoute('/send-now'), { body: { id: clWsA.id } })
  await body(checkRoute('/send-now'), { body: { id: clWsB.id } })
  equal((await body(checkRoute('/list-all'), { query: '?scope=workspace&workspaceId=ws-a' })).value.finished, 1,
    'workspace A offers its own finished row')
  equal(await clearIn('?scope=workspace&workspaceId=ws-a'), { removed: 1 },
    'the workspace scope removes only its own finished row')
  equal(checkTable.get(clWsA.id), undefined, 'the workspace A row is deleted')
  ok(checkTable.get(clWsB.id) !== undefined, 'the workspace B row is untouched')
  equal((await body(checkRoute('/list-all'), { query: '?scope=workspace&workspaceId=ws-b' })).value.finished, 1,
    'workspace B still offers its row')
  equal((await listAllIn('?scope=all')).finished, 1, 'All scope counts only the untouched row')
  await clearIn('?scope=all')

  // 31d. A failed record keeps its Retry, and Retry still settles it.
  equal(checkTable.get(clFailing.id).status, 'failed', 'the failed record is still failed after a clear')
  const clRetried = await body(checkRoute('/retry'), { body: { id: clFailing.id } })
  equal(clRetried.ok, true, 'a failed record still retries after a clear')
  await until(() => checkTable.get(clFailing.id)?.status === 'sent', 'the retry to settle')
  equal((await listAllIn('?scope=all')).finished, 1, 'the retried delivery is offered for clearing')
  await clearIn('?scope=all')

  // 31e. Repeating tasks are another service; clearing never reads or writes them.
  checkHost.state.scheduleListValue = {
    items: [
      { id: 'schedule-1', title: 'daily standup', targetSessionId: 'session-a', rrule: 'FREQ=DAILY' },
      { id: 'schedule-2', title: 'weekly review', targetSessionId: 'session-a', rrule: 'FREQ=WEEKLY' },
    ],
    shown: 2, total: 2, limit: 100, offset: 0,
  }
  const listCallsBefore = checkHost.state.scheduleListCalls.length
  const tasksBefore = checkHost.state.scheduleTasks.length
  const clSortBefore = await body(checkRoute('/repeating'), {})
  const clRepeatSettled = await schedule(checkHost, { text: 'accepted next to a repeat' })
  await body(checkRoute('/send-now'), { body: { id: clRepeatSettled.id } })
  equal(await clearIn('?scope=all'), { removed: 1 }, 'clearing works with repeating tasks present')
  const clSortAfter = await body(checkRoute('/repeating'), {})
  equal(clSortAfter.value, clSortBefore.value, 'the repeating list is unchanged by clearing')
  equal(checkHost.state.scheduleTasks.length, tasksBefore, 'clearing creates or removes no Automation task')
  equal(checkHost.state.scheduleListCalls.length, listCallsBefore + 2,
    'the schedule service was only read by the two /repeating calls')

  // 31f. Cancel, then clear: the cancelled row leaves and the pending ones stay.
  const clPending = await schedule(checkHost, { text: 'keeps waiting' })
  const clCancelMe = await schedule(checkHost, { text: 'cancel then clear' })
  await body(checkRoute('/cancel'), { body: { id: clCancelMe.id } })
  equal((await listAllIn('?scope=all')).finished, 1, 'the cancelled row is offered')
  equal(await clearIn('?scope=all'), { removed: 1 }, 'the cancelled row is removed')
  equal(checkTable.get(clCancelMe.id), undefined, 'the cancelled row is gone from the store')
  equal(checkTable.get(clPending.id).status, 'pending', 'the pending row is untouched')
  ok(!(await listAllIn('?scope=all')).items.some(row => row.id === clCancelMe.id), 'it left the list too')

  // 34. Auto-continue: off by default, opt-in, bounded, and event-driven.
  const autoHost = createHost()
  apply(autoHost.ctx)
  await until(() => autoHost.storageDomain.opened.length > 0, 'the auto-continue Host domain to open')
  const autoTable = tableOf(autoHost)
  const autoRoute = (path) => routeOf(autoHost.routes, PREFIX + path)
  const autoSession = 'session-a'
  const claim = (requestId, turn, kind = 'user') => {
    autoHost.emit('agent/inbox/claimed', {
      agent: { id: autoSession, session: { id: autoSession } },
      message: { source: { kind, rpcId: requestId } },
      turn,
    })
  }
  const endTurn = (turn, reason) => {
    autoHost.emit('session/event', { id: autoSession }, { type: 'turn/end', data: { turn, reason } })
  }
  const setAutoWaitingDue = async (id) => {
    const current = stored(autoHost, id)
    await autoTable.put(id, {
      ...current,
      autoContinue: { ...current.autoContinue, nextAttemptAt: new Date(Date.now() - 1000).toISOString() },
    })
  }

  // The default is off; invalid budgets and Repeat + auto-continue are refused.
  const plainRecord = await schedule(autoHost, { text: 'no guard' })
  equal('autoContinue' in stored(autoHost, plainRecord.id), false, 'a normal scheduled message stores no guard')
  const badBudget = await schedule(autoHost, { text: 'bad guard', autoContinue: 4 })
  equal(badBudget.created.error?.code, 'invalid-auto-continue', 'a budget outside the offered choices is refused')
  const guardedRepeat = await schedule(autoHost, { text: 'repeat guard', autoContinue: 1, repeat: 'daily' })
  equal(guardedRepeat.created.error?.code, 'auto-continue-with-repeat', 'Repeat refuses auto-continue')
  await body(autoRoute('/cancel'), { body: { id: plainRecord.id } })

  // A healthy guarded turn simply completes; no continuation is sent.
  const healthy = await schedule(autoHost, { text: 'healthy guarded work', autoContinue: 2, duePast: true })
  equal(healthy.created.value.message.autoContinue, { max: 2, attempts: 0, state: 'armed' },
    'the create answer carries the default-once-capable guard, armed with the chosen budget')
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, healthy.id).status === 'sent', 'the guarded original prompt to be accepted')
  equal(stored(autoHost, healthy.id).autoContinue.state, 'armed', 'acceptance alone leaves the guard armed')
  const healthyOriginal = autoHost.prompts.at(-1)
  claim(healthyOriginal.requestId, 1)
  endTurn(1, { kind: 'completed' })
  await until(() => stored(autoHost, healthy.id).autoContinue.state === 'done', 'the healthy turn to settle the guard')
  equal(stored(autoHost, healthy.id).autoContinue.attempts, 0, 'a healthy turn sends no automatic continuation')
  equal(autoHost.prompts.length, 1, 'only the original prompt was issued')

  // The editor can change or clear the guard while the delivery is still pending.
  const editableAuto = await schedule(autoHost, { text: 'edit guard', autoContinue: 1 })
  const autoBeforeEdit = stored(autoHost, editableAuto.id)
  const autoEdited = await body(autoRoute('/update'), {
    body: { id: editableAuto.id, expectedUpdatedAt: autoBeforeEdit.updatedAt, autoContinue: 3 },
  })
  equal(autoEdited.value.message.autoContinue, { max: 3, attempts: 0, state: 'armed' }, 'the budget is editable')
  const badUpdateAuto = await body(autoRoute('/update'), {
    body: { id: editableAuto.id, expectedUpdatedAt: autoEdited.value.message.updatedAt, autoContinue: 4 },
  })
  equal(badUpdateAuto.error?.code, 'invalid-auto-continue', 'an update refuses a budget outside the choices')
  const autoCleared = await body(autoRoute('/update'), {
    body: { id: editableAuto.id, expectedUpdatedAt: autoEdited.value.message.updatedAt, autoContinue: null },
  })
  equal('autoContinue' in autoCleared.value.message, false, 'clearing Auto-continue removes the guard')
  await body(autoRoute('/cancel'), { body: { id: editableAuto.id } })

  // One transport failure: wait, then send the exact continuation prompt once.
  const once = await schedule(autoHost, { text: 'once task', autoContinue: 1, duePast: true })
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, once.id).status === 'sent', 'the once task original to be accepted')
  const originalRequest = autoHost.prompts.at(-1).requestId
  const promptsAfterOriginal = autoHost.prompts.length
  claim(originalRequest, 2)
  endTurn(2, { kind: 'error', error: { code: 'TRANSPORT', message: 'socket closed' } })
  await until(() => stored(autoHost, once.id).autoContinue.state === 'waiting', 'the guard to wait after a transport failure')
  const waiting = stored(autoHost, once.id).autoContinue
  equal(waiting.attempts, 0, 'waiting for the first continuation has not spent an attempt yet')
  equal(waiting.max, 1, 'the chosen budget is kept')
  equal(waiting.failureCode, 'TRANSPORT', 'the provider-neutral failure code is kept')
  ok(waiting.detail.includes('socket closed'), 'a short diagnostic is kept')
  ok(Date.parse(waiting.nextAttemptAt) > Date.now() + 1000, 'the first continuation waits instead of firing immediately')
  ok(autoHost.state.timer !== null && autoHost.state.timer.delay > 0 && autoHost.state.timer.delay <= 15_000,
    'the single Host timer is armed for the continuation instant')
  equal(autoHost.prompts.length, promptsAfterOriginal, 'no continuation prompt was sent before the wait elapsed')

  // An unresolved guard cannot be aged off or cleared as finished history.
  await autoTable.put(once.id, { ...stored(autoHost, once.id), sentAt: new Date(Date.now() - 25 * 3_600_000).toISOString() })
  const guardedList = await body(autoRoute('/list-all'), { query: '?scope=all' })
  ok(guardedList.value.items.some(item => item.id === once.id), 'a guarded record stays listed even when its original send is older than 24 h')
  await body(autoRoute('/clear-history'), { query: '?scope=all', body: {} })
  ok(autoTable.get(once.id) !== undefined, 'Clear history never removes an unresolved auto-continue')

  await setAutoWaitingDue(once.id)
  await fireWhenArmed(autoHost)
  await until(() => autoHost.prompts.length === promptsAfterOriginal + 1, 'the automatic continuation prompt')
  const autoPrompt = autoHost.prompts.at(-1)
  equal(autoPrompt.requestId, 'dsm-auto-' + once.id + '-1', 'the continuation has its own attempt request id')
  equal(autoPrompt.sessionId, autoSession, 'the continuation goes to the same conversation')
  equal(autoPrompt.mode, 'queue', 'the continuation queues like an ordinary prompt')
  equal(autoPrompt.clientTimeZone, 'Asia/Hong_Kong', 'the record zone is replayed on the continuation')
  equal(autoPrompt.content, [{ type: 'text', text: localeCore.CONTINUE_PROMPT }],
    'the continuation carries the exact fixed prompt once')
  equal(autoPrompt.content[0].text,
    'Continue from where you left off. Review what you have already completed, identify what remains unfinished, and resume the task without repeating completed work. Make sure nothing is missed.',
    'the prompt copy is verbatim')
  await until(() => stored(autoHost, once.id).autoContinue.state === 'sending', 'the guard to await the continuation turn')
  equal(stored(autoHost, once.id).autoContinue.attempts, 1, 'one automatic attempt is reserved before prompting')
  claim(autoPrompt.requestId, 3)
  endTurn(3, { kind: 'completed' })
  await until(() => stored(autoHost, once.id).autoContinue.state === 'done', 'the continued turn to complete')
  equal(stored(autoHost, once.id).autoContinue.attempts, 1, 'the completed run records one continuation')
  equal(autoHost.prompts.length, promptsAfterOriginal + 1, 'the once budget sends exactly one continuation')

  // Permanent failures never trigger a continuation.
  const authFailed = await schedule(autoHost, { text: 'auth failed', autoContinue: 1, duePast: true })
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, authFailed.id).status === 'sent', 'the auth-failure turn to be accepted')
  const authBefore = autoHost.prompts.length
  claim(autoHost.prompts.at(-1).requestId, 4)
  endTurn(4, { kind: 'error', error: { code: 'AUTH', message: 'bad credential' } })
  await until(() => stored(autoHost, authFailed.id).autoContinue.state === 'stopped', 'a permanent error to stop the guard')
  equal(stored(autoHost, authFailed.id).autoContinue.failureCode, 'AUTH', 'the terminal failure is recorded')
  equal(stored(autoHost, authFailed.id).autoContinue.attempts, 0, 'a permanent error spends no attempt')
  equal(autoHost.prompts.length, authBefore, 'a permanent error sends no continuation')

  // Budget one is exhausted after its single automatic turn fails.
  const retryable = await schedule(autoHost, { text: 'budget one task', autoContinue: 1, duePast: true })
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, retryable.id).status === 'sent', 'the budget-one original to be accepted')
  claim(autoHost.prompts.at(-1).requestId, 5)
  endTurn(5, { kind: 'error', error: { code: 'TIMEOUT', message: 'stream idle timeout' } })
  await until(() => stored(autoHost, retryable.id).autoContinue.state === 'waiting', 'the budget-one guard to wait')
  await setAutoWaitingDue(retryable.id)
  await fireWhenArmed(autoHost)
  await until(() => autoHost.prompts.at(-1).requestId === 'dsm-auto-' + retryable.id + '-1', 'the first automatic attempt')
  const firstAuto = autoHost.prompts.at(-1)
  const promptsAfterFirstAuto = autoHost.prompts.length
  claim(firstAuto.requestId, 6)
  endTurn(6, { kind: 'error', error: { code: 'STREAM_CLOSED', message: 'stream ended early' } })
  await until(() => stored(autoHost, retryable.id).autoContinue.state === 'exhausted', 'the spent guard to need attention')
  const exhaustedAuto = stored(autoHost, retryable.id).autoContinue
  equal(exhaustedAuto.attempts, 1, 'the one automatic attempt is counted')
  equal(exhaustedAuto.max, 1, 'the budget remains one')
  equal('nextAttemptAt' in exhaustedAuto, false, 'an exhausted guard has no next attempt armed')
  equal(exhaustedAuto.failureCode, 'STREAM_CLOSED', 'the last disconnect code is kept')
  equal(autoHost.prompts.length, promptsAfterFirstAuto, 'no second automatic prompt is sent at the budget')
  await until(() => autoHost.state.timer === null, 'no timer remains armed for an exhausted guard')

  const exhaustedList = await body(autoRoute('/list-all'), { query: '?scope=all' })
  const exhaustedRow = exhaustedList.value.items.find(item => item.id === retryable.id)
  ok(exhaustedRow !== undefined, 'the exhausted guard stays visible for attention')
  equal(exhaustedRow.autoContinue.state, 'exhausted', 'the wire row carries the exhausted state')
  await autoTable.put(retryable.id, { ...stored(autoHost, retryable.id), sentAt: new Date(Date.now() - 25 * 3_600_000).toISOString() })
  const agedExhausted = await body(autoRoute('/list-all'), { query: '?scope=all' })
  ok(agedExhausted.value.items.some(item => item.id === retryable.id), 'an exhausted guard is not hidden by the 24 h accepted window')
  const agedStrip = await body(autoRoute('/list'), { query: '?sessionId=' + autoSession })
  ok(agedStrip.value.items.some(item => item.id === retryable.id), 'the composer strip keeps an aged exhausted guard too')
  ok(exhaustedList.value.finished < autoTable.size, 'no unresolved automatic guard is counted as finished history')

  // The user can explicitly choose one more attempt.
  const more = await body(autoRoute('/continue-more'), { body: { id: retryable.id } })
  equal(more.ok, true, 'Continue once more is accepted for an exhausted guard')
  equal(more.value.message.autoContinue.state, 'waiting', 'the extra attempt is scheduled')
  equal(more.value.message.autoContinue.max, 2, 'the budget grows by one for this choice')
  equal(more.value.message.autoContinue.attempts, 1, 'previous attempts still count')
  await until(() => autoHost.state.timer !== null, 'the extra attempt timer to arm')
  await fireWhenArmed(autoHost)
  await until(() => autoHost.prompts.at(-1).requestId === 'dsm-auto-' + retryable.id + '-2', 'the manually requested extra attempt')
  const extraPrompt = autoHost.prompts.at(-1)
  claim(extraPrompt.requestId, 7)
  endTurn(7, { kind: 'completed' })
  await until(() => stored(autoHost, retryable.id).autoContinue.state === 'done', 'the extra attempt to complete')
  equal(stored(autoHost, retryable.id).autoContinue.attempts, 2, 'two automatic continuations were sent in total')
  equal(stored(autoHost, retryable.id).autoContinue.max, 2, 'the expanded budget is stored')
  equal(autoHost.prompts.filter(item => item.requestId === extraPrompt.requestId).length, 1, 'the extra attempt is sent once')

  // Stop/dismiss and the route guards.
  const dismissible = await schedule(autoHost, { text: 'dismiss me', autoContinue: 1, duePast: true })
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, dismissible.id).status === 'sent', 'the dismissible original to be accepted')
  claim(autoHost.prompts.at(-1).requestId, 8)
  endTurn(8, { kind: 'error', error: { code: 'TIMEOUT', message: 'timed out' } })
  await until(() => stored(autoHost, dismissible.id).autoContinue.state === 'waiting', 'the dismissible guard to wait')
  const stoppedAuto = await body(autoRoute('/auto-stop'), { body: { id: dismissible.id } })
  equal(stoppedAuto.value.message.autoContinue.state, 'stopped', 'Turn off auto-continue stops a waiting guard')
  equal('nextAttemptAt' in stoppedAuto.value.message.autoContinue, false, 'the stopped guard has no timer instant')
  equal((await body(autoRoute('/continue-more'), { body: { id: dismissible.id } })).error?.code, 'not-exhausted',
    'Continue once more is only for an exhausted guard')
  equal((await body(autoRoute('/auto-stop'), { body: { id: dismissible.id } })).error?.code, 'not-active',
    'a stopped guard has nothing left to turn off')
  equal((await body(autoRoute('/continue-more'), { body: { id: 'nope' } })).error?.code, 'not-found', 'an unknown id is reported')
  equal((await body(autoRoute('/continue-more'), { body: {} })).error?.code, 'invalid-request', 'an id is required')
  equal((await body(autoRoute('/auto-stop'), { body: {} })).error?.code, 'invalid-request', 'auto-stop also needs an id')
  equal((await body(autoRoute('/continue-more'), { body: { id: plainRecord.id } })).error?.code, 'not-found',
    'the cancelled unguarded record no longer exists')
  equal((await body(autoRoute('/auto-stop'), { body: { id: authFailed.id } })).error?.code, 'not-active',
    'a settled guard cannot be stopped again')
  const capped = await schedule(autoHost, { text: 'at the cap', autoContinue: 1, duePast: true })
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, capped.id).status === 'sent', 'the capped record original to be accepted')
  await autoTable.put(capped.id, {
    ...stored(autoHost, capped.id),
    autoContinue: { max: 10, attempts: 10, state: 'exhausted' },
  })
  equal((await body(autoRoute('/continue-more'), { body: { id: capped.id } })).error?.code, 'auto-limit',
    'Continue once more respects the absolute cap')

  // Newer user input supersedes a pending automatic continuation.
  const superseded = await schedule(autoHost, { text: 'supersede me', autoContinue: 2, duePast: true })
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, superseded.id).status === 'sent', 'the superseded original to be accepted')
  claim(autoHost.prompts.at(-1).requestId, 9)
  endTurn(9, { kind: 'error', error: { code: 'TRANSPORT', message: 'offline' } })
  await until(() => stored(autoHost, superseded.id).autoContinue.state === 'waiting', 'the superseded guard to wait')
  const beforeManual = autoHost.prompts.length
  claim('manual-new-work', 10)
  await until(() => stored(autoHost, superseded.id).autoContinue.state === 'stopped', 'newer user input to cancel the pending continuation')
  ok(stored(autoHost, superseded.id).autoContinue.detail.includes('another message'), 'the cancellation reason is recorded')
  equal(autoHost.prompts.length, beforeManual, 'no automatic continuation is sent after the user takes over')

  // A newer scheduled delivery also supersedes an older waiting guard before
  // the same delivery pass can fire it.
  const olderWaiting = await schedule(autoHost, { text: 'older waiting task', autoContinue: 2, duePast: true })
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, olderWaiting.id).status === 'sent', 'the older waiting original to be accepted')
  claim(autoHost.prompts.at(-1).requestId, 12)
  endTurn(12, { kind: 'error', error: { code: 'TRANSPORT', message: 'offline' } })
  await until(() => stored(autoHost, olderWaiting.id).autoContinue.state === 'waiting', 'the older guard to wait')
  const newer = await schedule(autoHost, { text: 'newer scheduled intent', duePast: true })
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, newer.id).status === 'sent', 'the newer scheduled message to be accepted')
  await until(() => stored(autoHost, olderWaiting.id).autoContinue.state === 'stopped', 'the newer delivery to supersede the older guard')
  ok(stored(autoHost, olderWaiting.id).autoContinue.detail.includes('another message'), 'the newer scheduled message is named as the reason')

  // Removing the queued original prompt also drops its guard.
  const queuedGone = await schedule(autoHost, { text: 'removed before running', autoContinue: 1, duePast: true })
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, queuedGone.id).status === 'sent', 'the queued original to be accepted')
  autoHost.emit('agent/inbox/discarded', { message: { source: { rpcId: 'dsm-' + queuedGone.id } } })
  await until(() => stored(autoHost, queuedGone.id).autoContinue.state === 'stopped', 'removing the queued prompt to stop its guard')
  ok(stored(autoHost, queuedGone.id).autoContinue.detail.includes('removed from the queue'), 'the removed-prompt reason is recorded')

  // A refused auto prompt consumes the reserved attempt and surfaces for review.
  const refusedAuto = await schedule(autoHost, { text: 'refused continuation', autoContinue: 1, duePast: true })
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, refusedAuto.id).status === 'sent', 'the refused-continuation original to be accepted')
  claim(autoHost.prompts.at(-1).requestId, 11)
  endTurn(11, { kind: 'error', error: { code: 'TRANSPORT', message: 'offline' } })
  await until(() => stored(autoHost, refusedAuto.id).autoContinue.state === 'waiting', 'the refused-continuation guard to wait')
  await setAutoWaitingDue(refusedAuto.id)
  autoHost.state.promptError = Object.assign(new Error('queue refused'), { code: 'session/refused' })
  await fireWhenArmed(autoHost)
  await until(() => stored(autoHost, refusedAuto.id).autoContinue.state === 'exhausted', 'a prompt rejection to surface as exhausted')
  const rejectedAuto = stored(autoHost, refusedAuto.id).autoContinue
  equal(rejectedAuto.attempts, 1, 'the rejected prompt still consumes its reserved attempt')
  ok(rejectedAuto.detail.includes('session/refused'), 'the rejection reason is kept')
  equal(rejectedAuto.state === 'exhausted' && rejectedAuto.max === 1, true, 'a one-attempt guard stops for review')

  // Clear history now removes only the settled guards; unresolved ones stay.
  const resolvedCount = autoTable.size
  const clearGuarded = await body(autoRoute('/clear-history'), { query: '?scope=all', body: {} })
  equal(clearGuarded.ok, true, 'Clear history answers over guarded records')
  equal(autoTable.get(retryable.id), undefined, 'the resolved, completed guard may be cleared')
  ok(autoTable.get(refusedAuto.id) !== undefined, 'the exhausted guard survives the clear')
  ok(autoTable.get(capped.id) !== undefined, 'the capped exhausted guard survives the clear')
  ok(autoTable.size < resolvedCount, 'finished records are still cleared')
  equal(autoTable.get(dismissible.id), undefined, 'a stopped guard is finished history and may be cleared')
  equal(autoTable.get(authFailed.id), undefined, 'a permanently failed guard is finished history and may be cleared')

  active = undefined
  return { assertions }
}

/**
 * Run the scenario when this file is executed directly.
 */
const invoked = process.argv[1] === undefined ? '' : pathToFileURL(process.argv[1]).href
if (import.meta.url === invoked) {
  const result = await runHostSmoke()
  process.stdout.write('host smoke: ' + result.assertions + ' assertions passed' + String.fromCharCode(10))
}
