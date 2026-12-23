/**
 * Client half tests: the committed bundle must match its sources, and
 * materializing it must register the documented button, strip and shortcut.
 *
 * The bundle is loaded the way the web shell loads it — by executing it with a
 * `window.__ModuleLoader__` facade — and its factory is materialized with a
 * stand-in platform table, so no browser and no DSH installation is needed.
 *
 * @module dsh-scheduled-message/test/client.test
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildClient } from '../scripts/build-client.mjs'
import { CONTINUE_PROMPT } from '../lib/core.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const read = relative => readFileSync(join(ROOT, relative), 'utf8')
const NS = 'dsh-scheduled-message'

function noop() {}

const fakeReact = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  Fragment: 'Fragment',
  useCallback: fn => fn,
  useEffect: noop,
  useId: () => 'id',
  useMemo: fn => fn(),
  useRef: () => ({ current: null }),
  useState: value => [typeof value === 'function' ? value() : value, noop],
  useSyncExternalStore: () => 0,
}

// The portal facade hands the node back instead of dropping it, so a test can
// inspect what a portalled component rendered.
const fakeReactDom = { createPortal: node => node }

function fakeRequire(specifier) {
  if (specifier === 'react') return fakeReact
  if (specifier === 'react-dom' || specifier === 'react-dom/client') return fakeReactDom
  throw new Error(`client bundle requested an unavailable module: ${specifier}`)
}

let loadCount = 0

/**
 * Execute the bundle and materialize its factory.
 * @returns the plugin object the bundle exports.
 */
async function loadBundle(overrides = {}) {
  const registry = new Map()
  globalThis.window = {
    __ModuleLoader__: {
      load(row) {
        registry.set(row.id, row.factory)
      },
    },
  }
  // A fresh query keeps the module cache from skipping the second execution.
  loadCount += 1
  await import(`${pathToFileURL(join(ROOT, 'client.js')).href}?load=${loadCount}`)
  const factory = registry.get(NS)
  assert.ok(factory !== undefined, 'the bundle registers one factory under its package name')
  const react = overrides.react ?? fakeReact
  const dom = overrides.dom ?? fakeReactDom
  return factory((specifier) => {
    if (specifier === 'react') return react
    if (specifier === 'react-dom' || specifier === 'react-dom/client') return dom
    throw new Error(`client bundle requested an unavailable module: ${specifier}`)
  })
}

function translate(dictionary) {
  return (key, params) => {
    const template = dictionary[key] ?? key
    if (params === undefined) return template
    return template.replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole))
  }
}

test('the committed bundle equals a fresh build', () => {
  assert.equal(read('client.js'), buildClient(), 'run `node scripts/build-client.mjs`')
})

test('filled accent buttons keep the original orange in light and dark schemes', () => {
  const source = read('client.src.js')
  assert.match(source, /--dsm-accent-bg:\$\{ORANGE\};/)
  assert.match(source, /--dsm-accent-bg-hover:\$\{ORANGE_HOVER\};/)
  const darkStart = source.indexOf('@media (prefers-color-scheme:dark)')
  const darkBlock = source.slice(darkStart, source.indexOf('.dsm-btn{', darkStart))
  assert.equal(darkBlock.includes('--dsm-accent-bg:'), false, 'dark mode does not replace the original orange')
  assert.equal(darkBlock.includes('--dsm-accent-fg:'), false, 'dark mode keeps the original white button label')
  assert.match(source, /background:var\(--dsm-accent-bg,\$\{ORANGE\}\)/)
  assert.match(source, /background:var\(--dsm-accent-bg-hover,\$\{ORANGE_HOVER\}\)/)
})

test('both dictionaries declare the same keys', () => {
  const en = JSON.parse(read('locale/en.json'))
  const zh = JSON.parse(read('locale/zh.json'))
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  for (const [key, value] of Object.entries(en)) {
    assert.equal(typeof value, 'string')
    assert.ok(value.length > 0, `${key} is empty`)
  }
  for (const [key, value] of Object.entries(zh)) {
    assert.ok(value.length > 0, `${key} is empty`)
  }
})

test('materializing the bundle yields the documented plugin', async () => {
  const plugin = await loadBundle()
  assert.equal(plugin.name, NS)
  assert.ok(Array.isArray(plugin.inject), 'the plugin declares its required services')
  assert.ok(plugin.inject.includes('slots'))
  assert.ok(plugin.inject.includes('locale'))
  assert.equal(typeof plugin.apply, 'function')
})

test('apply registers the composer button, the strip and the shortcut', async () => {
  const plugin = await loadBundle()
  const registrations = []
  const commands = []
  const dictionaries = []
  const en = JSON.parse(read('locale/en.json'))
  const injectCalls = []
  let shortcutScopeUsed = false

  const ctx = {
    effect(factory) {
      const dispose = factory()
      return typeof dispose === 'function' ? dispose : noop
    },
    locale: {
      register(namespace, dicts) {
        assert.equal(namespace, NS)
        dictionaries.push(dicts)
        return noop
      },
      bind(namespace) {
        assert.equal(namespace, NS)
        return translate(en)
      },
    },
    slots: {
      inject(name, factory) {
        assert.ok(['conversation.input.right', 'conversation.input.dock', 'main', 'sidebar.panellist'].includes(name), `unexpected slot ${name}`)
        factory()
      },
      register(entry, component) {
        registrations.push({ entry, component })
        return noop
      },
    },
    inject(names, callback) {
      injectCalls.push([...names])
      const scope = { effect: ctx.effect }
      if (names.includes('shortcuts')) {
        shortcutScopeUsed = true
        scope.shortcuts = {
          register(command) {
            commands.push(command)
            return noop
          },
        }
      }
      if (names.includes('sessions')) scope.sessions = { scope: () => undefined }
      if (names.includes('layout')) scope.layout = { selectPanel: noop }
      return callback(scope)
    },
    get() {
      return undefined
    },
  }

  plugin.apply(ctx)

  assert.equal(dictionaries.length, 1, 'one dictionary registration')
  assert.deepEqual(dictionaries[0].en, en, 'the English table is the locale/en.json document')
  assert.ok(typeof dictionaries[0].zh === 'object')

  assert.equal(registrations.length, 4, 'two composer seats, one panel page and one sidebar entry')

  const button = registrations.find(item => item.entry.name === 'conversation.input.right')
  assert.ok(button !== undefined, 'the button registers into conversation.input.right')
  assert.equal(button.entry.id, 'dsm-schedule')
  assert.equal(button.entry.order, 900)
  assert.equal(button.entry.locale, NS)
  assert.equal(typeof button.component, 'function')
  assert.equal(typeof button.entry.inject, 'function')
  assert.equal(button.entry.inject('session-1').dsmSessionId, 'session-1')

  const strip = registrations.find(item => item.entry.name === 'conversation.input.dock')
  assert.ok(strip !== undefined, 'the strip registers into conversation.input.dock')
  assert.equal(strip.entry.id, 'dsm-scheduled')
  assert.equal(strip.entry.order, 30)
  assert.equal(typeof strip.component, 'function')

  const page = registrations.find(item => item.entry.name === 'main')
  assert.ok(page !== undefined, 'the page registers into main')
  assert.equal(page.entry.key, 'scheduled-messages')
  assert.equal(page.entry.locale, NS)
  assert.equal(typeof page.component, 'function')

  const entry = registrations.find(item => item.entry.name === 'sidebar.panellist')
  assert.ok(entry !== undefined, 'the sidebar entry registers into sidebar.panellist')
  assert.equal(entry.entry.id, 'scheduled-messages')
  assert.equal(entry.entry.order, 11, 'order 10 is Automation tasks, so the tab sits below it')
  assert.equal(entry.entry.locale, NS)
  assert.equal(entry.entry.label(), 'Scheduled')
  assert.equal(typeof entry.component, 'function')

  assert.equal(shortcutScopeUsed, true, 'the shortcut is registered inside a shortcuts scope')
  assert.deepEqual(injectCalls.sort(), [['layout'], ['modelDirectories'], ['sessions'], ['shortcuts'], ['uiWorkspace']],
    'optional services are requested through their own scopes instead of undeclared property reads')
  assert.equal(commands.length, 1, 'one shortcut command')
  const command = commands[0]
  assert.equal(command.id, 'dsh-scheduled-message.open')
  assert.deepEqual([...command.aliases], ['schedule', 'later', 'deliver'])
  assert.deepEqual([...command.regions], ['editable'])
  assert.deepEqual([...command.modals], [])
  assert.deepEqual(Object.keys(command.defaults).sort(), [
    'desktop:linux', 'desktop:macos', 'desktop:windows',
    'web:linux', 'web:macos', 'web:windows',
  ])
  for (const profile of Object.keys(command.defaults)) {
    assert.deepEqual(command.defaults[profile], { code: 'Enter', modifiers: ['alt'] }, profile)
  }
  assert.equal(command.label(), 'Schedule message')

  // Alt+Enter outside an editor keeps its existing meaning.
  assert.deepEqual(command.resolve({ region: 'page' }), { status: 'pass' })
  // With no mounted composer the command explains itself instead of firing.
  const blocked = command.resolve({ region: 'editable' })
  assert.equal(blocked.status, 'blocked')
  assert.equal(typeof blocked.reason, 'string')
  assert.ok(blocked.reason.length > 0)
})

test('the Schedule button follows the composer state handed to it by the slot', async () => {
  const plugin = await loadBundle()
  const registrations = []
  const en = JSON.parse(read('locale/en.json'))
  const ctx = {
    effect(factory) {
      const dispose = factory()
      return typeof dispose === 'function' ? dispose : noop
    },
    locale: {
      register: () => noop,
      bind: () => translate(en),
    },
    slots: {
      inject(_name, factory) {
        factory()
      },
      register(entry, component) {
        registrations.push({ entry, component })
        return noop
      },
    },
    inject(names, callback) {
      const scope = { effect: ctx.effect }
      if (names.includes('shortcuts')) scope.shortcuts = { register: () => noop }
      if (names.includes('sessions')) scope.sessions = { scope: () => undefined }
      if (names.includes('layout')) scope.layout = { selectPanel: noop }
      return callback(scope)
    },
    get: () => undefined,
  }
  plugin.apply(ctx)

  const schedule = registrations.find(item => item.entry.name === 'conversation.input.right')
  // `conversation.input.right` carries no owner values, so `props.input` is absent
  // at runtime; the live composer state arrives through `props.useInput`.
  const mount = (state, { withUseInput = true } = {}) => {
    const seen = []
    const element = schedule.component({
      t: translate(en),
      dsmSessionId: 'session-1',
      inputActions: { setDraft: noop, removeAttachment: noop },
      ...(withUseInput ? {
        useInput(selector) {
          seen.push(selector(state))
          return selector(state)
        },
      } : {}),
    })
    return { element, seen, button: element.children[0] }
  }

  const typedState = { draft: 'hello', attachmentIds: [], phase: 'plain' }
  const typed = mount(typedState)
  assert.equal(typed.seen.length, 1, 'the seat subscribes through useInput')
  assert.equal(typed.seen[0], typedState, 'the selector receives the published input state')
  assert.equal(typed.button.type, 'button')
  assert.equal(typed.button.props.disabled, false, 'a draft makes the button clickable')
  assert.equal(typed.button.props.title, en['button.label'])

  const empty = mount({ draft: '   ', attachmentIds: [], phase: 'plain' })
  assert.equal(empty.button.props.disabled, true, 'an empty draft keeps the button disabled')
  assert.equal(empty.button.props.title, en['button.emptyHint'])

  const attached = mount({ draft: '', attachmentIds: ['attachment-1'], phase: 'plain' })
  assert.equal(attached.button.props.disabled, false, 'an attachment alone is content to schedule')

  const busy = mount({ draft: 'hello', attachmentIds: [], phase: 'sending' })
  assert.equal(busy.button.props.disabled, true, 'a sending composer stays locked')
  assert.equal(busy.button.props.title, en['button.busyHint'])

  const noHook = mount(typedState, { withUseInput: false })
  assert.equal(noHook.button.props.disabled, true, 'a seat without the hook stays inert instead of throwing')
})

test('the bundle requires nothing beyond the browser platform table', () => {  const bundle = read('client.js')
  const required = new Set([...bundle.matchAll(/require\(\s*'([^']+)'\s*\)/g)].map(match => match[1]))
  for (const specifier of required) {
    assert.ok(
      ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'].includes(specifier),
      `${specifier} is not a baseline browser module`,
    )
  }
  assert.ok(bundle.startsWith('/**'), 'the bundle carries its header')
  assert.ok(bundle.includes(`id: ${JSON.stringify(NS)}`), 'the bundle registers under the package name')
  assert.ok(!/^\s*import\s/m.test(bundle), 'the bundle is a classic script, not a module')
})

// ---------------------------------------------------------------- Scheduled tab

/**
 * Apply the plugin against the same minimal browser context the shell provides.
 * @param plugin - the loaded bundle export.
 * @returns the recorded slot registrations and the English dictionary.
 */
function applyPlugin(plugin, options) {
  const registrations = []
  const en = JSON.parse(read('locale/en.json'))
  const selectPanel = options === undefined || typeof options.selectPanel !== 'function' ? noop : options.selectPanel
  const ctx = {
    effect(factory) {
      const dispose = factory()
      return typeof dispose === 'function' ? dispose : noop
    },
    locale: { register: () => noop, bind: () => translate(en) },
    slots: {
      inject(_name, factory) {
        factory()
      },
      register(entry, component) {
        registrations.push({ entry, component })
        return noop
      },
    },
    inject(names, callback) {
      const scope = { effect: ctx.effect }
      if (names.includes('shortcuts')) scope.shortcuts = { register: () => noop }
      if (names.includes('sessions')) scope.sessions = { scope: () => undefined }
      if (names.includes('layout')) scope.layout = { selectPanel }
      return callback(scope)
    },
    get: () => undefined,
  }
  plugin.apply(ctx)
  return { registrations, en }
}

/**
 * Load the bundle and return the pure decisions it exposes for these tests.
 * @returns the internals object.
 */
async function loadInternals() {
  const plugin = await loadBundle()
  assert.ok(plugin.__internals !== undefined, 'the bundle exposes its pure decisions')
  return plugin.__internals
}

const UTC = 'UTC'

/**
 * Build one public record fixture.
 * @param overrides - fields to replace.
 * @returns a PublicRecord-shaped object.
 */
function makeRecord(overrides) {
  return {
    id: 'msg-1',
    target: { kind: 'session', sessionId: 'session-abcdef12' },
    dueAt: '2026-11-15T09:00:00.000Z',
    timeZone: UTC,
    text: 'Summarise the PR review',
    images: [],
    files: [],
    createdAt: '2026-11-14T09:00:00.000Z',
    updatedAt: '2026-11-14T09:00:01.000Z',
    status: 'pending',
    ...overrides,
  }
}

test('the sidebar icon draws a clock in currentColor and badges pending work', async () => {
  const internals = await loadInternals()
  const plain = internals.panelIcon(16, 0)
  assert.equal(plain.type, 'span')
  assert.equal(plain.props.className, 'dsm-panel-icon')
  assert.equal(plain.children.length, 1, 'no badge without pending work')

  const badged = internals.panelIcon(20, 3)
  assert.equal(badged.children.length, 2)
  assert.equal(badged.children[1].props.className, 'dsm-panel-badge')
  assert.deepEqual(badged.children[1].children, ['3'])
  assert.deepEqual(internals.panelIcon(16, 120).children[1].children, ['99+'])

  const glyph = badged.children[0].type({ size: 20 })
  assert.equal(glyph.type, 'svg')
  assert.equal(glyph.props.stroke, 'currentColor')
  assert.equal(glyph.props.width, 20)
  assert.equal(glyph.props.height, 20)
  assert.equal(glyph.props['aria-hidden'], 'true')
})

test('day groups follow the reader zone and put settled rows last', async () => {
  const internals = await loadInternals()
  const now = Date.parse('2026-11-15T08:00:00.000Z')
  const records = [
    makeRecord({ id: 'a', dueAt: '2026-11-18T10:00:00.000Z' }),
    makeRecord({ id: 'b', dueAt: '2026-11-15T09:00:00.000Z' }),
    makeRecord({ id: 'c', dueAt: '2026-11-16T10:00:00.000Z' }),
    makeRecord({ id: 'd', dueAt: '2026-11-25T10:00:00.000Z' }),
    makeRecord({ id: 'e', status: 'failed', dueAt: '2026-11-16T08:00:00.000Z', error: 'Target conversation is archived.' }),
    makeRecord({ id: 'f', status: 'sent', dueAt: '2026-11-14T09:00:00.000Z', sentAt: '2026-11-15T06:00:00.000Z' }),
  ]
  const groups = internals.buildGroups(records, now, UTC, 'en')
  assert.deepEqual(groups.map(group => group.date), ['2026-11-15', '2026-11-16', '2026-11-18', '2026-11-25', null])
  assert.equal(groups[0].heading.key, 'panel.today')
  assert.equal(groups[1].heading.key, 'panel.tomorrow')
  assert.equal(groups[2].heading.key, 'weekday.wed', 'the next six days use the weekday name')
  assert.equal(groups[3].heading.kind, 'text', 'later days use a formatted date')
  assert.ok(groups[3].heading.text.length > 0)
  assert.deepEqual(groups[0].rows.map(row => row.id), ['b'])
  assert.deepEqual(groups[1].rows.map(row => row.id), ['e', 'c'], 'rows are ordered by due instant')
  assert.equal(groups[1].rows[0].failed, true)
  assert.equal(groups[1].rows[0].error, 'Target conversation is archived.')
  assert.equal(groups[0].rows[0].time, '9:00 AM')
  const settled = groups[4]
  assert.equal(settled.kind, 'sent')
  assert.equal(settled.heading.key, 'panel.accepted', 'a settled row claims acceptance, not sending')
  assert.equal(settled.rows[0].sent, true)
})

test('the cleared notice reports the count the Host answered', () => {
  const en = translate(JSON.parse(read('locale/en.json')))
  const zh = translate(JSON.parse(read('locale/zh.json')))
  assert.equal(en('panel.noticeClearedOne', { count: 1 }), 'Cleared 1 finished entry')
  assert.equal(en('panel.noticeClearedMany', { count: 7 }), 'Cleared 7 finished entries')
  assert.equal(zh('panel.noticeClearedOne', { count: 1 }), '已清除 1 条完成记录')
  assert.equal(zh('panel.noticeClearedMany', { count: 7 }), '已清除 7 条完成记录')
})

test('the tab offers Clear history for finished entries the list no longer shows', async () => {
  const internals = await loadInternals()
  const t = translate(JSON.parse(read('locale/en.json')))
  const store = internals.allState
  const snapshot = { ...store }

  /** Depth-first search for the header button, whatever it is nested under. */
  const findClearButton = (node) => {
    if (node === null || typeof node !== 'object') return null
    if (node.props !== undefined && node.props.className === 'dsm-page-clear') return node
    for (const child of Array.isArray(node.children) ? node.children : []) {
      const hit = findClearButton(child)
      if (hit !== null) return hit
    }
    return null
  }

  try {
    // The settled rows are older than the 24 h window, so the list itself holds
    // only a waiting row: the Host count is the only signal that history exists.
    Object.assign(store, {
      loaded: true,
      error: null,
      items: [makeRecord({ id: 'waiting', dueAt: '2026-11-19T09:00:00.000Z' })],
      finished: 3,
    })
    const button = findClearButton(internals.ScheduledPage({ t }))
    assert.ok(button !== null, 'the page header renders a Clear history button')
    assert.deepEqual(button.children, ['Clear history'])
    assert.equal(button.props.type, 'button')
    assert.equal(button.props.disabled, false)

    Object.assign(store, { finished: 0, items: [] })
    assert.equal(findClearButton(internals.ScheduledPage({ t })), null,
      'nothing finished means no button')
  } finally {
    Object.assign(store, snapshot)
  }
})

test('clearing history uses the same scope as the list it sits on', async () => {
  const internals = await loadInternals()
  assert.equal(internals.clearHistoryUrl(null), '/api/dsh-scheduled-message/clear-history?scope=all')
  assert.equal(internals.clearHistoryUrl({ kind: 'all' }), '/api/dsh-scheduled-message/clear-history?scope=all')
  assert.equal(
    internals.clearHistoryUrl({ kind: 'workspace', workspaceId: 'ws a' }),
    '/api/dsh-scheduled-message/clear-history?scope=workspace&workspaceId=ws%20a',
    'a filtered page clears only that workspace, with the id encoded',
  )
  assert.equal(internals.clearHistoryUrl({ kind: 'workspace' }),
    '/api/dsh-scheduled-message/clear-history?scope=all',
    'a workspace scope without an id falls back to everything')
})

test('clearing history never targets a message that still needs attention', async () => {
  const internals = await loadInternals()
  const records = [
    makeRecord({ id: 'sent', status: 'sent', sentAt: '2026-11-15T06:00:00.000Z' }),
    makeRecord({ id: 'cancelled', status: 'cancelled' }),
    makeRecord({ id: 'pending' }),
    makeRecord({ id: 'failed', status: 'failed', error: 'Target conversation is archived.' }),
  ]
  assert.deepEqual(internals.historyTargets(records), ['sent', 'cancelled'],
    'only settled rows are cleared')
  assert.deepEqual(internals.historyTargets([]), [])
})

test('a card summarises its record in the browser clock', async () => {
  const internals = await loadInternals()
  const model = internals.cardModel(makeRecord({
    dueAt: '2026-11-15T13:00:00.000Z',
    text: 'first line\nsecond line\nthird line',
    images: [{ attachmentId: 'img-1', mediaType: 'image/png', bytes: 2048 }],
    files: [{ attachmentId: 'file-1', name: 'spec.pdf', bytes: 4096 }],
    targetLabel: { workspaceTitle: 'dsh-plugins', sessionTitle: 'PR review' },
  }), 'Asia/Hong_Kong', null)
  assert.equal(model.time, '9:00 PM', 'the clock face follows the reader zone')
  assert.equal(model.preview, 'first line\nsecond line', 'two lines of preview')
  assert.equal(model.hasText, true)
  assert.equal(model.images, 1)
  assert.equal(model.files, 1)
  assert.equal(model.attachments, 2)
  assert.equal(model.late, false)
  assert.equal(model.destination.workspaceTitle, 'dsh-plugins')
  assert.equal(model.destination.sessionTitle, 'PR review')

  const late = internals.cardModel(makeRecord({
    status: 'sent',
    late: true,
    sentAt: '2026-11-15T09:30:00.000Z',
  }), UTC, null)
  assert.equal(late.late, true, 'a late delivery is labelled')
  const cancelled = internals.cardModel(makeRecord({ status: 'cancelled', sentAt: '2026-11-15T09:30:00.000Z' }), UTC, null)
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.sent, true)
})

test('destinations fall back to the short session id and to a new conversation', async () => {
  const internals = await loadInternals()
  const t = translate(JSON.parse(read('locale/en.json')))
  const session = internals.destinationOf(makeRecord({
    target: { kind: 'session', sessionId: 'abcdef123456' },
  }), null)
  assert.equal(session.workspaceTitle, undefined)
  assert.equal(session.sessionTitle, 'abcdef12')
  assert.equal(internals.destinationText(t, session), 'abcdef12')

  const fresh = internals.destinationOf(makeRecord({
    target: { kind: 'new', cwd: 'C:/repo/plugins', workspaceId: 'ws-1' },
    targetLabel: { workspaceTitle: 'Repo' },
  }), null)
  assert.equal(internals.destinationText(t, fresh), 'Repo \u203A New conversation')
  assert.equal(internals.destinationText(t, null), 'Choose a destination')
})

test('save sends only changed fields and always the record version', async () => {
  const internals = await loadInternals()
  const base = makeRecord({})
  assert.equal(
    internals.buildUpdate(base, { dueAt: base.dueAt, text: base.text, target: base.target }),
    null,
    'an untouched draft sends nothing',
  )
  assert.equal(
    internals.buildUpdate(base, { dueAt: base.dueAt, text: base.text + '\n\n', target: base.target }),
    null,
    'whitespace-only text is not a change',
  )

  const textOnly = internals.buildUpdate(base, { dueAt: base.dueAt, text: 'new words', target: base.target })
  assert.deepEqual(Object.keys(textOnly).sort(), ['expectedUpdatedAt', 'id', 'text'])
  assert.equal(textOnly.expectedUpdatedAt, base.updatedAt, 'the loaded version always travels')

  const timeOnly = internals.buildUpdate(base, {
    dueAt: '2026-11-17T09:00:00.000Z',
    text: base.text,
    target: base.target,
  })
  assert.deepEqual(Object.keys(timeOnly).sort(), ['dueAt', 'expectedUpdatedAt', 'id'])

  const moved = internals.buildUpdate(base, {
    dueAt: base.dueAt,
    text: base.text,
    target: { kind: 'session', sessionId: 'other-session' },
  })
  assert.deepEqual(moved.target, { kind: 'session', sessionId: 'other-session' })

  const attach = internals.buildUpdate(base, {
    dueAt: base.dueAt,
    text: base.text,
    target: base.target,
    removeIds: ['img-1', 'img-1'],
    addedFiles: [{ fileId: 'file-9', name: 'a.pdf', bytes: 10 }],
    addedImages: [{ mediaType: 'image/png', data: 'AAAA', name: 'shot.png' }],
  })
  assert.deepEqual(attach.removeAttachmentIds, ['img-1'], 'removals are de-duplicated')
  assert.deepEqual(attach.addFileIds, ['file-9'])
  assert.deepEqual(attach.addImages, [{ mediaType: 'image/png', data: 'AAAA', name: 'shot.png' }])
})

test('a create request names the source conversation only for staged files', async () => {
  const internals = await loadInternals()
  const fresh = { kind: 'new', cwd: 'C:/work/a', workspaceId: 'ws-a' }

  assert.deepEqual(internals.createDestination(null, 'session-a', 0), { sessionId: 'session-a' },
    'the default destination stays the v1 session form')
  assert.deepEqual(internals.createDestination(undefined, 'session-a', 2), { sessionId: 'session-a' },
    'an absent target is the session form too')
  assert.deepEqual(
    internals.createDestination({ kind: 'session', sessionId: 'session-a' }, 'session-a', 1),
    { sessionId: 'session-a' },
    'this conversation keeps the session form even with files',
  )
  assert.deepEqual(
    internals.createDestination({ kind: 'session', sessionId: 'session-b' }, 'session-a', 0),
    { target: { kind: 'session', sessionId: 'session-b' } },
    'another conversation travels as a target',
  )
  assert.deepEqual(internals.createDestination(fresh, 'session-a', 0), { target: fresh },
    'an image-only new conversation needs no source session')
  assert.deepEqual(internals.createDestination(fresh, 'session-a', 1), { target: fresh, sourceSessionId: 'session-a' },
    'a staged file names the conversation that uploaded it')
  assert.equal(
    'sourceSessionId' in internals.createDestination({ kind: 'session', sessionId: 'session-b' }, 'session-a', 1),
    false,
    'a target aimed at another conversation never claims an uploader',
  )
})

test('the editor starts from the record and resolves a saved wall clock', async () => {
  const internals = await loadInternals()
  const base = makeRecord({ dueAt: '2026-11-16T01:30:00.000Z' })
  const draft = internals.draftOf(base, UTC)
  assert.equal(draft.text, base.text)
  assert.deepEqual(draft.selection, { date: '2026-11-16', hour12: 1, minute: 30, meridiem: 'AM' })
  assert.deepEqual(draft.target, base.target)
  assert.equal(draft.dueAt, base.dueAt)

  const payload = internals.draftPayload({
    ...draft,
    selection: { date: '2026-11-20', hour12: 9, minute: 0, meridiem: 'PM' },
  }, UTC)
  assert.equal(payload.dueAt, '2026-11-20T21:00:00.000Z')

  const merged = internals.pendingAttachments(makeRecord({
    images: [{ attachmentId: 'img-1' }, { attachmentId: 'img-2' }],
    files: [{ attachmentId: 'file-1' }],
  }), {
    removeIds: ['img-1'],
    addedImages: [{ localId: 'local-1' }],
    addedFiles: [{ fileId: 'file-9' }],
  })
  assert.equal(merged.images.length, 1)
  assert.equal(merged.files.length, 1)
  assert.equal(merged.total, 4)
})

test('the destination picker filters by workspace and conversation, newest first', async () => {
  const internals = await loadInternals()
  const targets = {
    workspaces: [
      {
        id: 'ws-1',
        title: 'dsh-plugins',
        path: 'C:/repo/plugins',
        sessions: [
          { id: 's-old', label: 'old notes', updatedAt: 1 },
          { id: 's-new', label: 'PR review', updatedAt: 9 },
          { id: 's-none', label: 'no timestamp' },
        ],
      },
      { id: 'ws-2', title: 'other', path: 'C:/repo/other', sessions: [{ id: 's-b', label: 'alpha' }] },
    ],
  }
  const all = internals.filterTargets(targets, '')
  assert.deepEqual(all.map(group => group.workspace.id), ['ws-1', 'ws-2'])
  assert.deepEqual(all[0].sessions.map(session => session.id), ['s-new', 's-old', 's-none'])

  const pr = internals.filterTargets(targets, 'pr')
  assert.deepEqual(pr.map(group => group.workspace.id), ['ws-1'])
  assert.deepEqual(pr[0].sessions.map(session => session.id), ['s-new'])

  const byWorkspace = internals.filterTargets(targets, 'dsh')
  assert.equal(byWorkspace.length, 1)
  assert.equal(byWorkspace[0].sessions.length, 0, 'a workspace title match still offers a new conversation')
  assert.deepEqual(internals.filterTargets(targets, 'zzz'), [])

  assert.deepEqual(
    internals.newConversationTarget(targets.workspaces[0]),
    { kind: 'new', cwd: 'C:/repo/plugins', workspaceId: 'ws-1' },
  )
  assert.equal(internals.newConversationTarget({ id: 'ws-3', title: 'no path' }), null)
})

test('counts and byte sizes are decided without a DOM', async () => {
  const internals = await loadInternals()
  assert.deepEqual(internals.countText(1), { key: 'panel.waitingOne', params: { count: 1 } })
  assert.deepEqual(internals.countText(3), { key: 'panel.waitingMany', params: { count: 3 } })
  assert.deepEqual(internals.countText(0), { key: 'panel.waitingMany', params: { count: 0 } })
  assert.equal(internals.formatBytes(512), '512 B')
  assert.equal(internals.formatBytes(1536), '1.5 KB')
  assert.equal(internals.formatBytes(1048576), '1 MB')
  assert.equal(internals.formatBytes(-1), '')
})

test('every key the bundle asks for exists in both dictionaries', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const zh = JSON.parse(read('locale/zh.json'))
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())

  const used = new Set()
  const source = read('client.src.js')
  for (const match of source.matchAll(/\bt\(\s*'([^']+)'/g)) used.add(match[1])
  for (const match of source.matchAll(/label:\s*'([a-z][A-Za-z0-9.]*)'/g)) used.add(match[1])
  for (const value of Object.values(internals.errorKeys)) used.add(value)
  for (const key of [
    'repeat.daily', 'repeat.weekdays', 'repeat.weekly', 'repeat.monthly',
    'repeat.detail.daily', 'repeat.detail.weekdays', 'repeat.detail.weekly', 'repeat.detail.monthly',
    'weekday.mon', 'weekday.tue', 'weekday.wed', 'weekday.thu', 'weekday.fri', 'weekday.sat', 'weekday.sun',
    'panel.waitingOne', 'panel.waitingMany', 'panel.accepted', 'dock.accepted', 'dock.acceptedLate',
  ]) used.add(key)

  assert.ok(used.size >= 100, 'the scan finds every literal key the bundle uses')
  for (const key of used) {
    assert.ok(key in en, 'locale/en.json is missing ' + key)
    assert.ok(key in zh, 'locale/zh.json is missing ' + key)
  }
  for (const prefix of ['panel.', 'editor.']) {
    assert.ok(Object.keys(en).some(key => key.startsWith(prefix)), 'the tab strings live under ' + prefix)
    assert.ok(Object.keys(zh).some(key => key.startsWith(prefix)), 'the Chinese strings live under ' + prefix)
  }
})

test('the tab opens itself and Automation tasks through the layout service', async () => {
  const plugin = await loadBundle()
  const opened = []
  applyPlugin(plugin, { selectPanel: id => opened.push(id) })
  plugin.__internals.openPanel()
  plugin.__internals.openTasksPanel()
  assert.deepEqual(opened, ['scheduled-messages', 'schedules'])
})

test('the workspace filter resolves the last open conversation to its workspace', async () => {
  const internals = await loadInternals()
  const targets = {
    workspaces: [
      { id: 'ws-1', title: 'dsh-plugins', path: 'C:/repo/plugins', sessions: [{ id: 's-1', label: 'PR review' }] },
      { id: 'ws-2', title: 'other', path: 'C:/repo/other', sessions: [] },
      { title: 'no id', path: 'C:/nowhere', sessions: [{ id: 's-2', label: 'x' }] },
    ],
  }
  assert.deepEqual(internals.resolveWorkspaceFilter(targets, 's-1'), {
    workspaceId: 'ws-1',
    workspaceTitle: 'dsh-plugins',
  })
  assert.equal(internals.resolveWorkspaceFilter(targets, 's-2'), null, 'a workspace without an id cannot filter')
  assert.equal(internals.resolveWorkspaceFilter(targets, 's-missing'), null)
  assert.equal(internals.resolveWorkspaceFilter(targets, null), null)
  assert.equal(internals.resolveWorkspaceFilter(null, 's-1'), null)

  assert.equal(
    internals.listAllUrl({ kind: 'workspace', workspaceId: 'ws 1/x' }),
    '/api/dsh-scheduled-message/list-all?scope=workspace&workspaceId=ws%201%2Fx',
  )
  assert.equal(internals.listAllUrl({ kind: 'all' }), '/api/dsh-scheduled-message/list-all?scope=all')
  assert.equal(internals.listAllUrl(null), '/api/dsh-scheduled-message/list-all?scope=all')
})

test('the repeating group only appears when the automation service reports tasks', async () => {
  const internals = await loadInternals()
  assert.deepEqual(internals.repeatingView(null), { show: false, items: [] })
  assert.equal(internals.repeatingView({ available: false, items: [{ id: 'r1', title: 'x' }] }).show, false)
  assert.equal(internals.repeatingView({ available: true, items: [] }).show, false)

  const view = internals.repeatingView({
    available: true,
    items: [
      { id: 'r1', title: 'Daily standup', rrule: 'DTSTART;TZID=UTC:20261116T090000\nRRULE:FREQ=DAILY' },
      { id: 'r2', title: 'Weekly review' },
      { id: 'r3', title: '   ' },
      null,
    ],
  })
  assert.equal(view.show, true)
  assert.deepEqual(view.items, [
    { id: 'r1', title: 'Daily standup', rrule: 'DTSTART;TZID=UTC:20261116T090000\nRRULE:FREQ=DAILY' },
    { id: 'r2', title: 'Weekly review', rrule: null },
  ], 'a row without a rule still renders, a blank title does not')
})

test('a composer seat records the open conversation for the workspace filter', async () => {
  const plugin = await loadBundle()
  const { registrations, en } = applyPlugin(plugin)
  const button = registrations.find(item => item.entry.name === 'conversation.input.right')
  const mount = sessionId => button.component({
    t: translate(en),
    dsmSessionId: sessionId,
    inputActions: { setDraft: noop, removeAttachment: noop },
  })
  mount('session-42')
  assert.equal(plugin.__internals.openSessionId(), 'session-42')
  mount('session-77')
  assert.equal(plugin.__internals.openSessionId(), 'session-77', 'the newest conversation wins')
})

test('the editor paints a loading state before its record arrives', async () => {
  const plugin = await loadBundle()
  const internals = plugin.__internals
  const t = translate(JSON.parse(read('locale/en.json')))
  globalThis.document = { activeElement: null, visibilityState: 'visible', addEventListener: noop, removeEventListener: noop, querySelectorAll: () => [] }
  globalThis.window = { ...globalThis.window, innerHeight: 800, addEventListener: noop, removeEventListener: noop }
  // First paint: no record, no draft, no instant. This used to throw while
  // formatting the summary and blanked the whole tab on the first click.
  const tree = internals.EditorSheet({
    t,
    zone: 'Asia/Hong_Kong',
    locale: 'en',
    messageId: 'msg-1',
    opener: null,
    onClose: noop,
    onNotice: noop,
  })
  const classNames = []
  const walk = node => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) {
      for (const child of node) walk(child)
      return
    }
    if (typeof node !== 'object') return
    if (typeof node.props?.className === 'string') classNames.push(node.props.className)
    walk(node.children)
  }
  walk(tree)
  assert.ok(classNames.includes('dsm-sheet'), 'the sheet mounts')
  assert.ok(classNames.some(name => name.includes('dsm-loading')), 'a loading state shows until /get answers')
  assert.ok(!classNames.some(name => name.includes('dsm-summary')), 'no summary is formatted without an instant')
})


test('a destructive question is a blocking alertdialog, not an inline strip', async () => {
  const plugin = await loadBundle()
  const internals = plugin.__internals
  const en = JSON.parse(read('locale/en.json'))
  globalThis.document = { activeElement: null, body: {}, querySelectorAll: () => [] }
  const answers = []
  const tree = internals.ConfirmDialog({
    t: translate(en),
    title: en['editor.discard'],
    body: en['editor.discardBody'],
    confirmLabel: en['editor.discardYes'],
    cancelLabel: en['editor.discardNo'],
    busy: false,
    onConfirm: () => answers.push('discard'),
    onCancel: () => answers.push('keep'),
  })

  const nodes = []
  const walk = node => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) {
      for (const child of node) walk(child)
      return
    }
    if (typeof node !== 'object') return
    nodes.push(node)
    walk(node.children)
  }
  walk(tree)

  const dialog = nodes.find(node => node.props?.role === 'alertdialog')
  assert.ok(dialog !== undefined, 'the question renders as an alertdialog')
  assert.equal(dialog.props['aria-modal'], 'true')
  assert.ok(nodes.some(node => node.props?.className === 'dsm-confirm-mark'), 'a warning mark carries the weight')
  assert.ok(nodes.some(node => node.type === 'h2' && node.children?.[0] === en['editor.discard']), 'the title asks the question')

  const buttons = nodes.filter(node => node.type === 'button')
  assert.equal(buttons.length, 2, 'two answers, no third way out')
  assert.ok(String(buttons[0].props.className).includes('dsm-btn-ghost'), 'the safe answer stays quiet')
  assert.equal(buttons[0].children?.[0], en['editor.discardNo'])
  assert.ok(String(buttons[1].props.className).includes('dsm-btn-danger'), 'the destructive answer is filled red')
  assert.equal(buttons[1].children?.[0], en['editor.discardYes'])

  dialog.props.onKeyDown({ key: 'Escape', preventDefault: noop, stopPropagation: noop })
  assert.deepEqual(answers, ['keep'], 'Escape keeps the draft')
  buttons[1].props.onClick()
  assert.deepEqual(answers, ['keep', 'discard'])
})

test('the scheduled flash belongs to one conversation and dies with the record', async () => {
  const plugin = await loadBundle()
  const internals = plugin.__internals
  internals.setToast('session-a', 'Scheduled for Nov 15, 2026, 4:10 PM')
  assert.equal(internals.toastFor('session-a'), 'Scheduled for Nov 15, 2026, 4:10 PM')
  assert.equal(internals.toastFor('session-b'), null, 'another conversation never inherits the flash')
  internals.clearToast()
  assert.equal(internals.toastFor('session-a'), null, 'deleting the record drops the flash at once')
})

test('a settled record is reported as accepted, never as sent', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const zh = JSON.parse(read('locale/zh.json'))

  assert.equal(internals.settledLabelKey({ late: false }), 'dock.accepted')
  assert.equal(internals.settledLabelKey({ late: true }), 'dock.acceptedLate')
  assert.equal(internals.settledLabelKey(null), 'dock.accepted')
  for (const key of ['dock.accepted', 'dock.acceptedLate', 'panel.accepted', 'panel.acceptedLate']) {
    assert.ok(key in en, 'English declares ' + key)
    assert.ok(key in zh, 'Chinese declares ' + key)
  }
  for (const gone of ['dock.sent', 'dock.sentLate', 'panel.sent', 'panel.sentLate']) {
    assert.equal(gone in en, false, 'the completion claim ' + gone + ' is gone')
    assert.equal(gone in zh, false, 'the completion claim ' + gone + ' is gone in Chinese')
  }

  // The trailing group keeps its 24 h window; only its claim changes.
  const now = Date.parse('2026-11-15T08:00:00.000Z')
  const groups = internals.buildGroups([
    makeRecord({ id: 'f', status: 'sent', dueAt: '2026-11-14T09:00:00.000Z', sentAt: '2026-11-15T06:00:00.000Z' }),
  ], now, UTC, 'en')
  assert.equal(groups[0].kind, 'sent', 'the group is still the trailing one')
  assert.equal(groups[0].heading.key, 'panel.accepted')
  assert.notEqual(groups[0].heading.key, 'panel.sent')
  // No label anywhere in the card model claims a completed turn.
  const model = internals.cardModel(
    makeRecord({ id: 'g', status: 'sent', dueAt: '2026-11-14T09:00:00.000Z', sentAt: '2026-11-15T06:00:00.000Z', late: true }),
    UTC,
    null,
  )
  assert.equal(model.sent, true, 'the record is settled')
  assert.equal(model.sending, false)
  assert.equal(model.late, true)
})

test('the compose dialog offers a new conversation only for a resolvable workspace', async () => {
  const internals = await loadInternals()
  const targets = {
    workspaces: [
      { id: 'ws-a', title: 'Workspace A', path: 'C:/work/a', sessions: [{ id: 'session-a' }, { id: 'session-b' }] },
      { id: '', title: 'Nameless', path: 'C:/work/c', sessions: [{ id: 'session-c' }] },
    ],
  }

  const own = internals.destinationChoices(targets, 'session-a')
  assert.deepEqual(own.sessionTarget, { kind: 'session', sessionId: 'session-a' }, 'this conversation is always offered')
  assert.deepEqual(own.newTarget, { kind: 'new', cwd: 'C:/work/a', workspaceId: 'ws-a' },
    'a new conversation reuses the editor target shape')
  assert.equal(own.workspaceTitle, 'Workspace A')
  assert.equal(own.unavailable, false)
  assert.equal(own.defaultChoice, 'new', 'a new conversation is what the dialog lands on')

  const unknown = internals.destinationChoices(targets, 'session-zzz')
  assert.deepEqual(unknown.sessionTarget, { kind: 'session', sessionId: 'session-zzz' },
    'the current conversation stays selectable')
  assert.equal(unknown.newTarget, null, 'an unresolvable conversation never guesses a path')
  assert.equal(unknown.unavailable, true)
  assert.equal(unknown.defaultChoice, 'session', 'without a workspace the dialog falls back to this conversation')

  const nameless = internals.destinationChoices(targets, 'session-c')
  assert.equal(nameless.newTarget, null, 'a workspace without an id cannot be addressed')
  assert.equal(nameless.unavailable, true)

  const loading = internals.destinationChoices(null, 'session-a')
  assert.equal(loading.newTarget, null)
  assert.equal(loading.unavailable, true, 'an unloaded target list disables the option')
  assert.equal(loading.defaultChoice, 'session', 'an unloaded target list does not promise a new conversation')
})

/**
 * Build one normalized `/targets` snapshot for the destination-freshness tests.
 * @param workspaces - workspace rows; a default private copy is used when omitted.
 * @returns the snapshot.
 */
function destinationSnapshot(workspaces, extra = {}) {
  return { workspaces, registryAvailable: true, ...extra }
}

/** One workspace row for destination-freshness tests. */
function destinationWorkspace(id, title, path, sessionIds) {
  return { id, title, path, sessions: sessionIds.map(sessionId => ({ id: sessionId })) }
}

/**
 * Fake `/targets` loader whose each call gets its own controllable promise.
 * @returns `{ calls, load }`, where each call records force/sessionId and exposes resolve/reject.
 */
function controlledTargetLoader() {
  const calls = []
  const load = (force, sessionId) => {
    const gate = deferred()
    calls.push({ force, sessionId, ...gate })
    return gate.promise
  }
  return { calls, load }
}

test('a cached snapshot missing the session forces one refresh and adopts fresh workspace identity', async () => {
  const internals = await loadInternals()
  internals.targetCache.value = destinationSnapshot([
    destinationWorkspace('ws-old', 'Old workspace', 'C:/old', ['session-old']),
  ])
  const fake = controlledTargetLoader()
  const monitor = internals.createDestinationMonitor({ sessionId: 'session-new', load: fake.load, autoStart: false })
  assert.equal(fake.calls.length, 0, 'construction alone does not fetch')
  monitor.start()
  assert.equal(fake.calls.length, 1, 'opening triggers exactly one forced refresh')
  assert.equal(fake.calls[0].force, true, 'the dialog never trusts the cached snapshot as its final answer')
  assert.equal(fake.calls[0].sessionId, 'session-new', 'the lookup names the current conversation')
  assert.equal(monitor.getSnapshot().status, 'loading')

  fake.calls[0].resolve(destinationSnapshot([
    destinationWorkspace('ws-new', 'Refreshed workspace', 'C:/refreshed', ['session-new']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  const ready = monitor.getSnapshot()
  assert.equal(ready.status, 'ready')
  assert.equal(ready.unavailable, false)
  assert.equal(ready.hintKey, null)
  assert.equal(ready.canPickNew, true)
  assert.equal(ready.choice, 'new', 'the auto-default lands on the refreshed workspace')
  assert.deepEqual(ready.newTarget, { kind: 'new', cwd: 'C:/refreshed', workspaceId: 'ws-new' })
  assert.equal(ready.workspaceTitle, 'Refreshed workspace')
  assert.equal(ready.workspacePath, 'C:/refreshed')
  assert.equal(fake.calls.length, 1, 'a successful refresh does not loop')
  monitor.stop()
})

test('a fresh answer that moves or removes a cached session wins over the stale destination', async () => {
  const internals = await loadInternals()
  const stale = destinationSnapshot([
    destinationWorkspace('ws-stale', 'Stale workspace', 'C:/stale', ['session-new']),
  ])
  internals.targetCache.value = stale

  const movedLoader = controlledTargetLoader()
  const moved = internals.createDestinationMonitor({ sessionId: 'session-new', load: movedLoader.load, autoStart: false })
  moved.start()
  assert.equal(moved.getSnapshot().newTarget, null, 'the stale cached destination is not shown while revalidating')
  const movedGate = movedLoader.calls[0]
  // Patch the answer to a different workspace before resolving the live fetch.
  movedGate.resolve(destinationSnapshot([
    destinationWorkspace('ws-moved', 'Moved workspace', 'C:/moved', ['session-new']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  assert.deepEqual(moved.getSnapshot().newTarget, { kind: 'new', cwd: 'C:/moved', workspaceId: 'ws-moved' },
    'the fresh workspace wins')
  assert.equal(moved.getSnapshot().workspaceTitle, 'Moved workspace')
  moved.stop()

  const removedLoader = controlledTargetLoader()
  const removed = internals.createDestinationMonitor({ sessionId: 'session-new', load: removedLoader.load, autoStart: false })
  removed.start()
  removedLoader.calls[0].resolve(destinationSnapshot([
    destinationWorkspace('ws-stale', 'Stale workspace', 'C:/stale', ['session-other']),
  ]))
  await tick()
  const gone = removed.getSnapshot()
  assert.equal(gone.status, 'ready')
  assert.equal(gone.unavailable, true, 'only the fresh answer establishes a genuine no-workspace state')
  assert.equal(gone.choice, 'session')
  assert.deepEqual(gone.chosenTarget, { kind: 'session', sessionId: 'session-new' })
  assert.equal(gone.newTarget, null, 'no stale new-conversation destination survives')
  removed.stop()
})

test('pending revalidation is honest and This conversation stays selectable', async () => {
  const internals = await loadInternals()
  const fake = controlledTargetLoader()
  const monitor = internals.createDestinationMonitor({ sessionId: 'session-new', load: fake.load, autoStart: false })
  monitor.start()
  const pending = monitor.getSnapshot()
  assert.equal(pending.status, 'loading')
  assert.equal(pending.hintKey, 'dialog.checkingDestination')
  assert.notEqual(pending.hintKey, 'dialog.newUnavailable', 'pending data never claims the workspace is missing')
  assert.equal(pending.unavailable, false)
  assert.equal(pending.choice, 'session')
  assert.deepEqual(pending.sessionTarget, { kind: 'session', sessionId: 'session-new' })
  assert.equal(pending.canSubmit, false, 'the default destination cannot be saved before it resolves')
  assert.equal(pending.newTarget, null)
  assert.equal(pending.canPickNew, false)
  monitor.stop()

  const automatic = controlledTargetLoader()
  const second = internals.createDestinationMonitor({ sessionId: 'session-new', load: automatic.load, autoStart: false })
  second.start()
  automatic.calls[0].resolve(destinationSnapshot([
    destinationWorkspace('ws-a', 'Workspace A', 'C:/work/a', ['session-new']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  assert.equal(second.getSnapshot().choice, 'new', 'without an explicit pick the default updates to New')
  assert.equal(second.getSnapshot().canSubmit, true)
  second.stop()
})

test('an explicit destination pick stays sticky across refreshes and typing', async () => {
  const internals = await loadInternals()
  const fake = controlledTargetLoader()
  const monitor = internals.createDestinationMonitor({ sessionId: 'session-new', load: fake.load, autoStart: true })
  fake.calls[0].resolve(destinationSnapshot([
    destinationWorkspace('ws-a', 'Workspace A', 'C:/work/a', ['session-new']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  assert.equal(monitor.getSnapshot().choice, 'new')
  assert.equal(monitor.pick('session'), true)
  assert.equal(monitor.getSnapshot().choice, 'session')
  monitor.refresh()
  assert.equal(monitor.getSnapshot().status, 'loading')
  assert.equal(monitor.getSnapshot().picked, 'session', 'the explicit pick survives the pending refresh')
  fake.calls[1].resolve(destinationSnapshot([
    destinationWorkspace('ws-a', 'Workspace A', 'C:/work/a', ['session-new']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  assert.equal(monitor.getSnapshot().choice, 'session', 'a late successful refresh never overrides the pick')
  assert.deepEqual(monitor.getSnapshot().chosenTarget, { kind: 'session', sessionId: 'session-new' })

  assert.equal(monitor.pick('new'), true)
  monitor.refresh()
  assert.equal(monitor.getSnapshot().choice, 'new', 'the explicit New choice stays visible while revalidating')
  assert.equal(monitor.getSnapshot().canPickNew, false, 'no unresolved target is offered during that revalidation')
  assert.equal(monitor.getSnapshot().canSubmit, false, 'submission waits for fresh coordinates')
  fake.calls[2].resolve(destinationSnapshot([
    destinationWorkspace('ws-a', 'Workspace A renamed', 'C:/work/a2', ['session-new']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  const pickedNew = monitor.getSnapshot()
  assert.equal(pickedNew.choice, 'new', 'an explicit New pick also stays sticky')
  assert.deepEqual(pickedNew.chosenTarget, { kind: 'new', cwd: 'C:/work/a2', workspaceId: 'ws-a' },
    'the new target uses fresh coordinates rather than stale ones')
  monitor.stop()
})

test('refresh without the session shows the honest hint once and only explicit events refetch', async () => {
  const internals = await loadInternals()
  const fake = controlledTargetLoader()
  const monitor = internals.createDestinationMonitor({ sessionId: 'session-new', load: fake.load, autoStart: true })
  fake.calls[0].resolve(destinationSnapshot([
    destinationWorkspace('ws-a', 'Workspace A', 'C:/work/a', ['session-other']),
  ], { sessionResolution: 'not-found' }))
  await tick()
  const missing = monitor.getSnapshot()
  assert.equal(missing.status, 'ready')
  assert.equal(missing.unavailable, true)
  assert.equal(missing.hintKey, 'dialog.newUnavailable')
  assert.equal(missing.choice, 'session')
  assert.deepEqual(missing.chosenTarget, { kind: 'session', sessionId: 'session-new' })
  await tick(); await tick()
  assert.equal(fake.calls.length, 1, 'a completed answer without the session never retriggers itself')

  monitor.retry()
  assert.equal(fake.calls.length, 2, 'explicit Retry starts one new forced request')
  fake.calls[1].resolve(destinationSnapshot([
    destinationWorkspace('ws-a', 'Workspace A', 'C:/work/a', ['session-other']),
  ], { sessionResolution: 'not-found' }))
  await tick()
  assert.equal(monitor.getSnapshot().hintKey, 'dialog.newUnavailable')
  assert.equal(fake.calls.length, 2)

  monitor.setSession('session-other')
  assert.equal(fake.calls.length, 3, 'a session change starts one new forced request')
  assert.equal(fake.calls[2].sessionId, 'session-other')
  fake.calls[2].resolve(destinationSnapshot([
    destinationWorkspace('ws-a', 'Workspace A', 'C:/work/a', ['session-other']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  assert.equal(monitor.getSnapshot().choice, 'new')
  monitor.stop()
})

test('a rejected targets lookup is a retryable error, never a missing-workspace result', async () => {
  const internals = await loadInternals()
  const fake = controlledTargetLoader()
  const monitor = internals.createDestinationMonitor({ sessionId: 'session-new', load: fake.load, autoStart: true })
  fake.calls[0].reject(Object.assign(new Error('temporary network failure'), { code: 'internal' }))
  await tick()
  const failed = monitor.getSnapshot()
  assert.equal(failed.status, 'error')
  assert.equal(failed.hintKey, 'dialog.targetsError')
  assert.notEqual(failed.hintKey, 'dialog.newUnavailable')
  assert.equal(failed.retryable, true)
  assert.equal(failed.unavailable, false)
  assert.equal(failed.choice, 'session')
  assert.deepEqual(failed.sessionTarget, { kind: 'session', sessionId: 'session-new' })
  assert.equal(failed.canSubmit, true, 'This conversation remains usable while the lookup is broken')
  assert.equal(monitor.pick('new'), false, 'no new-conversation target can be picked from an error')

  monitor.retry()
  assert.equal(fake.calls.length, 2)
  fake.calls[1].resolve(destinationSnapshot([
    destinationWorkspace('ws-a', 'Workspace A', 'C:/work/a', ['session-new']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  const recovered = monitor.getSnapshot()
  assert.equal(recovered.status, 'ready')
  assert.equal(recovered.hintKey, null)
  assert.equal(recovered.choice, 'new')
  monitor.stop()
})

test('target answers are generation-ordered across refreshes, session switches and close', async () => {
  const internals = await loadInternals()
  const fake = controlledTargetLoader()
  const monitor = internals.createDestinationMonitor({ sessionId: 'session-one', load: fake.load, autoStart: true })
  const notifications = []
  monitor.subscribe(() => notifications.push(monitor.getSnapshot().status))
  monitor.refresh()
  assert.equal(fake.calls.length, 2)
  fake.calls[1].resolve(destinationSnapshot([
    destinationWorkspace('ws-newer', 'Newer answer', 'C:/newer', ['session-one']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  assert.equal(monitor.getSnapshot().workspaceTitle, 'Newer answer')
  fake.calls[0].resolve(destinationSnapshot([
    destinationWorkspace('ws-older', 'Older answer', 'C:/older', ['session-one']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  assert.equal(monitor.getSnapshot().workspaceTitle, 'Newer answer', 'the slow older answer is dropped')
  assert.deepEqual(monitor.getSnapshot().newTarget, { kind: 'new', cwd: 'C:/newer', workspaceId: 'ws-newer' })

  monitor.setSession('session-two')
  assert.equal(fake.calls.length, 3)
  assert.equal(fake.calls[2].sessionId, 'session-two')
  fake.calls[1].resolve(destinationSnapshot([
    destinationWorkspace('ws-wrong', 'Wrong session answer', 'C:/wrong', ['session-one']),
  ]))
  await tick()
  assert.equal(monitor.getSnapshot().status, 'loading', 'an old session answer never applies after the switch')
  assert.equal(monitor.getSnapshot().workspaceTitle, '')
  fake.calls[2].resolve(destinationSnapshot([
    destinationWorkspace('ws-two', 'Workspace Two', 'C:/two', ['session-two']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  assert.equal(monitor.getSnapshot().workspaceTitle, 'Workspace Two')
  assert.deepEqual(monitor.getSnapshot().chosenTarget, { kind: 'new', cwd: 'C:/two', workspaceId: 'ws-two' })

  monitor.refresh()
  const pendingAtClose = monitor.getSnapshot()
  const countBeforeClose = fake.calls.length
  const notificationsBeforeClose = notifications.length
  monitor.stop()
  fake.calls[countBeforeClose - 1].resolve(destinationSnapshot([
    destinationWorkspace('ws-late', 'Late closed answer', 'C:/late', ['session-two']),
  ], { sessionResolution: 'resolved' }))
  await tick()
  assert.equal(notifications.length, notificationsBeforeClose, 'a stopped dialog emits no state update')
  assert.equal(monitor.getSnapshot(), pendingAtClose, 'a stopped dialog keeps its last snapshot object')
  assert.equal(pendingAtClose.status, 'loading')

  const broken = controlledTargetLoader()
  const closed = internals.createDestinationMonitor({ sessionId: 'session-three', load: broken.load, autoStart: true })
  const seen = []
  closed.subscribe(() => seen.push(closed.getSnapshot().status))
  closed.stop()
  broken.calls[0].reject(new Error('late failure after close'))
  await tick()
  assert.deepEqual(seen, [], 'a late rejection after unmount updates nothing')
})

test('unavailable and plain-empty registries are honest; genuine no-workspace keeps the old hint', async () => {
  const internals = await loadInternals()
  assert.deepEqual(internals.targetsCheckState({ workspaces: [], registryAvailable: false }, 'session-a'),
    { state: 'error', code: 'workspace-registry-unavailable' })
  assert.deepEqual(internals.targetsCheckState({ workspaces: [] }, 'session-a'),
    { state: 'error', code: 'targets-unconfirmed' })
  assert.deepEqual(internals.targetsCheckState({ workspaces: [], registryAvailable: true }, 'session-a'),
    { state: 'ready' })
  assert.deepEqual(internals.targetsCheckState({
    workspaces: [destinationWorkspace('ws-a', 'A', 'C:/a', ['session-a'])],
    registryAvailable: true,
    sessionResolution: 'ambiguous',
  }, 'session-a'), { state: 'error', code: 'targets-ambiguous' })
  assert.deepEqual(internals.targetsCheckState({
    workspaces: [destinationWorkspace('ws-a', 'A', 'C:/a', ['session-a'])],
    registryAvailable: true,
    sessionResolution: 'unavailable',
  }, 'session-a'), { state: 'error', code: 'targets-unavailable' })

  const noWorkspace = internals.destinationUiState(destinationSnapshot([]), 'session-a', 'ready', null, null)
  assert.equal(noWorkspace.status, 'ready')
  assert.equal(noWorkspace.unavailable, true)
  assert.equal(noWorkspace.hintKey, 'dialog.newUnavailable')
  assert.equal(noWorkspace.choice, 'session')
  assert.equal(noWorkspace.canSubmit, true)

  const genuineNone = internals.destinationUiState(destinationSnapshot([
    destinationWorkspace('ws-a', 'A', 'C:/a', ['session-other']),
  ]), 'session-a', 'ready', null, null)
  assert.equal(genuineNone.unavailable, true)
  assert.equal(genuineNone.hintKey, 'dialog.newUnavailable')
  assert.deepEqual(genuineNone.chosenTarget, { kind: 'session', sessionId: 'session-a' })

  const fake = controlledTargetLoader()
  const monitor = internals.createDestinationMonitor({ sessionId: 'session-a', load: fake.load, autoStart: true })
  fake.calls[0].resolve({ workspaces: [], registryAvailable: false })
  await tick()
  assert.equal(monitor.getSnapshot().status, 'error')
  assert.equal(monitor.getSnapshot().hintKey, 'dialog.targetsError')
  assert.equal(monitor.getSnapshot().unavailable, false)
  monitor.stop()
})

test('destinations that already worked keep New as default and This conversation always usable', async () => {
  const internals = await loadInternals()
  const snapshot = destinationSnapshot([
    destinationWorkspace('ws-a', 'Workspace A', 'C:/work/a', ['session-a']),
  ], { sessionResolution: 'listed' })
  const ready = internals.destinationUiState(snapshot, 'session-a', 'ready', null, null)
  assert.equal(ready.newTarget !== null, true)
  assert.equal(ready.choice, 'new')
  assert.equal(ready.defaultChoice, 'new')
  assert.equal(ready.hintKey, null)
  assert.equal(ready.canSubmit, true)
  assert.deepEqual(ready.sessionTarget, { kind: 'session', sessionId: 'session-a' })
  const explicit = internals.destinationUiState(snapshot, 'session-a', 'ready', null, 'session')
  assert.equal(explicit.choice, 'session')
  assert.deepEqual(explicit.chosenTarget, { kind: 'session', sessionId: 'session-a' })
  assert.equal(explicit.canSubmit, true)
  assert.equal(explicit.newTarget !== null, true, 'the other option remains offered')
  const error = internals.destinationUiState(null, 'session-a', 'error', { code: 'internal' }, null)
  assert.equal(error.status, 'error')
  assert.equal(error.canSubmit, true)
  assert.deepEqual(error.sessionTarget, { kind: 'session', sessionId: 'session-a' })
})

test('forced target loads are distinct and stale or failed answers never overwrite the newest cache', async () => {
  const internals = await loadInternals()
  const env = installBrowserEnv()
  const first = deferred()
  const second = deferred()
  const calls = []
  const stub = installFetch(async (call) => {
    calls.push(call)
    if (calls.length === 1) return first.promise
    if (calls.length === 2) return second.promise
    if (calls.length === 3) throw Object.assign(new Error('HTTP 503'), { code: 'internal' })
    if (calls.length === 5) return okEnvelope({})
    return okEnvelope(destinationSnapshot([
      destinationWorkspace('ws-recovered', 'Recovered', 'C:/recovered', ['session-3']),
    ], { sessionResolution: 'resolved' }))
  })
  try {
    const p1 = internals.loadTargets(true, 'session one')
    const p2 = internals.loadTargets(true, 'session two')
    assert.equal(calls.length, 2, 'two forced callers start two distinct requests')
    assert.equal(calls[0].url, '/api/dsh-scheduled-message/targets?sessionId=session%20one')
    assert.equal(calls[1].url, '/api/dsh-scheduled-message/targets?sessionId=session%20two')
    second.resolve(okEnvelope(destinationSnapshot([
      destinationWorkspace('ws-new', 'Newest', 'C:/new', ['session-2']),
    ], { sessionResolution: 'listed' })))
    await p2
    assert.equal(internals.targetCache.value.workspaces[0].title, 'Newest')
    first.resolve(okEnvelope(destinationSnapshot([
      destinationWorkspace('ws-old', 'Older', 'C:/old', ['session-1']),
    ], { sessionResolution: 'listed' })))
    await p1
    assert.equal(internals.targetCache.value.workspaces[0].title, 'Newest', 'the older forced answer does not replace the newer cache')

    const cached = await internals.loadTargets()
    assert.equal(cached, internals.targetCache.value, 'non-forced callers still reuse the cached good value')
    assert.equal(calls.length, 2)

    await assert.rejects(internals.loadTargets(true, 'session-3'), /HTTP 503/)
    assert.equal(internals.targetCache.value.workspaces[0].title, 'Newest', 'a failure is not cached as empty success')
    assert.ok(internals.targetCache.error !== null)
    const recovered = await internals.loadTargets(true, 'session-3')
    assert.equal(calls.length, 4)
    assert.equal(recovered.workspaces[0].title, 'Recovered')
    assert.equal(internals.targetCache.error, null)
    assert.throws(() => internals.normalizeTargets({}), /invalid/i)
    await assert.rejects(internals.loadTargets(true, 'session-4'), /invalid/i)
    assert.equal(internals.targetCache.loading, false, 'a malformed answer releases the loading state')
    assert.equal(internals.targetCache.value.workspaces[0].title, 'Recovered', 'a malformed answer never replaces the last good snapshot')
    assert.ok(internals.targetCache.error !== null, 'a malformed answer is retained as an error, not an empty success')
    const retriedByCaller = await internals.loadTargets()
    assert.equal(calls.length, 6, 'a non-forced caller retries after a failed cache instead of trusting the old value as fresh')
    assert.equal(retriedByCaller.workspaces[0].title, 'Recovered')
    assert.equal(internals.targetCache.error, null)
  } finally {
    stub.restore()
    env.restore()
  }
})

test('ScheduleDialog wiring shows checking, honors explicit picks through typing, saves fresh target and retries errors', async () => {
  const hooks = createHookHarness()
  const plugin = await loadBundle({ react: hooks.react })
  const env = installBrowserEnv()
  const gates = [deferred(), deferred(), deferred()]
  const calls = []
  const stub = installFetch(async (call) => {
    calls.push(call)
    const gate = gates[calls.length - 1]
    if (gate === undefined) throw new Error('unexpected targets request')
    return gate.promise
  })
  const en = JSON.parse(read('locale/en.json'))
  const t = translate(en)
  const submitted = []
  const baseProps = {
    t,
    zone: 'UTC',
    mode: 'create',
    initial: undefined,
    repeatLocked: false,
    previewText: 'Initial draft',
    attachmentCount: 0,
    modelName: undefined,
    others: [],
    onClose: noop,
    onSubmit: async (plan) => { submitted.push(plan) },
  }
  try {
    let tree = hooks.mount(plugin.__internals.ScheduleDialog, { ...baseProps, sessionId: 'session-new' })
    assert.equal(calls.length, 1, 'mounting the dialog forces one targets lookup')
    assert.match(calls[0].url, /\/targets\?sessionId=session-new$/)
    assert.ok(findNodeByText(tree, en['dialog.checkingDestination']), 'pending state is visible')
    assert.equal(findNodeByText(tree, en['dialog.newUnavailable']), undefined, 'pending state never shows the false missing hint')
    assert.equal(findButtonByText(tree, 'New conversation').props.disabled, true, 'New waits for fresh data')
    assert.equal(findButtonByText(tree, 'This conversation').props.disabled, false, 'This conversation remains selectable')
    assert.equal(nodesOf(tree).find(node => node.props?.className?.includes?.('dsm-btn-primary')).props.disabled, true,
      'Schedule is blocked until the destination can no longer change')

    findButtonByText(tree, 'This conversation').props.onClick()
    tree = hooks.rerender()
    assert.equal(findButtonByText(tree, 'This conversation').props['aria-pressed'], true, 'explicit This pick is stored')
    gates[0].resolve(okEnvelope(destinationSnapshot([
      destinationWorkspace('ws-fresh', 'Fresh workspace', 'C:/fresh', ['session-new']),
    ], { sessionResolution: 'resolved' })))
    tree = await flushAsync(hooks)
    const newButton = () => findButtonByText(tree, 'New conversation')
    assert.equal(newButton().props.disabled, false, 'New is enabled after fresh data arrives')
    assert.equal(newButton().props.title, 'Fresh workspace — C:/fresh', 'the control exposes fresh title and path')
    assert.equal(newButton().props['aria-pressed'], false, 'the explicit This pick is not overridden by the default')
    assert.equal(findNodeByText(tree, en['dialog.checkingDestination']), undefined)
    assert.equal(findNodeByText(tree, en['dialog.newUnavailable']), undefined)
    assert.equal(nodesOf(tree).find(node => node.props?.className?.includes?.('dsm-btn-primary')).props.disabled, false,
      'Schedule is usable once resolved')

    newButton().props.onClick()
    tree = hooks.rerender()
    assert.equal(newButton().props['aria-pressed'], true, 'explicit New pick is stored')
    tree = hooks.rerender({ ...baseProps, previewText: 'Typed more words', sessionId: 'session-new' })
    assert.equal(newButton().props['aria-pressed'], true, 'typing does not overwrite the explicit pick')
    await nodesOf(tree).find(node => node.props?.className?.includes?.('dsm-btn-primary')).props.onClick()
    assert.equal(submitted.length, 1)
    assert.deepEqual(submitted[0].target, { kind: 'new', cwd: 'C:/fresh', workspaceId: 'ws-fresh' },
      'the submitted destination is the freshly resolved one')

    hooks.unmount()
    tree = hooks.mount(plugin.__internals.ScheduleDialog, { ...baseProps, sessionId: 'session-error', previewText: 'Error draft' })
    assert.equal(calls.length, 2)
    gates[1].reject(Object.assign(new Error('HTTP 503'), { code: 'internal' }))
    tree = await flushAsync(hooks)
    assert.ok(findNodeByText(tree, en['dialog.targetsError']), 'the distinct retryable error copy is visible')
    assert.equal(findNodeByText(tree, en['dialog.newUnavailable']), undefined, 'an error is not called a missing workspace')
    assert.equal(findButtonByText(tree, 'This conversation').props['aria-pressed'], true, 'the error falls back to the usable current conversation')
    const retry = findButtonByText(tree, 'Retry')
    assert.ok(retry !== undefined, 'the error offers Retry')
    retry.props.onClick()
    tree = hooks.rerender()
    assert.equal(calls.length, 3, 'Retry forces exactly one new lookup')
    assert.ok(findNodeByText(tree, en['dialog.checkingDestination']))
    gates[2].resolve(okEnvelope(destinationSnapshot([
      destinationWorkspace('ws-recovered', 'Recovered workspace', 'C:/recovered', ['session-error']),
    ], { sessionResolution: 'resolved' })))
    tree = await flushAsync(hooks)
    assert.equal(findNodeByText(tree, en['dialog.targetsError']), undefined)
    assert.equal(findButtonByText(tree, 'New conversation').props.disabled, false)
    assert.equal(findButtonByText(tree, 'New conversation').props['aria-pressed'], true, 'after retry the auto-default is New')
  } finally {
    hooks.unmount()
    stub.restore()
    env.restore()
  }
})

// ---------------------------------------------------------------- auto-continue UI

/** Flatten a fake React tree into an array of elements for lookup. */
function nodesOf(root) {
  const out = []
  const walk = (node) => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) {
      for (const child of node) walk(child)
      return
    }
    if (typeof node !== 'object') return
    if (typeof node.type === 'function') {
      walk(node.type(node.props ?? {}))
      return
    }
    out.push(node)
    walk(node.children)
  }
  walk(root)
  return out
}

test('auto-continue view follows the guard lifecycle and never hides attention', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const zh = JSON.parse(read('locale/zh.json'))
  const sentAt = '2026-11-15T07:00:00.000Z'
  const guard = (autoContinue, overrides = {}) => makeRecord({ status: 'sent', sentAt, autoContinue, ...overrides })

  assert.equal(internals.autoContinueView(makeRecord({})), null, 'a record without a guard has no tag')
  assert.equal(internals.autoContinueView(makeRecord({ status: 'cancelled', autoContinue: { max: 1, attempts: 0, state: 'armed' } })), null,
    'a cancelled delivery shows no auto-continue tag')
  assert.deepEqual(
    internals.autoContinueView(makeRecord({ status: 'pending', autoContinue: { max: 2, attempts: 0, state: 'armed' } })),
    { state: 'planned', key: 'auto.planned', params: { max: 2 }, tone: 'muted' },
    'a pending guarded message advertises its budget before delivery',
  )
  assert.deepEqual(
    internals.autoContinueView(guard({ max: 3, attempts: 0, state: 'armed' })),
    { state: 'armed', key: 'auto.statusArmed', params: { max: 3 }, tone: 'active' },
  )
  assert.deepEqual(
    internals.autoContinueView(guard({ max: 2, attempts: 0, state: 'waiting', nextAttemptAt: '2026-11-15T07:00:15.000Z' })),
    {
      state: 'waiting',
      key: 'auto.statusWaiting',
      params: { next: 1, max: 2 },
      tone: 'active',
      nextAttemptAt: '2026-11-15T07:00:15.000Z',
    },
  )
  assert.deepEqual(
    internals.autoContinueView(guard({ max: 3, attempts: 2, state: 'sending' })),
    { state: 'sending', key: 'auto.statusSending', params: { attempt: 2, max: 3 }, tone: 'active' },
  )
  assert.equal(internals.autoContinueView(guard({ max: 2, attempts: 0, state: 'done' })), null,
    'a healthy guarded turn needs no badge')
  assert.deepEqual(
    internals.autoContinueView(guard({ max: 2, attempts: 2, state: 'done' })),
    { state: 'done', key: 'auto.statusDone', params: { attempts: 2 }, tone: 'done' },
  )
  assert.deepEqual(
    internals.autoContinueView(guard({ max: 1, attempts: 1, state: 'exhausted', failureCode: 'TRANSPORT' })),
    { state: 'exhausted', key: 'auto.statusExhausted', params: { attempts: 1, max: 1 }, tone: 'warn' },
  )
  assert.deepEqual(
    internals.autoContinueView(guard({ max: 1, attempts: 0, state: 'stopped' })),
    { state: 'stopped', key: 'auto.statusStopped', params: { attempts: 0 }, tone: 'muted' },
  )

  const t = translate(en)
  assert.equal(t('auto.once'), 'Once')
  assert.equal(t('auto.times', { count: 3 }), '3 times')
  assert.equal(internals.autoCountLabel(t, 1), 'Once')
  assert.equal(internals.autoCountLabel(t, 5), '5 times')
  for (const key of [
    'auto.planned', 'auto.statusArmed', 'auto.statusWaiting', 'auto.statusSending', 'auto.statusDone',
    'auto.statusExhausted', 'auto.statusStopped', 'dialog.autoContinue', 'dialog.autoContinueHint',
    'dialog.autoContinueRepeat', 'dialog.autoContinueMax', 'dialog.autoContinueDetail', 'dialog.autoContinuePrompt',
    'editor.autoContinue', 'panel.autoContinueGroup', 'panel.continueMore', 'panel.turnOffAuto',
    'panel.noticeContinueMore', 'panel.noticeAutoStopped', 'dock.continueMore', 'dock.turnOffAuto',
  ]) {
    assert.ok(key in en, 'English defines ' + key)
    assert.ok(key in zh, 'Chinese defines ' + key)
  }
})

test('the auto-continue control is off by default, reveals choices when checked and locks under Repeat', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const t = translate(en)
  const changes = []
  const off = nodesOf(internals.AutoContinueControl({ t, value: null, onChange: value => changes.push(value) }))
  assert.equal(off[0].type, 'div')
  assert.ok(off[0].props.className.includes('dsm-repeat'))
  const offInput = off.find(node => node.type === 'input')
  assert.equal(offInput.props.type, 'checkbox')
  assert.equal(offInput.props.checked, false, 'the tick box starts unticked')
  assert.equal(offInput.props.disabled, false)
  assert.equal(off.some(node => node.type === 'select'), false, 'no budget selector while off')
  assert.ok(off.some(node => node.children?.includes?.(en['dialog.autoContinueHint'])))
  offInput.props.onChange({ target: { checked: true } })
  assert.deepEqual(changes, [1], 'ticking selects the default budget of one')

  const picked = []
  const on = nodesOf(internals.AutoContinueControl({ t, value: 3, onChange: value => picked.push(value) }))
  const onInput = on.find(node => node.type === 'input')
  assert.equal(onInput.props.checked, true)
  const select = on.find(node => node.type === 'select')
  assert.equal(select.props.value, '3')
  assert.equal(select.props['aria-label'], en['dialog.autoContinueMax'])
  const options = on.filter(node => node.type === 'option')
  assert.deepEqual(options.map(option => option.props.value), ['1', '2', '3', '5'])
  assert.deepEqual(options.map(option => option.children[0]), ['Once', '2 times', '3 times', '5 times'])
  select.props.onChange({ target: { value: '5' } })
  assert.deepEqual(picked, [5])
  onInput.props.onChange({ target: { checked: false } })
  assert.deepEqual(picked, [5, null])
  const prompt = on.find(node => node.props?.className === 'dsm-auto-prompt')
  assert.equal(prompt.children[0], t('dialog.autoContinuePrompt', { prompt: CONTINUE_PROMPT }))
  assert.ok(prompt.children[0].includes(CONTINUE_PROMPT), 'the exact prompt is shown before the user opts in')

  const locked = nodesOf(internals.AutoContinueControl({ t, value: null, unavailable: true, onChange: noop }))
  const lockedInput = locked.find(node => node.type === 'input')
  assert.equal(lockedInput.props.disabled, true)
  assert.ok(locked.some(node => String(node.props?.className).includes('dsm-check-off')))
  assert.ok(locked.some(node => node.children?.includes?.(en['dialog.autoContinueRepeat'])))
})

test('the compose dialog and pending editor both place the matching tick box', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const t = translate(en)
  const previousDocument = globalThis.document
  globalThis.document = { activeElement: null, body: {}, documentElement: { getAttribute: () => 'en' } }
  try {
    const dialog = internals.ScheduleDialog({
      t,
      zone: 'UTC',
      mode: 'create',
      modelName: undefined,
      initial: undefined,
      repeatLocked: false,
      previewText: 'run the long task',
      attachmentCount: 0,
      destination: null,
      others: [],
      onClose: noop,
      onSubmit: async () => {},
    })
    assert.ok(dialog.props.className.includes('dsm-backdrop'), 'the dialog still renders through its portal')
    const boxes = nodesOf(dialog).filter(node => node.type === 'input' && node.props.type === 'checkbox')
    assert.equal(boxes.length, 2, 'Repeat and Auto-continue are two matching opt-in checkboxes')
    const texts = nodesOf(dialog).flatMap(node => Array.isArray(node.children) ? node.children.filter(child => typeof child === 'string') : [])
    assert.ok(texts.includes(en['dialog.repeat']), 'Repeat keeps its place')
    assert.ok(texts.includes(en['dialog.autoContinue']), 'the new tick box uses the same dialog')
    assert.equal(nodesOf(dialog).some(node => String(node.props?.className).split(' ').includes('dsm-auto-control')), true,
      'the dialog mounts the shared control on the right of the flow')
    assert.equal(nodesOf(dialog).some(node => node.props?.className === 'dsm-auto-prompt'), false,
      'an unticked dialog stays compact')
  } finally {
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }

  // The editor renders the same control from draft.autoMax and sends only a changed budget.
  const guarded = makeRecord({
    status: 'pending',
    autoContinue: { max: 2, attempts: 0, state: 'armed' },
  })
  const draft = internals.draftOf(guarded, UTC)
  assert.equal(draft.autoMax, 2, 'the editor draft reads the record budget')
  assert.equal(internals.buildUpdate(guarded, internals.draftPayload(draft, UTC)), null, 'an untouched guard sends no update')
  assert.equal(internals.buildUpdate(guarded, internals.draftPayload({ ...draft, autoMax: 5 }, UTC)).autoContinue, 5)
  assert.equal(internals.buildUpdate(guarded, internals.draftPayload({ ...draft, autoMax: null }, UTC)).autoContinue, null)
  assert.equal(
    internals.buildUpdate(makeRecord({}), internals.draftPayload(internals.draftOf(makeRecord({}), UTC), UTC)),
    null,
    'an unguarded untouched record sends no update at all',
  )
  const switchedOn = internals.buildUpdate(makeRecord({}), internals.draftPayload({ ...internals.draftOf(makeRecord({}), UTC), autoMax: 1 }, UTC))
  assert.equal(switchedOn.autoContinue, 1, 'ticking the box adds only the chosen budget')
  const source = read('client.src.js')
  assert.ok((source.match(/h\(AutoContinueControl, \{/g) ?? []).length >= 2,
    'both the Schedule dialog and the pending editor mount the shared control')
})

test('the Scheduled tab and composer strip render auto-continue status and attention actions', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const t = translate(en)
  const exhaustedRecord = makeRecord({
    id: 'auto-exhausted',
    status: 'sent',
    sentAt: '2026-11-15T07:00:00.000Z',
    imageCount: 0,
    fileCount: 0,
    autoContinue: {
      max: 1,
      attempts: 1,
      state: 'exhausted',
      failureCode: 'TRANSPORT',
      detail: 'TRANSPORT: socket closed',
    },
  })
  const model = internals.cardModel(exhaustedRecord, UTC, null)
  assert.equal(model.sent, true)
  assert.equal(model.autoInfo.state, 'exhausted')
  let more = 0
  let off = 0
  const card = internals.RecordCard({
    t,
    model,
    busy: false,
    confirming: false,
    onOpen: noop,
    onSendNow: noop,
    onRetry: noop,
    onEdit: noop,
    onAskDelete: noop,
    onDelete: noop,
    onDeleteDismiss: noop,
    onContinueMore: record => {
      assert.equal(record.id, exhaustedRecord.id)
      more += 1
    },
    onStopAuto: record => {
      assert.equal(record.id, exhaustedRecord.id)
      off += 1
    },
  })
  assert.ok(card.props.className.includes('dsm-card-attention'), 'needs-attention is a distinct visible card state')
  assert.equal(card.props.tabIndex, undefined, 'an exhausted accepted card still does not open the pending editor')
  const cardNodes = nodesOf(card)
  assert.ok(cardNodes.some(node => node.props?.className === 'dsm-auto-tag dsm-auto-tag-warn'))
  assert.ok(cardNodes.some(node => node.children?.includes?.('Auto-continue used 1/1 · needs attention')))
  assert.ok(cardNodes.some(node => node.children?.includes?.('TRANSPORT: socket closed')))
  const moreButton = cardNodes.find(node => node.type === 'button' && node.props.title === en['panel.continueMore'])
  const offButton = cardNodes.find(node => node.type === 'button' && node.props.title === en['panel.turnOffAuto'])
  assert.ok(moreButton !== undefined && offButton !== undefined, 'both choices are real buttons')
  moreButton.props.onClick()
  offButton.props.onClick()
  assert.deepEqual({ more, off }, { more: 1, off: 1 })

  const dock = internals.DockRow({
    t,
    locale: 'en',
    zone: UTC,
    item: exhaustedRecord,
    busy: false,
    confirming: false,
    onContinueMore: () => { more += 1 },
    onStopAuto: () => { off += 1 },
  })
  const dockNodes = nodesOf(dock)
  assert.ok(dock.props.className.includes('dsm-dock-row-attention'), 'the strip gives the exhausted guard full contrast')
  assert.ok(dockNodes.some(node => node.children?.includes?.('Auto-continue used 1/1 · needs attention')))
  const dockMore = dockNodes.find(node => node.type === 'button' && node.children?.includes?.(en['dock.continueMore']))
  const dockOff = dockNodes.find(node => node.type === 'button' && node.children?.includes?.(en['dock.turnOffAuto']))
  dockMore.props.onClick()
  dockOff.props.onClick()
  assert.deepEqual({ more, off }, { more: 2, off: 2 })

  const waiting = { ...exhaustedRecord, id: 'auto-waiting', autoContinue: { max: 2, attempts: 0, state: 'waiting', nextAttemptAt: '2026-11-15T07:00:15.000Z' } }
  const waitingCard = nodesOf(internals.RecordCard({
    t, model: internals.cardModel(waiting, UTC, null), busy: false, confirming: false,
    onContinueMore: noop, onStopAuto: noop,
  }))
  assert.ok(waitingCard.some(node => node.children?.includes?.('Auto-continue 1/2 scheduled')))
  assert.equal(waitingCard.some(node => node.props.title === en['panel.continueMore']), false,
    'Continue once more appears only when the budget is exhausted')
  assert.ok(waitingCard.some(node => node.props.title === en['panel.turnOffAuto']), 'an active guard can be turned off')
})

// ---------------------------------------------------------------- follow-up sessions (client)

test('follow-up routes encode scope and every dynamic dictionary key exists in both languages', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const zh = JSON.parse(read('locale/zh.json'))

  assert.equal(internals.followupListUrl(null), '/api/dsh-scheduled-message/followups/list?scope=all')
  assert.equal(
    internals.followupListUrl({ kind: 'workspace', workspaceId: 'ws a/x' }),
    '/api/dsh-scheduled-message/followups/list?scope=workspace&workspaceId=ws%20a%2Fx',
  )
  assert.equal(internals.followupSourcesUrl(), '/api/dsh-scheduled-message/followups/sources')
  assert.equal(
    internals.followupSourcesUrl('session a/b'),
    '/api/dsh-scheduled-message/followups/sources?sessionId=session%20a%2Fb',
  )
  assert.equal(internals.followupActionUrl('cancel'), '/api/dsh-scheduled-message/followups/cancel')
  assert.equal(internals.followupActionUrl('retry'), '/api/dsh-scheduled-message/followups/retry')
  assert.equal(internals.followupActionUrl('dismiss'), '/api/dsh-scheduled-message/followups/dismiss')
  assert.equal(
    internals.clearHistoryUrl({ kind: 'all' }, true),
    '/api/dsh-scheduled-message/clear-history?scope=all&includeFollowups=true',
  )
  assert.equal(
    internals.clearHistoryUrl({ kind: 'workspace', workspaceId: 'ws-1' }, true),
    '/api/dsh-scheduled-message/clear-history?scope=workspace&workspaceId=ws-1&includeFollowups=true',
  )

  const dynamicKeys = [
    ...Object.values(internals.followupErrors),
    ...Object.values(internals.followupFailures),
    ...Object.values(internals.followupTiming),
    ...Object.values(internals.followupWaiting),
    'followups.sourceError.unknownSession',
    'followups.sourceError.archivedSession',
    'followups.sourceError.unsupportedSession',
    'followups.sourceError.invalidSession',
    'followups.sourceError.generic',
    'followups.status.firing',
    'followups.status.started',
    'followups.status.cancelled',
    'followups.status.unknown',
  ]
  for (const key of dynamicKeys) {
    assert.ok(key in en, 'English defines dynamic key ' + key)
    assert.ok(key in zh, 'Chinese defines dynamic key ' + key)
  }
  assert.equal(en['followups.status.started'], 'New session · Message accepted')
  assert.equal(en['followups.status.firing'], 'Starting the new session…')
  for (const value of Object.values(internals.followupWaiting)) {
    assert.equal(/\b(sent|running)\b/i.test(en[value]), false, 'waiting copy makes no delivery claim: ' + value)
  }
  assert.equal(en['followups.status.checking'], 'Checking that work has finished…',
    'the quiet-window wording matches the master table')
  for (const key of ['followups.status.firing', 'followups.status.started', 'followups.status.cancelled']) {
    assert.equal(/\b(sent|running|finished)\b/i.test(en[key]), false, 'status copy makes no false claim: ' + key)
  }
  assert.equal(/sent|running|finished/i.test(en['followups.failure.promptFailed']), false)
  assert.equal(/sent|running|finished/i.test(en['followups.error.generic']), false)
})

test('follow-up status mapping covers every waiting reason, prioritizes input requests and exposes only legal actions', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const t = translate(en)
  const row = (overrides) => ({
    id: 'fu-1',
    status: 'waiting',
    sourceSessionId: 'source-1',
    sourceTitle: 'Fix checkout tests',
    sourceShortId: 'source-1',
    targetWorkspaceId: 'ws-shop',
    targetWorkspaceTitle: 'Shop',
    text: 'Review the changes',
    imageCount: 0,
    fileCount: 0,
    createdAt: '2026-11-15T07:00:00.000Z',
    updatedAt: '2026-11-15T07:00:01.000Z',
    attempt: 0,
    ...overrides,
  })

  for (const reason of internals.followupWaitingPriority) {
    const view = internals.followupView(row({ waitingReason: reason }))
    assert.equal(view.status, 'waiting')
    assert.equal(view.kind, 'active')
    assert.equal(view.key, internals.followupWaiting[reason], reason + ' has a localized line')
    assert.equal(view.actions.cancel, true)
    assert.equal(view.actions.openSource, true)
    assert.equal(view.actions.retry, false)
    assert.equal(view.actions.review, false)
    assert.equal(view.actions.dismiss, false)
    assert.equal(typeof t(view.key), 'string')
  }
  assert.equal(internals.followupView(row({ waitingReason: 'needs-approval' })).tone, 'attention')
  assert.equal(internals.followupView(row({ waitingReason: 'needs-answer' })).tone, 'attention')
  assert.equal(internals.followupView(row({ waitingReason: 'waiting-subagents' })).tone, 'active')
  assert.equal(internals.followupView(row({ waitingReason: 'stopped-without-answer' })).tone, 'warn')
  assert.equal(internals.followupView(row({ waitingReason: 'made-up' })).key, 'followups.status.waitingUnknown')

  // Input requests win over generic activity regardless of array order.
  const prioritized = internals.followupView(row({
    waitingReasons: ['waiting-subagents', 'waiting-queued', 'needs-approval', 'needs-answer'],
  }))
  assert.equal(prioritized.key, 'followups.status.needsApproval')
  assert.equal(internals.pickWaitingReason({ waitingReasons: ['stopped-without-answer', 'waiting-answer'] }), 'waiting-answer')

  const firing = internals.followupView(row({ status: 'firing' }))
  assert.equal(firing.key, 'followups.status.firing')
  assert.equal(firing.actions.cancel, false, 'no cancellation after a claim won')
  assert.equal(firing.actions.openSource, true)

  const started = internals.followupView(row({ status: 'started', newSessionId: 'session-new', promptAcceptedAt: '2026-11-15T07:01:00.000Z' }))
  assert.equal(started.kind, 'recent')
  assert.equal(started.key, 'followups.status.started')
  assert.equal(started.actions.open, true)
  assert.equal(started.actions.cancel, false)
  assert.equal(internals.followupView(row({ status: 'started' })).actions.open, false,
    'no Open button without a concrete new session id')

  const cancelled = internals.followupView(row({ status: 'cancelled' }))
  assert.equal(cancelled.kind, 'recent')
  assert.equal(cancelled.key, 'followups.status.cancelled')
  assert.deepEqual(cancelled.actions, {
    openSource: false, cancel: false, edit: false, retry: false, review: false, dismiss: false, open: false,
  }, 'cancelled rows are history only')

  const failedRetry = internals.followupView(row({ status: 'failed', recoveryAction: 'retry', failureCode: 'persistent' }))
  assert.equal(failedRetry.actions.retry, true)
  assert.equal(failedRetry.actions.review, false)
  assert.equal(failedRetry.actions.dismiss, true)
  const failedReview = internals.followupView(row({ status: 'failed', recoveryAction: 'review', failureCode: 'ambiguous' }))
  assert.equal(failedReview.actions.retry, false, 'Review never blindly resends')
  assert.equal(failedReview.actions.review, true)
  assert.equal(failedReview.actions.dismiss, true)
})

test('failure codes map to specific localized copy and unknown errors are bounded', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const t = translate(en)
  const row = (failureCode, error, recoveryAction = 'retry') => ({
    id: 'fu-f',
    status: 'failed',
    sourceSessionId: 'source-1',
    targetWorkspaceId: 'ws-1',
    text: 'x',
    failureCode,
    error,
    recoveryAction,
  })
  const cases = {
    'source-archived': 'followups.failure.sourceArchived',
    'source-unavailable': 'followups.failure.sourceMissing',
    'destination-missing': 'followups.failure.workspaceMissing',
    'destination-archived': 'followups.failure.promptFailed',
    'destination-unverified': 'followups.failure.ambiguous',
    'ownership-ambiguous': 'followups.failure.ambiguous',
    'prompt-unconfirmed': 'followups.failure.ambiguous',
    'prompt-rejected': 'followups.failure.promptFailed',
    'session-create-failed': 'followups.failure.createFailed',
    'attachments-unavailable': 'followups.failure.attachmentsUnavailable',
    'source-changed': 'followups.failure.sourceChanged',
    'internal': 'followups.failure.generic',
  }
  for (const [code, key] of Object.entries(cases)) {
    const view = internals.followupView(row(code, 'raw internal detail'))
    assert.equal(view.key, key, code + ' maps to ' + key)
    assert.equal(view.detail, null, 'mapped failure hides raw detail')
    assert.equal(internals.followupStatusText(t, row(code, 'raw internal detail')), en[key])
  }

  const raw = 'bad\u0000 detail\n\t' + 'x'.repeat(700)
  const unknown = internals.followupView(row('brand-new-code', raw))
  assert.equal(unknown.key, null)
  assert.equal(unknown.detail.length, 500, 'raw error is bounded to 500 chars')
  assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(unknown.detail), false)
  assert.equal(unknown.detail.startsWith('bad detail'), true)
  assert.equal(internals.followupStatusText(t, row('brand-new-code', 'plain failure')), 'plain failure')
  assert.equal(internals.followupStatusText(t, row('brand-new-code', '   ')), 'The follow-up couldn’t be delivered.')
  assert.equal(internals.safeBoundError({ message: 'a\r\nb' }), 'a b')
})

test('preselection requires exactly one nonblank main-view snapshot row and never falls back to most recent', async () => {
  const internals = await loadInternals()
  const only = internals.pickPreselectedSession({
    'session-a': { id: 'session-a', retainedBy: { mainView: 2 }, blank: false },
    'session-b': { id: 'session-b', retainedBy: { mainView: 0 } },
  })
  assert.equal(only, 'session-a')

  assert.equal(internals.pickPreselectedSession({
    'session-a': { id: 'session-a', retainedBy: { mainView: 1 } },
    'session-b': { id: 'session-b', retainedBy: { mainView: 1 } },
  }), null, 'two retained rows are ambiguous')
  assert.equal(internals.pickPreselectedSession({
    'session-a': { id: 'session-a', retainedBy: { mainView: 1 }, blank: true },
  }), null, 'a blank current session opens the picker unselected')
  assert.equal(internals.pickPreselectedSession({
    'session-a': { retainedBy: { mainView: 1 } },
  }), 'session-a', 'the map key is a valid id when the row has none')
  assert.equal(internals.pickPreselectedSession({
    'key': { sessionId: 'session-from-row', retainedBy: { mainView: 1 } },
  }), 'session-from-row')
  assert.equal(internals.pickPreselectedSession({
    'recent': { id: 'recent', updatedAt: '2026-11-15T07:00:00.000Z', retainedBy: { mainView: 0 } },
  }), null, 'most recent is never a silent fallback')
  assert.equal(internals.pickPreselectedSession(null), null)
  assert.equal(internals.pickPreselectedSession({}), null)
})

test('source rows sort newest first, omit blanks from the five latest, and search every eligible row', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const zh = JSON.parse(read('locale/zh.json'))
  const t = translate(en)
  const makeSource = (id, title, minutesAgo, overrides = {}) => ({
    id,
    title,
    shortId: id.slice(-8),
    workspaceId: 'ws-' + (overrides.workspaceTitle ?? 'shop').toLowerCase(),
    workspaceTitle: overrides.workspaceTitle ?? 'Shop',
    workspacePath: overrides.workspacePath ?? 'C:/work/shop',
    updatedAt: new Date(Date.parse('2026-11-15T08:00:00.000Z') - minutesAgo * 60_000).toISOString(),
    blank: false,
    ...overrides,
  })
  const items = [
    makeSource('session-oldest-match', 'Release checklist', 90, { workspaceTitle: 'Docs', workspacePath: 'C:/docs' }),
    makeSource('session-2', 'Checkout tests', 30, { workspaceTitle: 'Shop', workspacePath: 'C:/work/shop' }),
    makeSource('session-3', 'Build logs', 25, { workspaceTitle: 'Shop', workspacePath: 'C:/work/shop' }),
    makeSource('session-4', 'Deploy notes', 20, { workspaceTitle: 'Shop', workspacePath: 'C:/work/shop' }),
    makeSource('session-5', 'Refactor', 15, { workspaceTitle: 'Shop', workspacePath: 'C:/work/shop' }),
    makeSource('session-6', 'Review PR', 10, { workspaceTitle: 'Shop', workspacePath: 'C:/work/shop' }),
    makeSource('session-7', 'Newest title', 5, { workspaceTitle: 'Shop', workspacePath: 'C:/work/shop' }),
    makeSource('session-blank', '', 1, { blank: true }),
  ]

  const latest = internals.latestSourceRows(items, 5)
  assert.deepEqual(latest.map(row => row.id), ['session-7', 'session-6', 'session-5', 'session-4', 'session-3'],
    'blanks are omitted and ordering follows updatedAt desc')
  const model = internals.sourceListModel(items, '')
  assert.equal(model.needsFilter, true, 'more than five eligible rows show the filter')
  assert.deepEqual(model.rows.map(row => row.id), latest.map(row => row.id))
  const searched = internals.searchSourceRows(items, 'release')
  assert.deepEqual(searched.map(row => row.id), ['session-oldest-match'],
    'search reaches the row outside the latest five')
  assert.deepEqual(internals.searchSourceRows(items, 'C:/docs').map(row => row.id), ['session-oldest-match'],
    'workspace path is searchable')
  assert.deepEqual(internals.searchSourceRows(items, 'session-oldest').map(row => row.id), ['session-oldest-match'],
    'full and partial IDs are searchable')
  assert.deepEqual(internals.searchSourceRows(items, 'docs').map(row => row.id), ['session-oldest-match'],
    'workspace title is searchable')
  assert.equal(internals.searchSourceRows(items, 'zzz-no-such').length, 0)
  assert.equal(internals.sourceListModel(items.slice(1, 6), '').needsFilter, false,
    'five or fewer eligible rows hide the filter')
  assert.equal(internals.sourceListModel(items.slice(1, 6), 'nothing').rows.length, 0)

  const duplicateTitles = [
    { id: 'a', title: 'Same', updatedAt: 1 },
    { id: 'b', title: 'same', updatedAt: 2 },
    { id: 'c', title: 'Unique', updatedAt: 3 },
    { id: 'd', title: '', updatedAt: 4 },
  ]
  const counts = internals.sourceDuplicateTitles(duplicateTitles)
  assert.equal(internals.sourceNeedsShortId(duplicateTitles[0], counts), true)
  assert.equal(internals.sourceNeedsShortId(duplicateTitles[2], counts), false)
  assert.equal(internals.sourceNeedsShortId(duplicateTitles[3], counts), true, 'missing titles show a short id')

  const workspaces = [
    { id: 'ws-1', title: 'Shop', path: 'C:/work/shop' },
    { id: 'ws-2', title: 'Shop', path: 'C:/personal/shop' },
    { id: 'ws-3', title: 'Docs', path: 'C:/docs' },
  ]
  assert.equal(internals.workspaceOptionLabel(workspaces[0], workspaces), 'Shop — C:/work/shop')
  assert.equal(internals.workspaceOptionLabel(workspaces[2], workspaces), 'Docs', 'unique titles stay short')
  assert.equal(internals.workspaceTitleIsDuplicate(workspaces, workspaces[0]), true)
  assert.equal(internals.findWorkspaceById(workspaces, 'ws-2').path, 'C:/personal/shop')
  const duplicateRow = { workspaceId: 'ws-2', workspaceTitle: 'Shop', workspacePath: 'C:/personal/shop' }
  assert.equal(internals.sourceWorkspaceLine(t, duplicateRow, workspaces), 'Shop — C:/personal/shop')
  assert.equal(internals.sourceWorkspaceLine(t, { workspaceId: 'ws-3', workspaceTitle: 'Docs' }, workspaces), 'Docs')
  assert.equal(internals.sourceWorkspaceLine(t, {}, workspaces), 'No workspace')

  const now = Date.parse('2026-11-15T08:00:00.000Z')
  assert.equal(internals.relativeTimeText(t, now - 20_000, now, 'en'), 'just now')
  assert.equal(internals.relativeTimeText(t, now - 2 * 60_000, now, 'en'), '2 min ago')
  assert.equal(internals.relativeTimeText(t, now - 3 * 3_600_000, now, 'en'), '3 h ago')
  assert.equal(internals.relativeTimeText(t, now - 2 * 86_400_000, now, 'en'), '2 d ago')
  assert.equal(internals.relativeTimeText(translate(zh), now - 2 * 60_000, now, 'zh'), '2 分钟前')
  assert.equal(internals.relativeTimeText(t, 'not-a-date', now, 'en'), '')
})

test('submit readiness follows source, destination, content and upload states', async () => {
  const internals = await loadInternals()
  const workspaces = [
    { id: 'ws-shop', title: 'Shop', path: 'C:/shop' },
    { id: 'ws-docs', title: 'Docs', path: 'C:/docs' },
  ]
  const source = { id: 'session-1', workspaceId: 'ws-shop', workspaceTitle: 'Shop' }
  const base = {
    initializing: false,
    pickerOpen: false,
    selected: source,
    workspaces,
    destOverride: null,
    text: 'Review the changes',
    images: [],
    files: [],
    uploads: [],
  }
  const ok = internals.followupSubmitState(base)
  assert.equal(ok.canSubmit, true)
  assert.equal(ok.destWorkspaceId, 'ws-shop', 'destination defaults to the source workspace')
  assert.equal(ok.sourceProblem, null)
  assert.equal(ok.destProblem, null)
  assert.equal(ok.contentProblem, null)
  assert.equal(ok.uploadProblem, null)

  assert.equal(internals.followupSubmitState({ ...base, initializing: true }).canSubmit, false)
  assert.equal(internals.followupSubmitState({ ...base, initializing: true }).canSubmit, false)
  const openPickerWithPrior = internals.followupSubmitState({ ...base, pickerOpen: true })
  assert.equal(openPickerWithPrior.canSubmit, false, 'choosing a replacement disables submit')
  assert.equal(openPickerWithPrior.sourceProblem, 'followups.needSelection')
  const openPickerEmpty = internals.followupSubmitState({ ...base, pickerOpen: true, selected: null })
  assert.equal(openPickerEmpty.sourceProblem, 'followups.needSource')
  assert.equal(internals.followupSubmitState({ ...base, selected: null }).sourceProblem, 'followups.needSource')

  const ungrouped = internals.followupSubmitState({ ...base, selected: { id: 'session-2' } })
  assert.equal(ungrouped.destProblem, 'followups.destChoose')
  assert.equal(ungrouped.canSubmit, false, 'ungrouped source never silently falls back')
  const override = internals.followupSubmitState({ ...base, selected: { id: 'session-2' }, destOverride: 'ws-docs' })
  assert.equal(override.destWorkspaceId, 'ws-docs')
  assert.equal(override.canSubmit, true, 'explicit override works for ungrouped source')
  const overrideWins = internals.followupSubmitState({ ...base, destOverride: 'ws-docs' })
  assert.equal(overrideWins.destWorkspaceId, 'ws-docs', 'explicit override beats the source workspace')
  const missingWorkspace = internals.followupSubmitState({ ...base, destOverride: 'ws-gone' })
  assert.equal(missingWorkspace.destProblem, 'followups.destMissing')
  assert.equal(missingWorkspace.destWorkspaceId, null)
  assert.equal(missingWorkspace.canSubmit, false)
  const sourceMissing = internals.followupSubmitState({ ...base, selected: { id: 's', workspaceId: 'ws-gone' } })
  assert.equal(sourceMissing.destProblem, 'followups.destMissing')

  const noContent = internals.followupSubmitState({ ...base, text: '   ' })
  assert.equal(noContent.contentProblem, 'followups.contentEmpty')
  assert.equal(noContent.canSubmit, false)
  const imageOnly = internals.followupSubmitState({ ...base, text: '', images: [{ data: 'AAAA', mediaType: 'image/png' }] })
  assert.equal(imageOnly.canSubmit, true, 'an image alone is content')
  const fileOnly = internals.followupSubmitState({ ...base, text: '', files: [{ fileId: 'f1', name: 'spec.pdf', bytes: 10 }] })
  assert.equal(fileOnly.canSubmit, true, 'a valid staged file alone is content')
  const uploading = internals.followupSubmitState({ ...base, uploads: [{ localId: 'u1', state: 'uploading' }] })
  assert.equal(uploading.uploadProblem, 'followups.uploadsPending')
  assert.equal(uploading.canSubmit, false, 'pending upload blocks submit')
  const failedUpload = internals.followupSubmitState({ ...base, uploads: [{ localId: 'u2', state: 'failed' }] })
  assert.equal(failedUpload.uploadProblem, 'followups.uploadsPending')
  assert.equal(failedUpload.canSubmit, false, 'failed upload blocks submit')
  const failedOnlyNoText = internals.followupSubmitState({
    ...base, text: '', uploads: [{ localId: 'u2', state: 'failed' }],
  })
  assert.equal(failedOnlyNoText.contentProblem, 'followups.contentEmpty')
  assert.equal(failedOnlyNoText.canSubmit, false)
  const expired = internals.followupSubmitState({
    ...base, files: [{ fileId: 'f1', expired: true }],
  })
  assert.equal(expired.uploadProblem, 'followups.attachmentsExpired')
  assert.equal(expired.canSubmit, false)
  const expiredWithText = internals.followupSubmitState({
    ...base, files: [{ fileId: 'f1', expired: true }],
  })
  assert.equal(expiredWithText.uploadProblem, 'followups.attachmentsExpired')
  assert.equal(expiredWithText.canSubmit, false, 'expired files block even when text exists')

  const payload = internals.followupCreatePayload({
    id: 'draft-uuid',
    sourceSessionId: 'session-1',
    targetWorkspaceId: 'ws-shop',
    text: '',
    images: [
      { data: 'AAAA', mediaType: 'image/png', name: 'shot.png', preview: 'data:image/png;base64,AAAA', bytes: 3 },
      { data: 'BBBB', mediaType: 'image/jpeg' },
    ],
    files: [
      { fileId: 'f-good', name: 'a.pdf', bytes: 12 },
      { fileId: 'f-expired', expired: true },
      { fileId: '' },
    ],
    timeZone: 'Asia/Hong_Kong',
  })
  assert.deepEqual(payload, {
    id: 'draft-uuid',
    sourceSessionId: 'session-1',
    targetWorkspaceId: 'ws-shop',
    text: '',
    images: [
      { data: 'AAAA', mediaType: 'image/png', name: 'shot.png' },
      { data: 'BBBB', mediaType: 'image/jpeg' },
    ],
    fileIds: ['f-good'],
    timeZone: 'Asia/Hong_Kong',
  })
})

test('draft ids are UUID v4 shaped and clear-history copy reports actual counts and partial failures', async () => {
  const internals = await loadInternals()
  const a = internals.mintDraftId()
  const b = internals.mintDraftId()
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.notEqual(a, b)

  const en = translate(JSON.parse(read('locale/en.json')))
  assert.equal(internals.clearHistoryNotice(en, 0, 0, 0), 'Nothing clearable was left.')
  assert.equal(internals.clearHistoryNotice(en, 1, 0, 0), 'Cleared 1 finished entry')
  assert.equal(internals.clearHistoryNotice(en, 2, 1, 0), 'Cleared 2 finished entries · Cleared 1 finished follow-up')
  assert.equal(internals.clearHistoryNotice(en, 0, 3, 2),
    'Cleared 3 finished follow-ups 2 follow-ups couldn’t be cleared.')
})

test('auto-open decision requires every guard and returns the concrete session id only when all hold', async () => {
  const internals = await loadInternals()
  const row = { id: 'fu-1', status: 'started', newSessionId: 'session-new' }
  const intent = { id: 'fu-1', scopeKey: 'all' }
  const base = {
    intent,
    row,
    unchangedScope: true,
    focused: true,
    visible: true,
    activePanelId: internals.panelId,
    hasDialog: false,
    hasDraft: false,
    activeInput: false,
    pendingAction: false,
    canNavigate: true,
  }
  const allowed = internals.autoOpenDecision(base)
  assert.equal(allowed.open, true)
  assert.equal(allowed.sessionId, 'session-new')
  const flips = [
    ['unchangedScope', false],
    ['focused', false],
    ['visible', false],
    ['activePanelId', 'other-panel'],
    ['hasDialog', true],
    ['hasDraft', true],
    ['activeInput', true],
    ['pendingAction', true],
    ['canNavigate', false],
  ]
  for (const [field, value] of flips) {
    const decision = internals.autoOpenDecision({ ...base, [field]: value })
    assert.equal(decision.open, false, field + ' must block automatic navigation')
    assert.equal(decision.sessionId, null)
    assert.equal(decision.checks[field === 'activePanelId' ? 'panelActive' : field === 'hasDialog' ? 'noDialogOrDraft' : field === 'hasDraft' ? 'noDialogOrDraft' : field === 'activeInput' ? 'noActiveInput' : field === 'pendingAction' ? 'noPendingAction' : field], false)
  }
  assert.equal(internals.autoOpenDecision({ ...base, row: { ...row, status: 'firing' } }).open, false)
  assert.equal(internals.autoOpenDecision({ ...base, row: { ...row, newSessionId: '' } }).open, false)
  assert.equal(internals.autoOpenDecision({ ...base, intent: { id: 'other', scopeKey: 'all' } }).open, false)
  assert.equal(internals.autoOpenDecision({ ...base, intent: null }).open, false)
})

test('follow-up cards render routes, previews, attachment counts, status lines and state-appropriate actions', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const t = translate(en)
  const makeRow = (overrides) => ({
    id: 'fu-1',
    status: 'waiting',
    waitingReason: 'waiting-subagents',
    sourceSessionId: 'session-source',
    sourceTitle: 'Fix checkout tests',
    sourceShortId: 'source',
    targetWorkspaceId: 'ws-shop',
    targetWorkspaceTitle: 'Shop',
    text: 'Review the checkout changes.\nRun the tests.\nThird line hidden.',
    imageCount: 0,
    fileCount: 0,
    createdAt: '2026-11-15T07:00:00.000Z',
    updatedAt: '2026-11-15T07:00:01.000Z',
    ...overrides,
  })
  const renderCard = (row, props = {}) => {
    const calls = []
    const card = internals.FollowupCard({
      t,
      row,
      busy: false,
      confirming: false,
      canNavigate: true,
      onOpenSource: target => calls.push(['source', target.id]),
      onAskCancel: target => calls.push(['askCancel', target.id]),
      onKeepWaiting: () => calls.push(['keep']),
      onCancel: target => calls.push(['cancel', target.id]),
      onRetry: target => calls.push(['retry', target.id]),
      onReview: target => calls.push(['review', target.id]),
      onDismiss: target => calls.push(['dismiss', target.id]),
      onOpenSession: target => calls.push(['open', target.newSessionId]),
      ...props,
    })
    return { card, calls, nodes: nodesOf(card) }
  }
  const textOf = node => (Array.isArray(node.children) ? node.children : [node.children])
    .flatMap(child => (typeof child === 'string' ? [child] : []))

  const waiting = renderCard(makeRow({}))
  const sourceButton = waiting.nodes.find(node => node.type === 'button' && node.props.className === 'dsm-fu-source-btn')
  assert.ok(sourceButton !== undefined)
  assert.deepEqual(sourceButton.children, ['Fix checkout tests'])
  assert.equal(sourceButton.props['aria-label'], en['followups.openSourceAria'].replace('{title}', 'Fix checkout tests'))
  sourceButton.props.onClick()
  assert.deepEqual(waiting.calls, [['source', 'fu-1']])
  assert.ok(waiting.nodes.some(node => typeof node.children?.[0] === 'string'
    && node.children[0].includes('Review the checkout changes.')), 'preview starts with message')
  assert.ok(waiting.nodes.some(node => node.children?.[0] === 'Waiting for subagents'), 'localized status line')
  const cancelButton = waiting.nodes.find(node => node.type === 'button' && node.children?.[0] === 'Cancel')
  assert.ok(cancelButton !== undefined)
  cancelButton.props.onClick()
  assert.deepEqual(waiting.calls[1], ['askCancel', 'fu-1'])

  const confirming = renderCard(makeRow({}), { confirming: true })
  const keep = confirming.nodes.find(node => node.type === 'button' && node.children?.[0] === 'Keep waiting')
  const cancelFollowup = confirming.nodes.find(node => node.type === 'button' && node.children?.[0] === 'Cancel follow-up')
  assert.ok(keep !== undefined && cancelFollowup !== undefined)
  keep.props.onClick()
  cancelFollowup.props.onClick()
  assert.deepEqual(confirming.calls, [['keep'], ['cancel', 'fu-1']])

  const firing = renderCard(makeRow({ status: 'firing' }))
  assert.equal(firing.nodes.some(node => node.type === 'button' && ['Cancel', 'Keep waiting', 'Cancel follow-up'].includes(node.children?.[0])), false,
    'firing has no cancel control')
  assert.ok(firing.nodes.some(node => node.children?.[0] === en['followups.status.firing']))

  const failedRetry = renderCard(makeRow({ status: 'failed', failureCode: 'source-unavailable', error: 'gone', recoveryAction: 'retry' }))
  const retry = failedRetry.nodes.find(node => node.type === 'button' && node.children?.[0] === 'Retry')
  const dismiss = failedRetry.nodes.find(node => node.type === 'button' && node.children?.[0] === 'Dismiss')
  assert.ok(retry !== undefined && dismiss !== undefined)
  assert.equal(failedRetry.nodes.some(node => node.children?.[0] === 'Review'), false)
  assert.equal(failedRetry.nodes.some(node => node.children?.[0] === en['followups.failure.sourceMissing']), true)
  retry.props.onClick()
  dismiss.props.onClick()
  assert.deepEqual(failedRetry.calls, [['retry', 'fu-1'], ['dismiss', 'fu-1']])

  const failedReview = renderCard(makeRow({ status: 'failed', failureCode: 'ownership-ambiguous', error: 'x', recoveryAction: 'review', newSessionId: 'session-new' }))
  const review = failedReview.nodes.find(node => node.type === 'button' && node.children?.[0] === 'Review')
  assert.ok(review !== undefined)
  assert.equal(failedReview.nodes.some(node => node.type === 'button' && node.children?.[0] === 'Retry'), false)
  review.props.onClick()
  assert.deepEqual(failedReview.calls, [['review', 'fu-1']])

  const attached = renderCard(makeRow({
    text: '',
    attachments: ['tests.log', 'diff.patch'],
    imageCount: 1,
    fileCount: 2,
  }))
  assert.ok(attached.nodes.some(node => node.children?.[0] === 'tests.log, diff.patch · 1 image'),
    'attachment-only preview names files and image count')
  assert.ok(attached.nodes.some(node => node.props?.className === 'dsm-fu-attach-count'
    || (node.props?.className === 'dsm-fu-meta' && nodesOf(node).some(child => child.children?.includes?.('3 attachments')))),
  'card shows a small attachment count')

  const started = renderCard(makeRow({ status: 'started', newSessionId: 'session-new', promptAcceptedAt: '2026-11-15T07:02:00.000Z' }), { canNavigate: true })
  const openButton = started.nodes.find(node => node.type === 'button' && node.children?.[0] === 'Open')
  assert.ok(openButton !== undefined)
  openButton.props.onClick()
  assert.deepEqual(started.calls[0], ['open', 'session-new'])
  assert.ok(started.nodes.some(node => node.children?.[0] === en['followups.status.started']))

  const startedNoNav = renderCard(makeRow({ status: 'started', newSessionId: 'session-new' }), { canNavigate: false })
  const copyButton = startedNoNav.nodes.find(node => node.type === 'button' && node.children?.[0] === 'Copy session ID')
  assert.ok(copyButton !== undefined, 'without navigation the action becomes Copy session ID')
  assert.ok(startedNoNav.nodes.some(node => node.type === 'code' && node.children?.[0] === 'session-new'))
  assert.equal(startedNoNav.nodes.some(node => node.children?.[0] === 'Open'), false)

  const cancelled = renderCard(makeRow({ status: 'cancelled' }))
  assert.equal(cancelled.nodes.some(node => node.type === 'button' && node.props.className === 'dsm-fu-source-btn'), false,
    'cancelled history rows have no source action')
  assert.equal(cancelled.nodes.some(node => node.type === 'button'), false, 'cancelled rows are history only')
  assert.ok(cancelled.nodes.some(node => node.children?.[0] === en['followups.status.cancelled']))
})

test('waiting follow-up cards expose Edit while non-waiting rows do not', async () => {
  const internals = await loadInternals()
  const en = JSON.parse(read('locale/en.json'))
  const t = translate(en)
  const base = {
    id: 'fu-edit',
    status: 'waiting',
    waitingReason: 'waiting-subagents',
    sourceSessionId: 'source-1',
    sourceTitle: 'Fix checkout tests',
    targetWorkspaceId: 'ws-shop',
    targetWorkspaceTitle: 'Shop',
    text: 'Review this.',
    updatedAt: '2026-11-15T07:00:01.000Z',
  }
  assert.equal(internals.followupView(base).actions.edit, true)
  for (const status of ['firing', 'failed', 'started', 'cancelled']) {
    assert.equal(internals.followupView({ ...base, status }).actions.edit, false, status)
  }
  const calls = []
  const card = internals.FollowupCard({
    t,
    row: base,
    busy: false,
    confirming: false,
    canNavigate: false,
    onEdit: target => calls.push(target.id),
    onAskCancel: () => undefined,
    onOpenSource: () => undefined,
    onRetry: () => undefined,
    onReview: () => undefined,
    onDismiss: () => undefined,
    onOpenSession: () => undefined,
  })
  const editButton = nodesOf(card).find(node => node.type === 'button' && flatText(node.children) === en['followups.edit'])
  assert.ok(editButton !== undefined, 'waiting row has Edit')
  editButton.props.onClick()
  assert.deepEqual(calls, ['fu-edit'])
  for (const status of ['firing', 'failed', 'started', 'cancelled']) {
    const other = internals.FollowupCard({
      t,
      row: { ...base, status, ...(status === 'started' ? { newSessionId: 'session-new' } : {}), ...(status === 'failed' ? { failureCode: 'source-missing' } : {}) },
      busy: false,
      confirming: false,
      canNavigate: true,
      onEdit: () => undefined,
      onAskCancel: () => undefined,
      onOpenSource: () => undefined,
      onRetry: () => undefined,
      onReview: () => undefined,
      onDismiss: () => undefined,
      onOpenSession: () => undefined,
    })
    assert.equal(nodesOf(other).some(node => node.type === 'button' && flatText(node.children) === en['followups.edit']), false, status)
  }
})

test('follow-up edit helpers send only changed fields and block empty, pending or destination-less saves', async () => {
  const internals = await loadInternals()
  const row = {
    id: 'fu-edit',
    status: 'waiting',
    updatedAt: '2026-11-15T07:00:01.000Z',
    text: 'Original wording.',
    targetWorkspaceId: 'ws-shop',
    images: [{ attachmentId: 'img-old', name: 'old.png', bytes: 120, mediaType: 'image/png' }],
    files: [{ attachmentId: 'file-old', name: 'old.pdf', bytes: 80 }],
  }
  const workspaces = [
    { id: 'ws-shop', title: 'Shop', path: 'C:/work/shop' },
    { id: 'ws-docs', title: 'Docs', path: 'C:/docs' },
  ]
  assert.equal(internals.followupEditPayload(row, {
    version: row.updatedAt,
    text: '  Original wording.  ',
    targetWorkspaceId: 'ws-shop',
    images: [],
    files: [],
    removedAttachmentIds: [],
  }), null, 'no semantic change means no payload')

  const payload = internals.followupEditPayload(row, {
    version: '2026-11-15T07:00:09.000Z',
    text: '  New wording.  ',
    targetWorkspaceId: 'ws-docs',
    images: [{ data: 'QUJD', mediaType: 'image/png', name: 'new.png' }],
    files: [
      { fileId: 'stage-new', name: 'new.txt' },
      { fileId: 'stage-expired', expired: true },
    ],
    removedAttachmentIds: ['img-old', 'file-old', 'not-on-record'],
  })
  assert.deepEqual(payload, {
    id: 'fu-edit',
    updatedAt: '2026-11-15T07:00:09.000Z',
    text: 'New wording.',
    targetWorkspaceId: 'ws-docs',
    addImages: [{ data: 'QUJD', mediaType: 'image/png', name: 'new.png' }],
    addFileIds: ['stage-new'],
    removeAttachmentIds: ['img-old', 'file-old'],
  })
  assert.deepEqual(Object.keys(payload).sort(), [
    'addFileIds', 'addImages', 'id', 'removeAttachmentIds', 'targetWorkspaceId', 'text', 'updatedAt',
  ])
  assert.equal(JSON.stringify(payload).includes(Buffer.from('old-image').toString('base64')), false)
  assert.equal(payload.addImages.length, 1, 'existing image refs are never resent as base64')

  const removeOnly = internals.followupEditPayload(row, {
    version: row.updatedAt,
    text: 'Original wording.',
    targetWorkspaceId: 'ws-shop',
    images: [],
    files: [],
    removedAttachmentIds: ['img-old'],
  })
  assert.deepEqual(removeOnly, {
    id: 'fu-edit',
    updatedAt: row.updatedAt,
    removeAttachmentIds: ['img-old'],
  })

  const baseState = {
    row,
    version: row.updatedAt,
    targetWorkspaceId: 'ws-shop',
    text: 'Original wording.',
    images: [],
    files: [],
    uploads: [],
    removedAttachmentIds: [],
    workspaces,
  }
  assert.equal(internals.followupEditState(baseState).canSubmit, false, 'no changes cannot be saved')
  const setText = internals.followupEditState({ ...baseState, text: 'Changed.' })
  assert.equal(setText.canSubmit, true)
  assert.deepEqual(setText.payload, { id: 'fu-edit', updatedAt: row.updatedAt, text: 'Changed.' })
  assert.equal(internals.followupEditState({ ...baseState, text: 'Changed.', uploads: [{ localId: 'u1' }] }).uploadProblem,
    'followups.editUploadsPending')
  assert.equal(internals.followupEditState({
    ...baseState,
    text: 'Changed.',
    files: [{ fileId: 'stage-expired', expired: true }],
  }).uploadProblem, 'followups.attachmentsExpired')
  assert.equal(internals.followupEditState({ ...baseState, text: 'Changed.', targetWorkspaceId: 'ws-gone' }).destProblem,
    'followups.destMissing')
  const loading = internals.followupEditState({ ...baseState, text: 'Changed.', workspaces: [], workspacesLoading: true })
  assert.equal(loading.destProblem, null)
  assert.equal(loading.canSubmit, false, 'destination must resolve before saving')

  const emptyFinal = internals.followupEditState({
    ...baseState,
    text: '   ',
    removedAttachmentIds: ['img-old', 'file-old'],
  })
  assert.equal(emptyFinal.contentProblem, 'followups.contentEmpty')
  assert.equal(emptyFinal.canSubmit, false, 'removing every attachment with blank text is blocked')
  const keptOne = internals.followupEditState({
    ...baseState,
    text: '',
    removedAttachmentIds: ['img-old'],
  })
  assert.equal(keptOne.contentProblem, null)
  assert.equal(keptOne.canSubmit, true, 'an existing file keeps the final message non-empty')
  assert.equal(internals.followupEditDirty(row, { text: row.text, targetWorkspaceId: 'ws-shop', images: [], files: [], uploads: [], removedAttachmentIds: [] }), false)
  assert.equal(internals.followupEditDirty(row, { text: 'Changed.', targetWorkspaceId: 'ws-shop', images: [], files: [], uploads: [], removedAttachmentIds: [] }), true)
})

// ---------------------------------------------------------------- client test harness

/**
 * Minimal hooks runtime for exercising the stateful dialog/page components in
 * Node without React installed. It preserves hook slots by call order, stores
 * state/refs/memos, runs effects after each render (with dependency checks and
 * cleanups), and lets a test rerender deterministically after async responses.
 */
function createHookHarness() {
  const instances = new Map()
  let current = null
  let pending = []
  let lastComponent = null
  let lastProps = null
  let tree = null

  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b)
    && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))

  const react = {
    createElement: fakeReact.createElement,
    Fragment: 'Fragment',
    useState(initial) {
      if (current === null || current.static === true) {
        return [typeof initial === 'function' ? initial() : initial, noop]
      }
      const inst = current
      const index = inst.cursor++
      if (!(index in inst.states)) inst.states[index] = typeof initial === 'function' ? initial() : initial
      const set = (updater) => {
        const previous = inst.states[index]
        const next = typeof updater === 'function' ? updater(previous) : updater
        if (Object.is(previous, next)) return
        inst.states[index] = next
        inst.dirty = true
      }
      return [inst.states[index], set]
    },
    useRef(initial) {
      if (current === null || current.static === true) return { current: initial }
      const index = current.cursor++
      if (!(index in current.refs)) current.refs[index] = { current: initial }
      return current.refs[index]
    },
    useMemo(factory, deps) {
      if (current === null || current.static === true) return factory()
      const index = current.cursor++
      const previous = current.memos[index]
      if (previous !== undefined && deps !== undefined && sameDeps(previous.deps, deps)) return previous.value
      const value = factory()
      current.memos[index] = { value, deps }
      return value
    },
    useCallback(fn, deps) {
      if (current === null || current.static === true) return fn
      const index = current.cursor++
      const previous = current.memos[index]
      if (previous !== undefined && sameDeps(previous.deps, deps)) return previous.value
      current.memos[index] = { value: fn, deps }
      return fn
    },
    useId() {
      if (current === null || current.static === true) return ':static:'
      const index = current.cursor++
      if (current.ids[index] === undefined) current.ids[index] = ':h' + String(current.id) + '-' + String(index) + ':'
      return current.ids[index]
    },
    useEffect(fn, deps) {
      if (current === null || current.static === true) return
      const inst = current
      const index = inst.cursor++
      const previous = inst.effects[index]
      if (previous !== undefined && deps !== undefined && sameDeps(previous.deps, deps)) return
      inst.effects[index] = { fn, deps, cleanup: previous?.cleanup }
      pending.push({ inst, index })
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      if (current === null || current.static === true) return getSnapshot()
      current.cursor += 1
      return getSnapshot()
    },
  }

  const runEffects = () => {
    const queue = pending
    pending = []
    for (const { inst, index } of queue) {
      const effect = inst.effects[index]
      if (typeof effect.cleanup === 'function') {
        try {
          effect.cleanup()
        } catch {
          // ignore cleanup errors while a test tears down
        }
        effect.cleanup = undefined
      }
      const cleanup = effect.fn()
      effect.cleanup = typeof cleanup === 'function' ? cleanup : undefined
    }
  }

  const renderLoop = (props) => {
    let inst = instances.get('root')
    if (inst === undefined) {
      inst = { id: instances.size + 1, cursor: 0, states: [], refs: [], memos: [], effects: [], ids: [], stores: [], dirty: true, static: false }
      instances.set('root', inst)
    }
    inst.cursor = 0
    pending = []
    current = inst
    try {
      tree = lastComponent(props)
    } finally {
      current = null
    }
    runEffects()
    let rounds = 0
    while (inst.dirty && rounds < 15) {
      inst.dirty = false
      inst.cursor = 0
      pending = []
      current = inst
      try {
        tree = lastComponent(props)
      } finally {
        current = null
      }
      runEffects()
      rounds += 1
    }
    return tree
  }

  return {
    react,
    mount(component, props) {
      lastComponent = component
      lastProps = props
      return renderLoop(props)
    },
    rerender(props) {
      if (props !== undefined) lastProps = props
      return renderLoop(lastProps)
    },
    get tree() {
      return tree
    },
    unmount() {
      for (const inst of instances.values()) {
        for (const effect of inst.effects) {
          if (effect !== undefined && typeof effect.cleanup === 'function') {
            try {
              effect.cleanup()
            } catch {
              // ignore cleanup errors while a test tears down
            }
            effect.cleanup = undefined
          }
        }
      }
      instances.clear()
      current = null
    },
  }
}

const flatText = (node) => {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flatText).join('')
  if (typeof node === 'object') return flatText(node.children)
  return ''
}

const expandedText = root => nodesOf(root).map(node => flatText(node.children)).join(' ')

const nodesByClass = (root, className) => nodesOf(root).filter(node => {
  const value = node.props?.className
  return typeof value === 'string' && value.split(/\s+/).includes(className)
})

const findButtonByText = (root, text) => nodesOf(root).find(node => node.type === 'button' && flatText(node.children).includes(text))

const findNodeByText = (root, text) => nodesOf(root).find(node => flatText(node.children).includes(text) && typeof node.type === 'string')

const findElementOfType = (root, type) => {
  const found = []
  const walk = (node) => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) {
      for (const child of node) walk(child)
      return
    }
    if (typeof node !== 'object') return
    if (node.type === type) {
      found.push(node)
      return
    }
    walk(node.children)
  }
  walk(root)
  return found[0] ?? null
}

/** Install browser-ish globals and capture listeners so tests can fire them. */
function installBrowserEnv() {
  const previous = {
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    fetch: Object.getOwnPropertyDescriptor(globalThis, 'fetch'),
    FileReader: Object.getOwnPropertyDescriptor(globalThis, 'FileReader'),
    XMLHttpRequest: Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  }
  const listeners = { window: new Map(), document: new Map() }
  const add = (bucket, name, fn) => {
    if (!listeners[bucket].has(name)) listeners[bucket].set(name, [])
    listeners[bucket].get(name).push(fn)
  }
  const remove = (bucket, name, fn) => {
    const list = listeners[bucket].get(name) ?? []
    listeners[bucket].set(name, list.filter(item => item !== fn))
  }
  const dispatch = (bucket, name, event = {}) => {
    for (const fn of [...(listeners[bucket].get(name) ?? [])]) fn(event)
  }
  const documentObject = {
    activeElement: null,
    body: {},
    documentElement: { getAttribute: () => 'en' },
    visibilityState: 'visible',
    hasFocus: () => true,
    addEventListener: (name, fn) => add('document', name, fn),
    removeEventListener: (name, fn) => remove('document', name, fn),
    querySelectorAll: () => [],
  }
  const windowObject = {
    innerHeight: 800,
    addEventListener: (name, fn) => add('window', name, fn),
    removeEventListener: (name, fn) => remove('window', name, fn),
  }
  globalThis.document = documentObject
  globalThis.window = windowObject
  return {
    document: documentObject,
    window: windowObject,
    dispatchWindow: (name, event) => dispatch('window', name, event),
    dispatchDocument: (name, event) => dispatch('document', name, event),
    listenerCount: (bucket, name) => (listeners[bucket].get(name) ?? []).length,
    restore() {
      for (const [name, descriptor] of Object.entries(previous)) {
        if (descriptor === undefined) delete globalThis[name]
        else Object.defineProperty(globalThis, name, descriptor)
      }
    },
  }
}

const okEnvelope = value => ({ ok: true, value })
const errorEnvelope = (code, extra = {}) => ({ ok: false, error: { code, message: code, ...extra } })

/** Stub `fetch` and record each call with parsed JSON body. */
function installFetch(handler) {
  const calls = []
  const previous = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    let body
    if (typeof init.body === 'string') {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = init.body
      }
    }
    const call = { url: String(url), method: init.method ?? 'GET', body, init }
    calls.push(call)
    const result = await handler(call)
    const status = typeof result?.status === 'number' ? result.status : 200
    const payload = result !== null && typeof result === 'object' && 'body' in result && 'status' in result
      ? result.body
      : result
    return { status, json: async () => payload }
  }
  return {
    calls,
    restore() {
      globalThis.fetch = previous
    },
  }
}

function applyHarnessPlugin(plugin, services = {}) {
  const registrations = []
  const en = JSON.parse(read('locale/en.json'))
  const ctx = {
    effect: () => noop,
    locale: { register: () => noop, bind: () => translate(en) },
    slots: {
      inject(_name, factory) {
        factory()
      },
      register(entry, component) {
        registrations.push({ entry, component })
        return noop
      },
    },
    inject(names, callback) {
      const scope = { effect: () => noop }
      if (names.includes('shortcuts')) scope.shortcuts = { register: () => noop }
      if (names.includes('sessions')) scope.sessions = services.sessions ?? { scope: () => undefined }
      if (names.includes('layout')) scope.layout = services.layout
      if (names.includes('uiWorkspace')) scope.uiWorkspace = services.uiWorkspace
      if (names.includes('modelDirectories')) scope.modelDirectories = undefined
      return callback(scope)
    },
    get: () => undefined,
  }
  plugin.apply(ctx)
  return { registrations, en }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

async function flushAsync(hooks, rounds = 3) {
  for (let index = 0; index < rounds; index += 1) await tick()
  return hooks.rerender()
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

test('timing hints use the exact master wording, including busy falling back to unknown', async () => {
  const internals = await loadInternals()
  const en = translate(JSON.parse(read('locale/en.json')))
  assert.equal(internals.timingHintKey('already-answered'), 'followups.timing.alreadyAnswered')
  assert.equal(internals.timingHintKey('empty'), 'followups.timing.empty')
  assert.equal(internals.timingHintKey('stopped'), 'followups.timing.stopped')
  assert.equal(internals.timingHintKey('unknown'), 'followups.timing.unknown')
  assert.equal(internals.timingHintKey('busy'), 'followups.timing.unknown', 'busy never promises immediate start')
  assert.equal(internals.timingHintKey('made-up'), 'followups.timing.unknown')
  assert.equal(en('followups.timing.alreadyAnswered'), 'Already answered. The new session may start in a few seconds.')
  assert.equal(en('followups.timing.empty'), 'Waiting for this session’s first answer.')
  assert.equal(en('followups.timing.stopped'), 'Waiting for a successful reply.')
  assert.equal(en('followups.timing.unknown'), 'If this session has finished, the new one can start right away.')
})

const dialogWorkspaces = [
  { id: 'ws-shop', title: 'Shop', path: 'C:/work/shop' },
  { id: 'ws-docs', title: 'Docs', path: 'C:/docs' },
  { id: 'ws-other', title: 'Other', path: 'C:/other' },
]

const dialogSource = (id, title, minutesAgo, workspaceId, overrides = {}) => ({
  id,
  title,
  shortId: id.slice(-8),
  workspaceId,
  workspaceTitle: dialogWorkspaces.find(workspace => workspace.id === workspaceId)?.title ?? '',
  workspacePath: dialogWorkspaces.find(workspace => workspace.id === workspaceId)?.path ?? '',
  updatedAt: new Date(Date.parse('2026-11-15T08:00:00.000Z') - minutesAgo * 60_000).toISOString(),
  blank: false,
  ...overrides,
})

async function setupDialog(options = {}) {
  const hooks = createHookHarness()
  const plugin = await loadBundle({ react: hooks.react })
  const env = installBrowserEnv()
  if (typeof options.setupEnv === 'function') options.setupEnv(env)
  const en = JSON.parse(read('locale/en.json'))
  const t = translate(en)
  const closed = []
  const created = []
  const updated = []
  const conflicts = []
  const handler = options.handler ?? (async () => okEnvelope({
    items: [],
    workspaces: dialogWorkspaces,
    now: Date.parse('2026-11-15T08:00:00.000Z'),
    totalEligible: 0,
  }))
  const fetchStub = installFetch(handler)
  const sessions = {
    list: { getSnapshot: () => ({ byId: options.byId ?? {} }) },
    scope: () => undefined,
  }
  const applied = applyHarnessPlugin(plugin, { sessions, ...(options.services ?? {}) })
  const internals = plugin.__internals
  const props = {
    t,
    zone: options.zone ?? 'UTC',
    locale: 'en',
    onClose: () => closed.push(true),
    onCreated: (row, info) => created.push([row, info]),
    ...(options.editRow === undefined ? {} : { editRow: options.editRow }),
    onUpdated: (row) => {
      updated.push(row)
      if (typeof options.onUpdated === 'function') options.onUpdated(row)
    },
    onEditConflict: (row) => {
      conflicts.push(row)
      if (typeof options.onEditConflict === 'function') options.onEditConflict(row)
    },
  }
  const tree = hooks.mount(internals.FollowupDialog, props)
  const cleanup = () => {
    hooks.unmount()
    fetchStub.restore()
    env.restore()
  }
  return {
    hooks, plugin, internals, env, fetchStub, applied, en, t, props, tree,
    closed, created, updated, conflicts, cleanup,
  }
}

const editDialogRow = (overrides = {}) => ({
  id: 'fu-edit',
  status: 'waiting',
  waitingReason: 'waiting-subagents',
  sourceSessionId: 'row-1',
  sourceTitle: 'Fix checkout tests',
  sourceShortId: 'row-1',
  targetWorkspaceId: 'ws-shop',
  targetWorkspaceTitle: 'Shop',
  targetWorkspacePath: 'C:/work/shop',
  text: 'Original wording.',
  images: [{ attachmentId: 'img-old', mediaType: 'image/png', bytes: 120, name: 'old.png' }],
  files: [{ attachmentId: 'file-old', name: 'old.pdf', bytes: 80 }],
  imageCount: 1,
  fileCount: 1,
  attachmentCount: 2,
  createdAt: '2026-11-15T07:00:00.000Z',
  updatedAt: '2026-11-15T07:00:01.000Z',
  attempts: 0,
  ...overrides,
})

test('edit dialog prefills the waiting row, keeps source read-only, confirms dirty close and sends only changes', async () => {
  const row = editDialogRow()
  const updateDeferred = deferred()
  const updateBodies = []
  const setup = await setupDialog({
    editRow: row,
    handler: async (call) => {
      if (call.url.endsWith('/followups/sources')) {
        return okEnvelope({
          items: [dialogSource('row-1', 'Fix checkout tests', 1, 'ws-shop')],
          workspaces: dialogWorkspaces,
          now: Date.parse('2026-11-15T08:00:00.000Z'),
          totalEligible: 1,
        })
      }
      if (call.url.endsWith('/followups/update')) {
        updateBodies.push(call.body)
        return updateDeferred.promise
      }
      throw new Error('unexpected ' + call.url)
    },
  })
  try {
    let tree = await flushAsync(setup.hooks)
    assert.ok(findNodeByText(tree, setup.en['followups.editTitle']))
    assert.equal(findButtonByText(tree, setup.en['followups.change']), undefined, 'source has no picker/Change control')
    assert.ok(nodesByClass(tree, 'dsm-fu-source-title').some(node => flatText(node.children).includes('Fix checkout tests')))
    assert.ok(findNodeByText(tree, setup.en['followups.editSourceFixed']))

    const textarea = () => nodesOf(tree).find(node => node.type === 'textarea')
    const destSelect = () => nodesOf(tree).find(node => node.type === 'select')
    const submit = () => nodesOf(tree).find(node => node.type === 'button' && String(node.props.className).includes('dsm-fu-submit'))
    const chip = text => nodesByClass(tree, 'dsm-attach').find(node => flatText(node.children).includes(text))
    const removeIn = text => nodesOf(chip(text)).find(node => node.type === 'button' && String(node.props.className).includes('dsm-attach-remove'))
    assert.equal(textarea().props.value, 'Original wording.')
    assert.equal(destSelect().props.value, 'ws-shop')
    assert.ok(chip('old.png') && chip('old.pdf'), 'existing attachments are prefilled as removable chips')
    const thumb = nodesByClass(tree, 'dsm-attach-thumb')[0]
    assert.ok(thumb !== undefined)
    assert.equal(thumb.props.src, '/api/dsh-scheduled-message/followups/thumb?id=fu-edit&attachmentId=img-old')
    assert.equal(submit().props.disabled, true, 'no change means nothing to save')
    assert.equal(flatText(submit().children), setup.en['followups.saveChanges'])

    // Dirty close keeps the existing discard confirmation and its edit wording.
    textarea().props.onChange({ target: { value: 'Edited wording.' } })
    tree = setup.hooks.rerender()
    const close = nodesOf(tree).find(node => node.type === 'button' && node.props['aria-label'] === setup.en['dialog.close'])
    close.props.onClick()
    tree = setup.hooks.rerender()
    assert.ok(findNodeByText(tree, setup.en['followups.editDiscardBody']))
    assert.equal(setup.closed.length, 0, 'dirty close waits for confirmation')
    findButtonByText(tree, setup.en['followups.discardNo']).props.onClick()
    tree = setup.hooks.rerender()
    assert.equal(findNodeByText(tree, setup.en['followups.editDiscardBody']), undefined)
    assert.equal(textarea().props.value, 'Edited wording.', 'draft survives Keep editing')

    // Removing both existing attachments and blanking the text blocks Save.
    removeIn('old.png').props.onClick()
    tree = setup.hooks.rerender()
    removeIn('old.pdf').props.onClick()
    tree = setup.hooks.rerender()
    assert.equal(chip('old.png'), undefined)
    assert.equal(chip('old.pdf'), undefined)
    textarea().props.onChange({ target: { value: '   ' } })
    tree = setup.hooks.rerender()
    assert.equal(submit().props.disabled, true)
    assert.ok(findNodeByText(tree, setup.en['followups.contentEmpty']))

    textarea().props.onChange({ target: { value: 'Edited wording.' } })
    destSelect().props.onChange({ target: { value: 'ws-docs' } })
    tree = setup.hooks.rerender()
    assert.equal(submit().props.disabled, false)
    submit().props.onClick()
    submit().props.onClick()
    tree = setup.hooks.rerender()
    assert.equal(updateBodies.length, 1, 'saving is locked against a double submit')
    assert.equal(submit().props.disabled, true)
    assert.ok(flatText(submit().children).includes(setup.en['followups.savingChanges']))
    assert.deepEqual(updateBodies[0], {
      id: 'fu-edit',
      updatedAt: '2026-11-15T07:00:01.000Z',
      text: 'Edited wording.',
      targetWorkspaceId: 'ws-docs',
      removeAttachmentIds: ['img-old', 'file-old'],
    })
    assert.equal('addImages' in updateBodies[0], false, 'existing images are never resent as base64')
    assert.equal('addFileIds' in updateBodies[0], false, 'existing files are never resent as staged ids')
    const returned = { ...row, text: 'Edited wording.', targetWorkspaceId: 'ws-docs', images: [], files: [], updatedAt: '2026-11-15T07:00:09.000Z' }
    updateDeferred.resolve(okEnvelope({ followup: returned }))
    tree = await flushAsync(setup.hooks)
    assert.equal(setup.updated.length, 1)
    assert.equal(setup.updated[0].id, 'fu-edit')
    assert.equal(setup.updated[0].updatedAt, '2026-11-15T07:00:09.000Z')
  } finally {
    setup.cleanup()
  }
})

test('edit dialog adds new images and files through attach, drop and paste, omits local removals, and sends only additions', async () => {
  const row = editDialogRow()
  const updateBodies = []
  const instances = []
  class FakeFileReader {
    readAsDataURL(file) {
      this.result = file.dataUrl
      if (typeof this.onload === 'function') this.onload()
    }
  }
  class FakeXHR {
    constructor() {
      this.upload = {}
      this.status = 0
      this.responseText = ''
      instances.push(this)
    }
    open(method, url) {
      this.method = method
      this.url = url
    }
    send(file) {
      this.file = file
    }
    respond(payload) {
      this.status = 200
      this.responseText = JSON.stringify(payload)
      if (typeof this.onload === 'function') this.onload()
    }
  }
  const setup = await setupDialog({
    editRow: row,
    setupEnv: () => {
      globalThis.FileReader = FakeFileReader
      globalThis.XMLHttpRequest = FakeXHR
    },
    handler: async (call) => {
      if (call.url.endsWith('/followups/sources')) {
        return okEnvelope({
          items: [dialogSource('row-1', 'Fix checkout tests', 1, 'ws-shop')],
          workspaces: dialogWorkspaces,
          now: Date.parse('2026-11-15T08:00:00.000Z'),
          totalEligible: 1,
        })
      }
      if (call.url.endsWith('/followups/update')) {
        updateBodies.push(call.body)
        return okEnvelope({ followup: { ...row, updatedAt: '2026-11-15T07:00:09.000Z' } })
      }
      throw new Error('unexpected ' + call.url)
    },
  })
  try {
    let tree = await flushAsync(setup.hooks)
    const fileInput = () => nodesOf(tree).find(node => node.type === 'input' && node.props.type === 'file')
    const submit = () => nodesOf(tree).find(node => node.type === 'button' && String(node.props.className).includes('dsm-fu-submit'))
    const dialog = () => nodesByClass(tree, 'dsm-dialog')[0]
    const chip = text => nodesByClass(tree, 'dsm-attach').find(node => flatText(node.children).includes(text))
    const removeIn = text => nodesOf(chip(text)).find(node => node.type === 'button' && String(node.props.className).includes('dsm-attach-remove'))

    fileInput().props.onChange({
      target: {
        files: [{ name: 'remove-me.png', type: 'image/png', size: 20, dataUrl: 'data:image/png;base64,UkVN' }],
        value: '',
      },
    })
    tree = await flushAsync(setup.hooks)
    assert.ok(chip('remove-me.png'))
    removeIn('remove-me.png').props.onClick()
    tree = setup.hooks.rerender()
    assert.equal(chip('remove-me.png'), undefined, 'newly added attachments can be removed locally before save')

    fileInput().props.onChange({
      target: {
        files: [{ name: 'added.png', type: 'image/png', size: 30, dataUrl: 'data:image/png;base64,QURBRA==' }],
        value: '',
      },
    })
    tree = await flushAsync(setup.hooks)
    assert.ok(chip('added.png'))
    dialog().props.onDrop({
      preventDefault: noop,
      dataTransfer: {
        files: [{ name: 'dropped.pdf', type: 'application/pdf', size: 42 }],
        types: ['Files'],
      },
    })
    tree = setup.hooks.rerender()
    assert.equal(instances.length, 1, 'drop starts the existing upload path for new files')
    assert.equal(submit().props.disabled, true, 'pending upload blocks saving an edit')
    assert.ok(findNodeByText(tree, setup.en['followups.editUploadsPending']))
    instances[0].respond({ ok: true, value: { fileId: 'stage-dropped', name: 'dropped.pdf', bytes: 42 } })
    tree = await flushAsync(setup.hooks)
    assert.ok(chip('dropped.pdf'))
    dialog().props.onPaste({
      preventDefault: noop,
      clipboardData: {
        files: [{ name: 'pasted.png', type: 'image/png', size: 50, dataUrl: 'data:image/png;base64,UEFTVEU=' }],
      },
    })
    tree = await flushAsync(setup.hooks)
    assert.ok(chip('pasted.png'))
    assert.equal(nodesByClass(tree, 'dsm-attach').length, 5, 'two existing attachments plus the three new attachments')
    assert.equal(submit().props.disabled, false)
    submit().props.onClick()
    tree = await flushAsync(setup.hooks)
    assert.equal(updateBodies.length, 1)
    assert.deepEqual(updateBodies[0], {
      id: 'fu-edit',
      updatedAt: '2026-11-15T07:00:01.000Z',
      addImages: [
        { data: 'QURBRA==', mediaType: 'image/png', name: 'added.png' },
        { data: 'UEFTVEU=', mediaType: 'image/png', name: 'pasted.png' },
      ],
      addFileIds: ['stage-dropped'],
    })
    assert.equal('text' in updateBodies[0], false)
    assert.equal('targetWorkspaceId' in updateBodies[0], false)
    assert.equal('removeAttachmentIds' in updateBodies[0], false)
    assert.equal(setup.updated.length, 1)
  } finally {
    setup.cleanup()
  }
})

test('edit conflict keeps the draft, advances only the version for a deliberate retry, and reports non-waiting rows', async () => {
  {
    const row = editDialogRow()
    const current = { ...row, text: 'Changed in another tab.', updatedAt: '2026-11-15T07:00:05.000Z' }
    const updateBodies = []
    let attempt = 0
    const setup = await setupDialog({
      editRow: row,
      handler: async (call) => {
        if (call.url.endsWith('/followups/sources')) {
          return okEnvelope({ items: [], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 0 })
        }
        if (call.url.endsWith('/followups/update')) {
          updateBodies.push(call.body)
          attempt += 1
          if (attempt === 1) return errorEnvelope('conflict', { current })
          return okEnvelope({ followup: { ...current, text: 'My draft.', updatedAt: '2026-11-15T07:00:09.000Z' } })
        }
        throw new Error('unexpected ' + call.url)
      },
    })
    try {
      let tree = await flushAsync(setup.hooks)
      const textarea = () => nodesOf(tree).find(node => node.type === 'textarea')
      const submit = () => nodesOf(tree).find(node => node.type === 'button' && String(node.props.className).includes('dsm-fu-submit'))
      textarea().props.onChange({ target: { value: 'My draft.' } })
      tree = setup.hooks.rerender()
      submit().props.onClick()
      tree = await flushAsync(setup.hooks)
      assert.equal(updateBodies.length, 1)
      assert.equal(updateBodies[0].updatedAt, row.updatedAt)
      assert.equal(setup.conflicts.length, 1, 'current row is handed back for upsert')
      assert.equal(setup.conflicts[0].updatedAt, current.updatedAt)
      assert.equal(textarea().props.value, 'My draft.', 'draft stays visible after a conflict')
      assert.ok(findNodeByText(tree, setup.en['followups.editConflict']))
      assert.equal(submit().props.disabled, false, 'a deliberate second Save is possible')
      assert.equal(setup.updated.length, 0, 'the first attempt did not silently overwrite')
      submit().props.onClick()
      tree = await flushAsync(setup.hooks)
      assert.equal(updateBodies.length, 2)
      assert.equal(updateBodies[1].updatedAt, current.updatedAt, 'retry uses the returned version as its baseline')
      assert.equal(updateBodies[1].text, 'My draft.')
      assert.equal(setup.updated.length, 1)
    } finally {
      setup.cleanup()
    }
  }
  {
    const row = editDialogRow()
    const firing = { ...row, status: 'firing', updatedAt: '2026-11-15T07:00:05.000Z' }
    let attempts = 0
    const setup = await setupDialog({
      editRow: row,
      handler: async (call) => {
        if (call.url.endsWith('/followups/sources')) {
          return okEnvelope({ items: [], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 0 })
        }
        if (call.url.endsWith('/followups/update')) {
          attempts += 1
          return errorEnvelope('not-waiting', { current: firing })
        }
        throw new Error('unexpected ' + call.url)
      },
    })
    try {
      let tree = await flushAsync(setup.hooks)
      nodesOf(tree).find(node => node.type === 'textarea').props.onChange({ target: { value: 'Too late.' } })
      tree = setup.hooks.rerender()
      nodesOf(tree).find(node => node.type === 'button' && String(node.props.className).includes('dsm-fu-submit')).props.onClick()
      tree = await flushAsync(setup.hooks)
      assert.equal(attempts, 1)
      assert.equal(setup.conflicts.length, 1)
      assert.equal(setup.conflicts[0].status, 'firing')
      assert.equal(setup.updated.length, 0)
      assert.equal(setup.closed.length, 0, 'the page closes and reports a non-waiting conflict through its callback')
    } finally {
      setup.cleanup()
    }
  }
})

test('dialog common path: loading, full search, selection, timing, workspace follow/override, draft preservation and locked submit', async () => {
  const sources = [
    dialogSource('row-1', 'Fix checkout tests', 2, 'ws-shop'),
    dialogSource('row-2', 'Review release notes', 5, 'ws-other'),
    dialogSource('row-3', 'Deploy notes', 7, 'ws-shop'),
    dialogSource('row-4', 'Build logs', 9, 'ws-docs'),
    dialogSource('row-5', 'Refactor plan', 11, 'ws-shop'),
    dialogSource('row-6', 'Oldest docs session', 40, 'ws-docs'),
    dialogSource('row-7', 'Another old one', 50, 'ws-shop'),
    dialogSource('row-blank', '', 1, 'ws-shop', { blank: true }),
  ]
  const createDeferred = deferred()
  const createBodies = []
  const { hooks, internals, fetchStub, en, t, created, closed, tree: firstTree, cleanup } = await setupDialog({
    handler: async (call) => {
      if (call.url.includes('/followups/sources?sessionId=')) {
        const id = decodeURIComponent(call.url.split('sessionId=')[1])
        const row = sources.find(item => item.id === id)
        return okEnvelope({
          items: sources,
          workspaces: dialogWorkspaces,
          now: Date.parse('2026-11-15T08:00:00.000Z'),
          totalEligible: sources.length,
          selected: row,
          timing: id === 'row-2' ? 'stopped' : 'already-answered',
        })
      }
      if (call.url.endsWith('/followups/sources')) {
        return okEnvelope({
          items: sources,
          workspaces: dialogWorkspaces,
          now: Date.parse('2026-11-15T08:00:00.000Z'),
          totalEligible: sources.length,
        })
      }
      if (call.url.endsWith('/followups/create')) {
        createBodies.push(call.body)
        return createDeferred.promise
      }
      throw new Error('unexpected URL ' + call.url)
    },
  })
  try {
    assert.ok(findNodeByText(firstTree, 'Loading…'), 'loading state shows before the source list arrives')
    assert.equal(nodesByClass(firstTree, 'dsm-fu-option').length, 0)
    const listCalls = () => fetchStub.calls.filter(call => call.url.endsWith('/followups/sources')).length
    assert.equal(listCalls(), 1, 'dialog open fetches the source list fresh')

    let tree = await flushAsync(hooks)
    const options = () => nodesOf(tree).filter(node => node.props?.role === 'option')
    assert.equal(options().length, 5, 'only five latest nonblank sessions show')
    assert.equal(options().some(node => flatText(node.children).includes('Another old one')), false)
    assert.ok(nodesOf(tree).some(node => node.type === 'input' && node.props.type === 'search'),
      'more than five eligible sessions reveal the search field')

    const filter = nodesOf(tree).find(node => node.type === 'input' && node.props.type === 'search')
    filter.props.onChange({ target: { value: 'oldest docs' } })
    tree = hooks.rerender()
    assert.equal(options().length, 1, 'search reaches rows beyond the latest five')
    assert.ok(flatText(options()[0].children).includes('Oldest docs session'))
    filter.props.onChange({ target: { value: 'nothing-like-this' } })
    tree = hooks.rerender()
    assert.equal(options().length, 0)
    assert.ok(findNodeByText(tree, en['followups.noMatches']))
    // Find a different input node after the render tree changed.
    nodesOf(tree).find(node => node.type === 'input' && node.props.type === 'search')
      .props.onChange({ target: { value: '' } })
    tree = hooks.rerender()
    assert.equal(options().length, 5)

    options()[0].props.onClick()
    tree = hooks.rerender()
    assert.equal(nodesByClass(tree, 'dsm-fu-picker').length, 0, 'selecting collapses the picker')
    assert.ok(nodesByClass(tree, 'dsm-fu-source-title').some(node => flatText(node.children).includes('Fix checkout tests')))
    assert.equal(findButtonByText(tree, 'Change') !== undefined, true)
    const destSelect = () => nodesOf(tree).find(node => node.type === 'select')
    assert.equal(destSelect().props.value, 'ws-shop', 'destination defaults to the source workspace')
    assert.ok(nodesOf(destSelect()).some(node => node.type === 'option' && flatText(node.children) === 'Shop'))
    assert.ok(nodesOf(destSelect()).some(node => node.type === 'option' && flatText(node.children) === 'Docs'))

    tree = await flushAsync(hooks)
    assert.ok(findNodeByText(tree, en['followups.timing.alreadyAnswered']),
      'timing hint comes from the fresh source lookup')

    const textarea = () => nodesOf(tree).find(node => node.type === 'textarea')
    textarea().props.onChange({ target: { value: 'Review the checkout changes.' } })
    tree = hooks.rerender()
    assert.equal(textarea().props.value, 'Review the checkout changes.')

    // Choose a destination override explicitly, then change the source again.
    destSelect().props.onChange({ target: { value: 'ws-docs' } })
    tree = hooks.rerender()
    assert.equal(destSelect().props.value, 'ws-docs')
    findButtonByText(tree, 'Change').props.onClick()
    tree = hooks.rerender()
    assert.equal(nodesByClass(tree, 'dsm-fu-option').length, 5)
    options().find(node => flatText(node.children).includes('Review release notes')).props.onClick()
    tree = hooks.rerender()
    assert.ok(nodesByClass(tree, 'dsm-fu-source-title').some(node => flatText(node.children).includes('Review release notes')))
    assert.equal(destSelect().props.value, 'ws-docs', 'explicit destination override survives source changes')
    assert.equal(textarea().props.value, 'Review the checkout changes.', 'message survives source changes')
    tree = await flushAsync(hooks)
    assert.ok(findNodeByText(tree, en['followups.timing.stopped']))

    // With override cleared, destination follows the new source again.
    destSelect().props.onChange({ target: { value: '' } })
    tree = hooks.rerender()
    assert.equal(destSelect().props.value, 'ws-other', 'destination follows a source with no override')
    destSelect().props.onChange({ target: { value: 'ws-docs' } })
    tree = hooks.rerender()

    const submitButton = () => nodesOf(tree).find(node => node.type === 'button' && String(node.props.className).includes('dsm-fu-submit'))
    assert.equal(submitButton().props.disabled, false)
    submitButton().props.onClick()
    submitButton().props.onClick()
    await tick()
    assert.equal(createBodies.length, 1, 'duplicate submit is locked synchronously')
    assert.match(createBodies[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.equal(createBodies[0].sourceSessionId, 'row-2')
    assert.equal(createBodies[0].targetWorkspaceId, 'ws-docs')
    assert.equal(createBodies[0].text, 'Review the checkout changes.')
    assert.deepEqual(createBodies[0].images, [])
    assert.deepEqual(createBodies[0].fileIds, [])
    assert.equal(createBodies[0].timeZone, 'UTC')
    tree = hooks.rerender()
    assert.equal(submitButton().props.disabled, true)
    assert.ok(flatText(submitButton().children).includes(en['followups.queuing']))

    const createdRow = {
      id: 'fu-created',
      status: 'waiting',
      sourceSessionId: 'row-2',
      sourceTitle: 'Review release notes',
      sourceShortId: 'row-2',
      targetWorkspaceId: 'ws-docs',
      targetWorkspaceTitle: 'Docs',
      targetWorkspacePath: 'C:/docs',
      text: 'Review the checkout changes.',
      imageCount: 0,
      fileCount: 0,
      createdAt: '2026-11-15T08:00:00.000Z',
      updatedAt: '2026-11-15T08:00:01.000Z',
      attempts: 0,
    }
    createDeferred.resolve(okEnvelope({ followup: createdRow }))
    await flushAsync(hooks)
    assert.equal(created.length, 1)
    assert.equal(created[0][0].id, 'fu-created')
    assert.equal(created[0][1].workspaceId, 'ws-docs')
    assert.equal(created[0][1].workspaceTitle, 'Docs')
    assert.deepEqual(closed, [])
  } finally {
    cleanup()
  }
})

test('preselection validates the unique current session through the Host and otherwise opens the picker unselected', async () => {
  // 1. Unique current nonblank root validates and collapses to the source card.
  {
    const current = dialogSource('cur', 'Fix checkout tests', 1, 'ws-shop')
    const other = dialogSource('other', 'Other chat', 2, 'ws-docs')
    const sources = [current, other]
    const createBodies = []
    const selectedRow = { ...current }
    const setup = await setupDialog({
      byId: {
        cur: { id: 'cur', retainedBy: { mainView: 1 }, blank: false },
        other: { id: 'other', retainedBy: { mainView: 0 } },
      },
      handler: async (call) => {
        if (call.url.includes('/followups/sources?sessionId=')) {
          assert.equal(call.url.split('sessionId=')[1], 'cur')
          return okEnvelope({
            items: sources, workspaces: dialogWorkspaces, now: Date.parse('2026-11-15T08:00:00.000Z'), totalEligible: 2,
            selected: current, timing: 'stopped',
          })
        }
        if (call.url.endsWith('/followups/sources')) {
          return okEnvelope({ items: sources, workspaces: dialogWorkspaces, now: Date.parse('2026-11-15T08:00:00.000Z'), totalEligible: 2 })
        }
        if (call.url.endsWith('/followups/create')) {
          createBodies.push(call.body)
          return okEnvelope({ followup: { id: 'fu-new', status: 'waiting', sourceSessionId: 'cur', targetWorkspaceId: 'ws-shop', text: call.body.text } })
        }
        throw new Error('unexpected ' + call.url)
      },
    })
    try {
      assert.ok(findNodeByText(setup.tree, setup.en['followups.checkingCurrent']),
        'the dialog shows a loading source state while validating')
      assert.equal(nodesByClass(setup.tree, 'dsm-fu-option').length, 0)
      let tree = await flushAsync(setup.hooks)
      assert.ok(nodesByClass(tree, 'dsm-fu-source-title').some(node => flatText(node.children).includes('Fix checkout tests')))
      assert.equal(nodesByClass(tree, 'dsm-fu-picker').length, 0, 'a validated current root stays collapsed')
      assert.ok(findNodeByText(tree, setup.en['followups.timing.stopped']))
      const dest = nodesOf(tree).find(node => node.type === 'select')
      assert.equal(dest.props.value, 'ws-shop')
      const textarea = nodesOf(tree).find(node => node.type === 'textarea')
      textarea.props.onChange({ target: { value: 'Review it' } })
      tree = setup.hooks.rerender()
      nodesOf(tree).find(node => node.type === 'button' && String(node.props.className).includes('dsm-fu-submit')).props.onClick()
      await flushAsync(setup.hooks)
      assert.equal(createBodies.length, 1)
      assert.equal(createBodies[0].sourceSessionId, 'cur')
      assert.equal(createBodies[0].targetWorkspaceId, 'ws-shop')
      assert.equal(setup.created.length, 1)
      assert.equal(setup.created[0][0].id, 'fu-new')
      assert.equal(setup.created[0][1].workspaceTitle, 'Shop')
    } finally {
      setup.cleanup()
    }
  }

  // 2. Fresh Host validation rejects a now-blank root: unselected picker.
  {
    const blankCurrent = dialogSource('cur', '', 1, 'ws-shop', { blank: true })
    const other = dialogSource('other', 'Other chat', 2, 'ws-docs')
    const setup = await setupDialog({
      byId: { cur: { id: 'cur', retainedBy: { mainView: 1 } } },
      handler: async (call) => {
        if (call.url.includes('/followups/sources?sessionId=')) {
          return okEnvelope({
            items: [blankCurrent, other], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 2,
            selected: blankCurrent, timing: 'empty',
          })
        }
        return okEnvelope({ items: [blankCurrent, other], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 2 })
      },
    })
    try {
      let tree = await flushAsync(setup.hooks)
      assert.equal(nodesByClass(tree, 'dsm-fu-picker').length, 1, 'invalid current root opens the picker')
      assert.equal(nodesByClass(tree, 'dsm-fu-source-title').length, 0, 'no source is selected silently')
      assert.equal(nodesOf(tree).filter(node => node.props?.role === 'option').length, 1,
        'blank rows are omitted from latest results')
      assert.ok(findNodeByText(tree, setup.en['followups.needSource']))
      assert.equal(nodesOf(tree).find(node => String(node.props?.className).includes('dsm-fu-submit')).props.disabled, true)
      // The blank root can still be resolved explicitly from Session ID mode.
      findButtonByText(tree, setup.en['followups.tabId']).props.onClick()
      tree = setup.hooks.rerender()
      const idInput = nodesOf(tree).find(node => node.type === 'input' && node.props.type === 'text')
      idInput.props.onChange({ target: { value: 'cur' } })
      tree = await flushAsync(setup.hooks)
      assert.ok(findNodeByText(tree, setup.en['followups.blankSession']))
      assert.ok(findNodeByText(tree, setup.en['followups.timing.empty']))
      findButtonByText(tree, setup.en['followups.idUse']).props.onClick()
      tree = setup.hooks.rerender()
      assert.equal(nodesByClass(tree, 'dsm-fu-picker').length, 0)
      assert.ok(nodesByClass(tree, 'dsm-fu-source-title').some(node => flatText(node.children).includes(setup.en['followups.blankSession'])))
    } finally {
      setup.cleanup()
    }
  }

  // 3. Missing or ambiguous main-view rows never trigger a candidate lookup.
  for (const byId of [
    {},
    {
      a: { id: 'a', retainedBy: { mainView: 1 } },
      b: { id: 'b', retainedBy: { mainView: 2 } },
    },
  ]) {
    const setup = await setupDialog({
      byId,
      handler: async (call) => {
        if (call.url.includes('?sessionId=')) throw new Error('candidate lookup must not run')
        return okEnvelope({
          items: [dialogSource('a', 'Alpha', 1, 'ws-shop')],
          workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 1,
        })
      },
    })
    try {
      const tree = await flushAsync(setup.hooks)
      assert.equal(nodesByClass(tree, 'dsm-fu-picker').length, 1)
      assert.equal(nodesByClass(tree, 'dsm-fu-option').length, 1)
      assert.equal(nodesByClass(tree, 'dsm-fu-source-title').length, 0)
    } finally {
      setup.cleanup()
    }
  }
})

test('Session ID lookup survives a failed list, ignores stale answers, keeps selection until chosen, and supports blank roots', async () => {
  const older = dialogSource('old', 'Older session', 30, 'ws-shop')
  const newer = dialogSource('new', 'Newer session', 2, 'ws-docs')
  const blank = dialogSource('blank', '', 1, 'ws-shop', { blank: true })
  const deferredOld = deferred()
  const deferredNew = deferred()
  let listAttempts = 0
  const setup = await setupDialog({
    handler: async (call) => {
      if (call.url.includes('/followups/sources?sessionId=')) {
        const id = decodeURIComponent(call.url.split('sessionId=')[1])
        if (id === 'old') return deferredOld.promise
        if (id === 'new') return deferredNew.promise
        if (id === 'arch') return errorEnvelope('archived-session')
        if (id === 'blank') {
          return okEnvelope({
            items: [newer, older], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 2,
            selected: blank, timing: 'empty',
          })
        }
        return errorEnvelope('unknown-session')
      }
      if (call.url.endsWith('/followups/sources')) {
        listAttempts += 1
        if (listAttempts === 1) return errorEnvelope('internal')
        return okEnvelope({
          items: [newer, older], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 2,
        })
      }
      throw new Error('unexpected ' + call.url)
    },
  })
  try {
    let tree = await flushAsync(setup.hooks)
    assert.ok(findNodeByText(tree, setup.en['followups.sessionsError']), 'a failed list says it failed')
    assert.equal(findNodeByText(tree, setup.en['followups.noSessions']), undefined, 'a failed list is not empty')
    assert.ok(findButtonByText(tree, setup.en['followups.retryLoad']), 'failed list offers Retry')

    findButtonByText(tree, setup.en['followups.tabId']).props.onClick()
    tree = setup.hooks.rerender()
    assert.ok(nodesOf(tree).some(node => node.type === 'label' && flatText(node.children) === setup.en['followups.idLabel']))
    const idInput = () => nodesOf(tree).find(node => node.type === 'input' && node.props.type === 'text')
    idInput().props.onChange({ target: { value: '  old  ' } })
    tree = setup.hooks.rerender()
    assert.ok(findNodeByText(tree, setup.en['followups.idLoading']))
    assert.equal(nodesOf(tree).find(node => String(node.props?.className).includes('dsm-fu-submit')).props.disabled, true)
    idInput().props.onChange({ target: { value: 'new' } })
    tree = setup.hooks.rerender()
    deferredNew.resolve(okEnvelope({
      workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 2,
      selected: newer, timing: 'empty',
    }))
    tree = await flushAsync(setup.hooks)
    assert.ok(nodesByClass(tree, 'dsm-fu-preview-card').some(node => flatText(node.children).includes('Newer session')))
    assert.ok(nodesByClass(tree, 'dsm-fu-preview-card').some(node => flatText(node.children).includes('Docs')))
    assert.ok(findNodeByText(tree, setup.en['followups.timing.empty']))
    assert.equal(nodesOf(tree).find(node => String(node.props?.className).includes('dsm-fu-submit')).props.disabled, true,
      'preview alone does not select the source')
    // The older lookup resolves later and must not replace the preview.
    deferredOld.resolve(okEnvelope({
      workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 2,
      selected: older, timing: 'already-answered',
    }))
    tree = await flushAsync(setup.hooks)
    assert.ok(nodesByClass(tree, 'dsm-fu-preview-card').some(node => flatText(node.children).includes('Newer session')))
    assert.equal(flatText(tree).includes('Older session'), false, 'stale lookup cannot replace the preview')

    findButtonByText(tree, setup.en['followups.idUse']).props.onClick()
    tree = setup.hooks.rerender()
    assert.equal(nodesByClass(tree, 'dsm-fu-picker').length, 0)
    assert.ok(nodesByClass(tree, 'dsm-fu-source-title').some(node => flatText(node.children).includes('Newer session')))
    assert.equal(nodesOf(tree).find(node => node.type === 'select').props.value, 'ws-docs',
      'workspaces from the independent lookup make the destination usable after list failure')

    const textarea = () => nodesOf(tree).find(node => node.type === 'textarea')
    textarea().props.onChange({ target: { value: 'Keep me' } })
    tree = setup.hooks.rerender()
    textarea().props.onChange({ target: { value: 'Keep me' } })

    // Reopen the picker; latest list is still the failed one, but Retry works.
    findButtonByText(tree, setup.en['followups.change']).props.onClick()
    tree = setup.hooks.rerender()
    findButtonByText(tree, setup.en['followups.retryLoad']).props.onClick()
    tree = await flushAsync(setup.hooks)
    assert.equal(nodesByClass(tree, 'dsm-fu-option').length, 2, 'Retry reloads the source list')

    // Archived IDs stay visible inline and block nothing in the draft.
    findButtonByText(tree, setup.en['followups.tabId']).props.onClick()
    tree = setup.hooks.rerender()
    nodesOf(tree).find(node => node.type === 'input' && node.props.type === 'text')
      .props.onChange({ target: { value: 'arch' } })
    tree = await flushAsync(setup.hooks)
    assert.ok(findNodeByText(tree, setup.en['followups.sourceError.archivedSession']))
    assert.ok(nodesByClass(tree, 'dsm-fu-picker').length === 1, 'invalid replacement keeps submit blocked')

    // Blank root can be selected explicitly by ID.
    nodesOf(tree).find(node => node.type === 'input' && node.props.type === 'text')
      .props.onChange({ target: { value: 'blank' } })
    tree = await flushAsync(setup.hooks)
    assert.ok(findNodeByText(tree, setup.en['followups.blankSession']))
    findButtonByText(tree, setup.en['followups.idUse']).props.onClick()
    tree = setup.hooks.rerender()
    assert.ok(nodesByClass(tree, 'dsm-fu-source-title').some(node => flatText(node.children).includes(setup.en['followups.blankSession'])))
    assert.equal(textarea().props.value, 'Keep me', 'source changes preserve the typed message')
    assert.equal(nodesOf(tree).find(node => node.type === 'select').props.value, 'ws-shop')
  } finally {
    setup.cleanup()
  }
})

test('picker keyboard navigation, Escape precedence, and dirty discard confirmation', async () => {
  const sources = Array.from({ length: 6 }, (_, index) => dialogSource(
    'k-' + String(index + 1),
    'Keyboard session ' + String(index + 1),
    index + 1,
    index % 2 === 0 ? 'ws-shop' : 'ws-docs',
  ))
  const setup = await setupDialog({
    handler: async (call) => {
      if (call.url.includes('?sessionId=')) {
        const id = decodeURIComponent(call.url.split('sessionId=')[1])
        const row = sources.find(item => item.id === id)
        return okEnvelope({ items: sources, workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 6, selected: row, timing: 'already-answered' })
      }
      return okEnvelope({ items: sources, workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 6 })
    },
  })
  try {
    let tree = await flushAsync(setup.hooks)
    const picker = () => nodesByClass(tree, 'dsm-fu-picker')[0]
    const activeOption = () => nodesByClass(tree, 'dsm-fu-option-active')[0]
    const optionTitles = () => nodesByClass(tree, 'dsm-fu-option').map(node => flatText(node.children))
    assert.equal(optionTitles()[0].startsWith('Keyboard session 1'), true, 'newest eligible row is first')
    assert.equal(nodesOf(tree).find(node => node.props?.role === 'listbox').props['aria-activedescendant'],
      activeOption().props.id)

    const key = (name, tagName = 'DIV') => {
      picker().props.onKeyDown({ key: name, target: { tagName }, preventDefault: noop, stopPropagation: noop })
      tree = setup.hooks.rerender()
    }
    key('ArrowDown')
    assert.equal(flatText(activeOption().children).startsWith('Keyboard session 2'), true)
    key('ArrowDown')
    assert.equal(flatText(activeOption().children).startsWith('Keyboard session 3'), true)
    key('ArrowUp')
    assert.equal(flatText(activeOption().children).startsWith('Keyboard session 2'), true)
    key('End')
    assert.equal(flatText(activeOption().children).startsWith('Keyboard session 5'), true, 'list shows five latest')
    key('Home')
    assert.equal(flatText(activeOption().children).startsWith('Keyboard session 1'), true)
    key(' Enter '.trim())
    assert.equal(nodesByClass(tree, 'dsm-fu-picker').length, 0, 'Enter selects the active option')
    assert.ok(nodesByClass(tree, 'dsm-fu-source-title').some(node => flatText(node.children).includes('Keyboard session 1')))

    // Filter searches all six (the sixth is outside the visible five) and Enter selects.
    findButtonByText(tree, setup.en['followups.change']).props.onClick()
    tree = setup.hooks.rerender()
    const filterInput = () => nodesOf(tree).find(node => node.type === 'input' && node.props.type === 'search')
    filterInput().props.onChange({ target: { value: 'Keyboard session 6' } })
    tree = setup.hooks.rerender()
    assert.equal(nodesByClass(tree, 'dsm-fu-option').length, 1)
    assert.equal(flatText(nodesByClass(tree, 'dsm-fu-option')[0].children).includes('Keyboard session 6'), true)
    key(' Enter '.trim(), 'INPUT')
    assert.equal(nodesByClass(tree, 'dsm-fu-picker').length, 0)
    assert.ok(nodesByClass(tree, 'dsm-fu-source-title').some(node => flatText(node.children).includes('Keyboard session 6')))

    // Escape in the picker returns to the prior selection instead of closing.
    const textarea = () => nodesOf(tree).find(node => node.type === 'textarea')
    assert.equal(textarea().props.onKeyDown, undefined, 'textarea lets Enter insert a newline')
    textarea().props.onChange({ target: { value: 'A draft in progress' } })
    tree = setup.hooks.rerender()
    findButtonByText(tree, setup.en['followups.change']).props.onClick()
    tree = setup.hooks.rerender()
    assert.equal(nodesByClass(tree, 'dsm-fu-picker').length, 1)
    const escape = () => {
      const dialog = nodesByClass(tree, 'dsm-dialog')[0]
      dialog.props.onKeyDown({ key: 'Escape', preventDefault: noop, stopPropagation: noop })
      tree = setup.hooks.rerender()
    }
    escape()
    assert.equal(nodesByClass(tree, 'dsm-fu-picker').length, 0)
    assert.ok(nodesByClass(tree, 'dsm-fu-source-title').some(node => flatText(node.children).includes('Keyboard session 6')))
    assert.equal(textarea().props.value, 'A draft in progress', 'Escape in picker keeps the draft')
    assert.equal(setup.closed.length, 0)

    // Dirty close asks first; Escape inside the confirmation only cancels it.
    const closeButton = () => nodesOf(tree).find(node => node.type === 'button' && node.props['aria-label'] === setup.en['dialog.close'])
    closeButton().props.onClick()
    tree = setup.hooks.rerender()
    assert.ok(findNodeByText(tree, setup.en['followups.discardTitle']))
    escape()
    assert.equal(findNodeByText(tree, setup.en['followups.discardTitle']), undefined, 'Escape closes the innermost confirm')
    assert.equal(textarea().props.value, 'A draft in progress')
    closeButton().props.onClick()
    tree = setup.hooks.rerender()
    findButtonByText(tree, setup.en['followups.discardNo']).props.onClick()
    tree = setup.hooks.rerender()
    assert.equal(findNodeByText(tree, setup.en['followups.discardTitle']), undefined)
    assert.equal(textarea().props.value, 'A draft in progress', 'Keep editing preserves the draft')
    closeButton().props.onClick()
    tree = setup.hooks.rerender()
    findButtonByText(tree, setup.en['followups.discardYes']).props.onClick()
    tree = setup.hooks.rerender()
    assert.equal(setup.closed.length, 1, 'Discard closes the dialog')
  } finally {
    setup.cleanup()
  }
})

test('failed saves keep the full draft, explain the localized reason, and reuse the draft id only while unchanged', async () => {
  const source = dialogSource('row-1', 'Fix checkout tests', 1, 'ws-shop')
  const attempts = []
  let outcome = 0
  const setup = await setupDialog({
    handler: async (call) => {
      if (call.url.includes('?sessionId=')) {
        return okEnvelope({ items: [source], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 1, selected: source, timing: 'already-answered' })
      }
      if (call.url.endsWith('/followups/sources')) {
        return okEnvelope({ items: [source], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 1 })
      }
      if (call.url.endsWith('/followups/create')) {
        attempts.push(call.body)
        outcome += 1
        if (outcome === 1) return errorEnvelope('too-many-pending')
        if (outcome === 2) return errorEnvelope('internal')
        return okEnvelope({ followup: { id: 'fu-ok', status: 'waiting', sourceSessionId: 'row-1', targetWorkspaceId: 'ws-shop', text: call.body.text } })
      }
      throw new Error('unexpected ' + call.url)
    },
  })
  try {
    let tree = await flushAsync(setup.hooks)
    nodesByClass(tree, 'dsm-fu-option')[0].props.onClick()
    tree = setup.hooks.rerender()
    let textarea = () => nodesOf(tree).find(node => node.type === 'textarea')
    textarea().props.onChange({ target: { value: 'Hello' } })
    tree = setup.hooks.rerender()
    const submit = () => nodesOf(tree).find(node => node.type === 'button' && String(node.props.className).includes('dsm-fu-submit'))
    submit().props.onClick()
    tree = await flushAsync(setup.hooks)
    assert.ok(findNodeByText(tree, setup.en['followups.error.tooManyPending']), 'specific Host error is localized')
    assert.equal(textarea().props.value, 'Hello')
    assert.equal(submit().props.disabled, false)
    assert.equal(setup.created.length, 0)

    // Retry without edits reuses the same draft UUID.
    submit().props.onClick()
    tree = await flushAsync(setup.hooks)
    assert.equal(attempts.length, 2)
    assert.equal(attempts[1].id, attempts[0].id, 'unchanged retry reuses the draft id')
    assert.ok(findNodeByText(tree, setup.en['followups.error.generic']))
    assert.equal(textarea().props.value, 'Hello', 'failed save keeps the message')
    assert.equal(nodesOf(tree).find(node => node.type === 'select').props.value, 'ws-shop', 'failed save keeps the destination')

    // Editing invalidates the id; the next submit uses a fresh UUID and succeeds.
    textarea().props.onChange({ target: { value: 'Hello, edited' } })
    tree = setup.hooks.rerender()
    assert.equal(findNodeByText(tree, setup.en['followups.error.generic']), undefined, 'editing clears the stale failure')
    submit().props.onClick()
    tree = await flushAsync(setup.hooks)
    assert.equal(attempts.length, 3)
    assert.notEqual(attempts[2].id, attempts[0].id)
    assert.equal(attempts[2].text, 'Hello, edited')
    assert.equal(setup.created.length, 1)
  } finally {
    setup.cleanup()
  }
})

test('attachments: image-only via attach/paste/drop submits, pending/failed uploads block, retry/remove and expired files recover', async () => {
  // Image-only path: attach an image, drop another, paste a third, then submit with empty text.
  {
    const source = dialogSource('row-1', 'Fix checkout tests', 1, 'ws-shop')
    const createBodies = []
    const setup = await setupDialog({
      setupEnv: () => {
        globalThis.FileReader = class FakeFileReader {
          readAsDataURL(file) {
            this.result = file.dataUrl
            if (typeof this.onload === 'function') this.onload()
          }
        }
      },
      handler: async (call) => {
        if (call.url.includes('?sessionId=')) {
          return okEnvelope({ items: [source], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 1, selected: source, timing: 'already-answered' })
        }
        if (call.url.endsWith('/followups/sources')) {
          return okEnvelope({ items: [source], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 1 })
        }
        if (call.url.endsWith('/followups/create')) {
          createBodies.push(call.body)
          return okEnvelope({ followup: { id: 'fu-img', status: 'waiting', sourceSessionId: 'row-1', targetWorkspaceId: 'ws-shop', text: '' } })
        }
        throw new Error('unexpected ' + call.url)
      },
    })
    try {
      let tree = await flushAsync(setup.hooks)
      nodesByClass(tree, 'dsm-fu-option')[0].props.onClick()
      tree = setup.hooks.rerender()
      const fileInput = () => nodesOf(tree).find(node => node.type === 'input' && node.props.type === 'file')
      assert.ok(fileInput() !== undefined, 'Attach exposes a file input')
      assert.ok(findButtonByText(tree, setup.en['followups.attach']), 'Attach sits beside the message label')
      fileInput().props.onChange({
        target: {
          files: [{ name: 'shot.png', type: 'image/png', size: 120, dataUrl: 'data:image/png;base64,QUFBQQ==' }],
          value: '',
        },
      })
      tree = await flushAsync(setup.hooks)
      assert.equal(nodesByClass(tree, 'dsm-attach-thumb').length, 1)
      const dialog = () => nodesByClass(tree, 'dsm-dialog')[0]
      dialog().props.onDrop({
        preventDefault: noop,
        dataTransfer: {
          files: [{ name: 'drop.png', type: 'image/png', size: 80, dataUrl: 'data:image/png;base64,QkJCQg==' }],
          types: ['Files'],
        },
      })
      tree = await flushAsync(setup.hooks)
      dialog().props.onPaste({
        preventDefault: noop,
        clipboardData: {
          files: [{ name: 'paste.jpg', type: 'image/jpeg', size: 60, dataUrl: 'data:image/jpeg;base64,Q0NDQw==' }],
        },
      })
      tree = await flushAsync(setup.hooks)
      assert.equal(nodesByClass(tree, 'dsm-attach-thumb').length, 3, 'attach, drop and paste all stage images')
      const textarea = nodesOf(tree).find(node => node.type === 'textarea')
      assert.equal(textarea.props.value, '')
      assert.ok(findNodeByText(tree, setup.en['followups.historyNotCopied']))
      const submit = () => nodesOf(tree).find(node => node.type === 'button' && String(node.props.className).includes('dsm-fu-submit'))
      assert.equal(submit().props.disabled, false, 'one valid attachment suffices without text')
      submit().props.onClick()
      tree = await flushAsync(setup.hooks)
      assert.equal(createBodies.length, 1)
      assert.equal(createBodies[0].text, '')
      assert.deepEqual(createBodies[0].images, [
        { data: 'QUFBQQ==', mediaType: 'image/png', name: 'shot.png' },
        { data: 'QkJCQg==', mediaType: 'image/png', name: 'drop.png' },
        { data: 'Q0NDQw==', mediaType: 'image/jpeg', name: 'paste.jpg' },
      ])
      assert.deepEqual(createBodies[0].fileIds, [])
      assert.equal(setup.created.length, 1)
    } finally {
      setup.cleanup()
    }
  }

  // Staged file path: pending blocks, failure allows retry/remove, expiry blocks until removed.
  {
    const source = dialogSource('row-1', 'Fix checkout tests', 1, 'ws-shop')
    const instances = []
    class FakeXHR {
      constructor() {
        this.upload = {}
        this.status = 0
        this.responseText = ''
        instances.push(this)
      }
      open(method, url) {
        this.method = method
        this.url = url
      }
      send(file) {
        this.file = file
      }
      respond(payload) {
        this.status = 200
        this.responseText = JSON.stringify(payload)
        if (typeof this.onload === 'function') this.onload()
      }
      progress(value) {
        if (typeof this.upload.onprogress === 'function') {
          this.upload.onprogress({ lengthComputable: true, loaded: value, total: 1 })
        }
      }
    }
    const createBodies = []
    let createAttempt = 0
    const setup = await setupDialog({
      setupEnv: () => {
        globalThis.XMLHttpRequest = FakeXHR
      },
      handler: async (call) => {
        if (call.url.includes('?sessionId=')) {
          return okEnvelope({ items: [source], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 1, selected: source, timing: 'already-answered' })
        }
        if (call.url.endsWith('/followups/sources')) {
          return okEnvelope({ items: [source], workspaces: dialogWorkspaces, now: Date.now(), totalEligible: 1 })
        }
        if (call.url.endsWith('/followups/create')) {
          createAttempt += 1
          createBodies.push(call.body)
          if (createAttempt === 1) return errorEnvelope('unknown-file')
          return okEnvelope({ followup: { id: 'fu-file', status: 'waiting', sourceSessionId: 'row-1', targetWorkspaceId: 'ws-shop', text: call.body.text } })
        }
        throw new Error('unexpected ' + call.url)
      },
    })
    try {
      let tree = await flushAsync(setup.hooks)
      nodesByClass(tree, 'dsm-fu-option')[0].props.onClick()
      tree = setup.hooks.rerender()
      const textarea = () => nodesOf(tree).find(node => node.type === 'textarea')
      textarea().props.onChange({ target: { value: 'Send report' } })
      tree = setup.hooks.rerender()
      const attach = (file) => {
        nodesOf(tree).find(node => node.type === 'input' && node.props.type === 'file')
          .props.onChange({ target: { files: [file], value: '' } })
      }
      const submit = () => nodesOf(tree).find(node => node.type === 'button' && String(node.props.className).includes('dsm-fu-submit'))
      const chip = text => nodesByClass(tree, 'dsm-attach').find(node => flatText(node.children).includes(text))
      const removeIn = text => nodesOf(chip(text)).find(node => node.type === 'button' && String(node.props.className).includes('dsm-attach-remove'))

      // Removing a pending upload ignores its late success.
      attach({ name: 'temp.txt', type: 'text/plain', size: 5 })
      tree = setup.hooks.rerender()
      assert.equal(instances.length, 1)
      assert.equal(instances[0].url, '/api/dsh-scheduled-message/upload?name=temp.txt')
      assert.equal(instances[0].method, 'POST')
      assert.equal(submit().props.disabled, true, 'pending upload blocks submit even with text')
      removeIn('temp.txt').props.onClick()
      tree = setup.hooks.rerender()
      assert.equal(chip('temp.txt'), undefined)
      instances[0].respond({ ok: true, value: { fileId: 'temp-file', name: 'temp.txt', bytes: 5 } })
      tree = await flushAsync(setup.hooks)
      assert.equal(chip('temp.txt'), undefined, 'removed upload never attaches later')
      assert.equal(submit().props.disabled, false)

      attach({ name: 'report.pdf', type: 'application/pdf', size: 42 })
      tree = setup.hooks.rerender()
      assert.equal(instances.length, 2)
      assert.ok(findNodeByText(tree, setup.en['editor.uploading']))
      assert.ok(findNodeByText(tree, setup.en['followups.uploadsPending']))
      assert.equal(submit().props.disabled, true)
      instances[1].progress(0.5)
      tree = setup.hooks.rerender()
      instances[1].respond({ ok: false, error: { code: 'internal', message: 'fail' } })
      tree = await flushAsync(setup.hooks)
      assert.ok(findNodeByText(tree, setup.en['editor.uploadFailed']))
      assert.ok(findButtonByText(tree, setup.en['panel.retry']), 'failed upload offers Retry')
      assert.equal(submit().props.disabled, true, 'failed upload blocks submit')

      findButtonByText(tree, setup.en['panel.retry']).props.onClick()
      tree = setup.hooks.rerender()
      assert.equal(instances.length, 3, 'retry starts a fresh upload')
      instances[2].respond({ ok: true, value: { fileId: 'file-1', name: 'report.pdf', bytes: 42 } })
      tree = await flushAsync(setup.hooks)
      assert.ok(chip('report.pdf'))
      assert.equal(submit().props.disabled, false)

      // Create reports an expired staged file: draft stays, file is marked expired and blocks.
      submit().props.onClick()
      tree = await flushAsync(setup.hooks)
      assert.equal(createBodies.length, 1)
      assert.deepEqual(createBodies[0].fileIds, ['file-1'])
      assert.ok(findNodeByText(tree, setup.en['followups.error.unknownFile']))
      assert.ok(findNodeByText(tree, setup.en['followups.attachmentsExpired']))
      assert.ok(chip('report.pdf') && flatText(chip('report.pdf').children).includes(setup.en['followups.attachmentExpiredChip']))
      assert.equal(submit().props.disabled, true, 'expired file blocks retry until removed')
      assert.equal(textarea().props.value, 'Send report', 'draft text survives failed save')
      removeIn('report.pdf').props.onClick()
      tree = setup.hooks.rerender()
      assert.equal(chip('report.pdf'), undefined)
      assert.equal(submit().props.disabled, false)
      submit().props.onClick()
      tree = await flushAsync(setup.hooks)
      assert.equal(createBodies.length, 2)
      assert.deepEqual(createBodies[1].fileIds, [])
      assert.notEqual(createBodies[1].id, createBodies[0].id)
      assert.equal(setup.created.length, 1)
    } finally {
      setup.cleanup()
    }
  }
})

const makeFollowupRow = (overrides = {}) => ({
  id: 'fu-1',
  status: 'waiting',
  waitingReason: 'waiting-subagents',
  sourceSessionId: 'source-1',
  sourceTitle: 'Fix checkout tests',
  sourceShortId: 'source-1',
  targetWorkspaceId: 'ws-shop',
  targetWorkspaceTitle: 'Shop',
  targetWorkspacePath: 'C:/work/shop',
  text: 'Review the checkout changes in this workspace. Run the tests and list any remaining failures.',
  imageCount: 0,
  fileCount: 0,
  createdAt: '2026-11-15T07:00:00.000Z',
  updatedAt: '2026-11-15T07:00:01.000Z',
  attempts: 0,
  ...overrides,
})

async function setupPage(options = {}) {
  const hooks = createHookHarness()
  const plugin = await loadBundle({ react: hooks.react })
  const env = installBrowserEnv()
  if (typeof options.setupEnv === 'function') options.setupEnv(env)
  const en = JSON.parse(read('locale/en.json'))
  const t = translate(en)
  const internals = plugin.__internals
  Object.assign(internals.allState, {
    items: [], nowMs: 0, loading: false, loaded: false, error: null, finished: 0,
  })
  Object.assign(internals.followupState, {
    items: [], pending: 0, clearable: 0, loaded: false, loading: false, error: null,
    scope: { kind: 'all' }, nowMs: 0,
  })
  const opened = []
  const panelListeners = new Set()
  const layoutState = { activePanelId: internals.panelId }
  const panelInfo = options.panelInfo ?? {
    getSnapshot: () => ({ activePanelId: layoutState.activePanelId }),
    subscribe: (listener) => {
      panelListeners.add(listener)
      return () => panelListeners.delete(listener)
    },
  }
  const layout = Object.prototype.hasOwnProperty.call(options, 'layout')
    ? options.layout
    : {
      selectPanel: (id) => {
        layoutState.activePanelId = id
        for (const listener of [...panelListeners]) listener()
      },
      panelInfo,
    }
  const uiWorkspace = Object.prototype.hasOwnProperty.call(options, 'uiWorkspace')
    ? options.uiWorkspace
    : { openSession: (id) => { opened.push(id) } }
  const sessions = {
    list: { getSnapshot: () => ({ byId: options.byId ?? {} }) },
    scope: () => undefined,
  }
  const targets = options.targets ?? [
    {
      id: 'ws-shop',
      title: 'Shop',
      path: 'C:/work/shop',
      sessions: [
        { id: 'source-1', label: 'Fix checkout tests' },
        { id: 'source-2', label: 'Other chat' },
      ],
    },
    { id: 'ws-docs', title: 'Docs', path: 'C:/docs', sessions: [] },
  ]
  const now = Date.parse('2026-11-15T08:00:00.000Z')
  const state = {
    followupRows: (options.followupRows ?? []).map(row => ({ ...row })),
    followupError: null,
    followupGate: null,
    allItems: options.allItems ?? [],
    allFinished: options.allFinished ?? 0,
    followupListUrls: [],
    actionCalls: [],
    clearCalls: [],
    createCalls: [],
    updateCalls: [],
  }
  const pendingCount = rows => rows.filter(row => row.status === 'waiting' || row.status === 'firing').length
  const clearableCount = rows => rows.filter(row => row.status === 'started' || row.status === 'cancelled').length
  const fetchStub = installFetch(async (call) => {
    const url = call.url
    if (url.includes('/list-all')) {
      return okEnvelope({ items: state.allItems, finished: state.allFinished, now })
    }
    if (url.endsWith('/targets')) return okEnvelope({ workspaces: targets })
    if (url.endsWith('/repeating')) return okEnvelope({ available: false, items: [] })
    if (url.includes('/followups/sources')) {
      return okEnvelope({ items: [], workspaces: targets, now, totalEligible: 0 })
    }
    if (url.includes('/followups/list')) {
      state.followupListUrls.push(url)
      if (state.followupGate !== null) await state.followupGate
      if (state.followupError !== null) return state.followupError
      const match = /[?&]workspaceId=([^&]+)/.exec(url)
      const workspaceId = match === null ? null : decodeURIComponent(match[1])
      const rows = workspaceId === null
        ? state.followupRows
        : state.followupRows.filter(row => row.targetWorkspaceId === workspaceId)
      return okEnvelope({
        items: rows,
        pending: pendingCount(rows),
        clearable: clearableCount(rows),
        scope: workspaceId === null ? 'all' : 'workspace',
        now,
      })
    }
    const actionMatch = /\/followups\/(cancel|retry|dismiss)$/.exec(url)
    if (actionMatch !== null) {
      state.actionCalls.push({ action: actionMatch[1], body: call.body })
      if (typeof options.onAction === 'function') return options.onAction(actionMatch[1], call, state)
      return okEnvelope({ followup: null })
    }
    if (url.includes('/clear-history')) {
      state.clearCalls.push({ url, body: call.body })
      if (typeof options.onClear === 'function') return options.onClear(call, state)
      return okEnvelope({ removed: 0, followupsRemoved: 0 })
    }
    if (url.endsWith('/followups/create')) {
      state.createCalls.push(call.body)
      if (typeof options.onCreate === 'function') return options.onCreate(call, state)
      return okEnvelope({ followup: null })
    }
    if (url.endsWith('/followups/update')) {
      state.updateCalls.push(call.body)
      if (typeof options.onUpdate === 'function') return options.onUpdate(call, state)
      return okEnvelope({ followup: null })
    }
    throw new Error('unexpected page fetch ' + url)
  })
  const applied = applyHarnessPlugin(plugin, { layout, uiWorkspace, sessions })
  if (options.rememberSource !== false) internals.rememberOpenSession(options.openSessionId ?? 'source-1')
  const pageComponent = applied.registrations.find(item => item.entry.name === 'main').component
  const pageProps = { t }
  hooks.mount(pageComponent, pageProps)
  const settle = async () => {
    for (let index = 0; index < 5; index += 1) {
      await tick()
      hooks.rerender()
    }
    return hooks.tree
  }
  const cleanup = () => {
    try {
      hooks.unmount()
    } finally {
      fetchStub.restore()
      env.restore()
    }
  }
  return {
    hooks,
    plugin,
    internals,
    env,
    en,
    t,
    fetchStub,
    applied,
    pageComponent,
    pageProps,
    state,
    targets,
    opened,
    layoutState,
    panelListeners,
    settle,
    cleanup,
    get tree() {
      return hooks.tree
    },
    setPanelActive(id) {
      layoutState.activePanelId = id
      for (const listener of [...panelListeners]) listener()
    },
  }
}

function pageQueueFollowup(page, row, info) {
  let tree = page.tree
  const queueButton = findButtonByText(tree, page.en['followups.queueNew'])
  assert.ok(queueButton !== undefined, 'header exposes + Queue new session')
  queueButton.props.onClick()
  tree = page.hooks.rerender()
  const dialogElement = findElementOfType(tree, page.internals.FollowupDialog)
  assert.ok(dialogElement !== null, 'Queue new session mounts the dialog element')
  dialogElement.props.onCreated(row, info ?? { workspaceId: 'ws-shop', workspaceTitle: 'Shop', workspacePath: 'C:/work/shop' })
  return page.hooks.rerender()
}

async function pageStartRow(page, row) {
  page.state.followupRows = [row]
  await page.internals.refreshFollowupsNow()
  return page.settle()
}

test('Scheduled header: one orange Queue button, secondary Clear history, scoped follow-up counts, active section, collapsed recent history and preserved timed groups', async () => {
  const timed = makeRecord({
    id: 'timed-1',
    dueAt: '2030-11-15T09:00:00.000Z',
    text: 'Send the release checklist',
  })
  const waiting = makeFollowupRow({ id: 'fu-wait', status: 'waiting', waitingReason: 'waiting-subagents' })
  const firing = makeFollowupRow({ id: 'fu-fire', status: 'firing' })
  const failed = makeFollowupRow({
    id: 'fu-fail', status: 'failed', failureCode: 'source-unavailable', error: 'gone', recoveryAction: 'retry',
  })
  const started = makeFollowupRow({
    id: 'fu-done', status: 'started', newSessionId: 'session-started', promptAcceptedAt: '2026-11-15T07:10:00.000Z',
  })
  const cancelled = makeFollowupRow({ id: 'fu-cancel', status: 'cancelled' })
  const page = await setupPage({
    allItems: [timed],
    followupRows: [waiting, firing, failed, started, cancelled],
  })
  try {
    let tree = await page.settle()
    const queueButton = findButtonByText(tree, page.en['followups.queueNew'])
    assert.ok(queueButton !== undefined)
    assert.equal(flatText(queueButton.children), '+ Queue new session')
    assert.ok(String(queueButton.props.className).includes('dsm-btn'))
    assert.ok(String(queueButton.props.className).includes('dsm-btn-primary'))
    assert.equal(nodesByClass(tree, 'dsm-btn-primary').length, 1, 'only one filled primary action in the header')
    const clearButton = nodesByClass(tree, 'dsm-page-clear')[0]
    assert.ok(clearButton !== undefined, 'Clear history is present when settled work can be cleared')
    assert.equal(clearButton.props.className, 'dsm-page-clear', 'Clear history uses the quiet secondary class')
    assert.equal(flatText(clearButton.children), 'Clear history')

    const countLine = nodesByClass(tree, 'dsm-page-count')[0]
    assert.ok(flatText(countLine.children).includes('1 message waiting · 2 follow-ups'),
      'existing count gains only the waiting+firing follow-up suffix: ' + flatText(countLine.children))

    const headings = nodesByClass(tree, 'dsm-group-head').filter(node => node.type === 'h2').map(node => flatText(node.children))
    assert.ok(headings.some(text => text === 'Follow-up sessions (3)'), 'active + failed rows sit in the follow-up section')
    assert.equal(headings.some(text => text.includes('Recent follow-ups')), false,
      'recent history uses a toggle button, not a plain heading')
    const activeSection = nodesByClass(tree, 'dsm-fu-section')[0]
    assert.ok(activeSection !== undefined)
    const activeText = expandedText(activeSection)
    assert.ok(activeText.includes('Fix checkout tests') && activeText.includes('Shop'))
    assert.ok(activeText.includes('Waiting for subagents'))
    assert.ok(activeText.includes('Starting the new session…'))
    assert.ok(activeText.includes('The source session no longer exists.'))
    assert.equal(nodesByClass(activeSection, 'dsm-fu-card').some(node => node.props['data-followup-id'] === 'fu-done'), false)
    assert.equal(nodesByClass(activeSection, 'dsm-fu-card').some(node => node.props['data-followup-id'] === 'fu-cancel'), false)

    const flatNodes = nodesOf(tree)
    const followupIndex = flatNodes.findIndex(node => flatText(node.children) === 'Follow-up sessions (3)')
    const timedGroupIndex = flatNodes.findIndex(node => node.props?.className === 'dsm-group-head' && flatText(node.children).length > 0
      && !['Follow-up sessions (3)'].includes(flatText(node.children)))
    assert.ok(followupIndex >= 0 && timedGroupIndex > followupIndex, 'follow-up section sits above day groups')
    assert.ok(flatNodes.some(node => node.type === 'button' && flatText(node.children).includes('Send the release checklist')) === false)
    assert.ok(expandedText(tree).includes('Send the release checklist'), 'existing timed group content is preserved')

    const recentToggle = findButtonByText(tree, 'Recent follow-ups (2)')
    assert.ok(recentToggle !== undefined)
    assert.equal(recentToggle.props['aria-expanded'], false, 'recent follow-ups start collapsed')
    assert.equal(nodesByClass(tree, 'dsm-fu-card').some(node => node.props['data-followup-id'] === 'fu-done'), false)
    const openLatest = findButtonByText(tree, page.en['followups.openLatest'])
    assert.ok(openLatest !== undefined, 'collapsed history still exposes Open latest')
    openLatest.props.onClick()
    tree = page.hooks.rerender()
    assert.deepEqual(page.opened, ['session-started'], 'Open latest calls openSession once')
    assert.equal(page.state.actionCalls.length + page.state.createCalls.length, 0, 'opening never queues or mutates anything')

    findButtonByText(tree, 'Recent follow-ups (2)').props.onClick()
    tree = page.hooks.rerender()
    assert.equal(findButtonByText(tree, 'Recent follow-ups (2)').props['aria-expanded'], true)
    const recentCards = nodesByClass(tree, 'dsm-fu-recent')[0]
    assert.ok(nodesByClass(recentCards, 'dsm-fu-card').some(node => node.props['data-followup-id'] === 'fu-done'))
    const cancelledCard = nodesByClass(recentCards, 'dsm-fu-card').find(node => node.props['data-followup-id'] === 'fu-cancel')
    assert.ok(cancelledCard !== undefined)
    assert.equal(nodesOf(cancelledCard).some(node => node.type === 'button'), false, 'cancelled rows are history only')
    const startedCard = nodesByClass(recentCards, 'dsm-fu-card').find(node => node.props['data-followup-id'] === 'fu-done')
    const openButton = nodesOf(startedCard).find(node => node.type === 'button' && flatText(node.children) === 'Open')
    assert.ok(openButton !== undefined)
    openButton.props.onClick()
    page.hooks.rerender()
    assert.deepEqual(page.opened, ['session-started', 'session-started'])

    // Only recent rows: page still has content and never shows the empty state.
    page.state.followupRows = [started]
    page.state.allItems = []
    page.env.dispatchWindow('focus')
    tree = await page.settle()
    assert.equal(nodesByClass(tree, 'dsm-fu-section').length, 0, 'empty active section is hidden')
    assert.ok(nodesByClass(tree, 'dsm-fu-recent').length === 1)
    assert.equal(findNodeByText(tree, page.en['panel.empty']), undefined,
      'recent follow-ups keep the page contentful')
    assert.ok(flatText(nodesByClass(tree, 'dsm-page-count')[0].children).includes('0 messages waiting')
      && !flatText(nodesByClass(tree, 'dsm-page-count')[0].children).includes('follow-up'),
    'zero pending follow-ups hide the suffix')

    // Both lists empty: the original empty state returns.
    page.state.followupRows = []
    page.env.dispatchWindow('focus')
    tree = await page.settle()
    assert.ok(findNodeByText(tree, page.en['panel.empty']), 'empty page only when every group is empty')
  } finally {
    page.cleanup()
  }
})

test('Scheduled scope filters follow-ups by destination workspace, keeps a hidden-scope result out of the filter, and offers View all', async () => {
  const shopWaiting = makeFollowupRow({ id: 'fu-shop', status: 'waiting', targetWorkspaceId: 'ws-shop', targetWorkspaceTitle: 'Shop' })
  const docsWaiting = makeFollowupRow({
    id: 'fu-docs', status: 'waiting', targetWorkspaceId: 'ws-docs', targetWorkspaceTitle: 'Docs', targetWorkspacePath: 'C:/docs', sourceTitle: 'Docs task',
  })
  const page = await setupPage({ followupRows: [shopWaiting, docsWaiting] })
  try {
    let tree = await page.settle()
    findButtonByText(tree, page.en['panel.scopeWorkspace']).props.onClick()
    tree = await page.settle()
    assert.ok(page.state.followupListUrls.at(-1).includes('scope=workspace&workspaceId=ws-shop'),
      'follow-up list follows This workspace by destination workspace')
    assert.ok(flatText(tree).includes('fu-shop') === false) // data attributes are not text
    let cards = nodesByClass(tree, 'dsm-fu-card').map(node => node.props['data-followup-id'])
    assert.deepEqual(cards, ['fu-shop'], 'only rows destined for this workspace render')
    assert.ok(flatText(nodesByClass(tree, 'dsm-page-count')[0].children).includes('1 follow-up'))
    assert.equal(findNodeByText(tree, 'Docs task'), undefined)

    // Creating a follow-up for another workspace must not switch filters.
    const hiddenRow = makeFollowupRow({
      id: 'fu-created-docs', status: 'waiting', targetWorkspaceId: 'ws-docs', targetWorkspaceTitle: 'Docs', targetWorkspacePath: 'C:/docs', text: 'Docs-only follow-up',
    })
    tree = pageQueueFollowup(page, hiddenRow, { workspaceId: 'ws-docs', workspaceTitle: 'Docs', workspacePath: 'C:/docs' })
    page.state.followupRows.push(hiddenRow)
    tree = page.hooks.rerender()
    const hiddenNotice = nodesByClass(tree, 'dsm-fu-hidden-notice')[0]
    assert.ok(hiddenNotice !== undefined, 'out-of-scope create shows a quiet notice')
    assert.ok(flatText(hiddenNotice.children).includes('Queued in Docs'))
    const scopeButtons = nodesByClass(tree, 'dsm-scope-btn')
    assert.equal(scopeButtons.find(node => flatText(node.children) === 'This workspace').props['aria-pressed'], true,
      'filter stays on This workspace')
    assert.equal(nodesByClass(tree, 'dsm-fu-card').some(node => node.props['data-followup-id'] === 'fu-created-docs'), false)
    assert.deepEqual(page.opened, [], 'hidden-scope creation never arms auto-open')

    const viewAll = nodesByClass(hiddenNotice, 'dsm-fu-viewall')[0] ?? nodesOf(hiddenNotice).find(node => node.type === 'button')
    assert.ok(viewAll !== undefined && flatText(viewAll.children).includes('View all'))
    viewAll.props.onClick()
    tree = await page.settle()
    assert.ok(page.state.followupListUrls.at(-1).includes('scope=all'), 'View all switches the list to All')
    assert.equal(nodesByClass(tree, 'dsm-scope-btn').find(node => flatText(node.children) === 'All').props['aria-pressed'], true)
    cards = nodesByClass(tree, 'dsm-fu-card').map(node => node.props['data-followup-id'])
    assert.ok(cards.includes('fu-created-docs'), 'the queued row appears in All')
    assert.equal(nodesByClass(tree, 'dsm-fu-hidden-notice').length, 0)

    // In-scope create: row renders immediately from the action response even while the refresh is in flight.
    const gate = deferred()
    page.state.followupGate = gate.promise
    const immediateRow = makeFollowupRow({ id: 'fu-immediate', status: 'waiting', text: 'Immediate row text' })
    page.state.followupRows.push(immediateRow)
    tree = pageQueueFollowup(page, immediateRow, { workspaceId: 'ws-shop', workspaceTitle: 'Shop', workspacePath: 'C:/work/shop' })
    assert.ok(nodesByClass(tree, 'dsm-fu-card').some(node => node.props['data-followup-id'] === 'fu-immediate'),
      'new in-scope row renders without waiting for the list refresh')
    assert.ok(findNodeByText(tree, 'Follow-up queued.'))
    assert.ok(flatText(tree).includes('Stay here to open it automatically.'),
      'in-scope create under good conditions mentions guarded auto-open')
    gate.resolve()
    page.state.followupGate = null
    tree = await page.settle()
    assert.ok(nodesByClass(tree, 'dsm-fu-card').some(node => node.props['data-followup-id'] === 'fu-immediate'))
  } finally {
    page.cleanup()
  }
})

test('Scheduled page opens Edit on a waiting row, upserts conflict rows, retries with the fresh version, and reports non-waiting rows', async () => {
  {
    const original = makeFollowupRow({ id: 'fu-page-edit', status: 'waiting', text: 'Original page draft.' })
    const serverChanged = { ...original, text: 'Changed elsewhere.', updatedAt: '2026-11-15T07:00:05.000Z' }
    const saved = { ...serverChanged, text: 'My page draft.', updatedAt: '2026-11-15T07:00:09.000Z' }
    const page = await setupPage({ followupRows: [original] })
    try {
      let tree = await page.settle()
      const editButton = findButtonByText(tree, page.en['followups.edit'])
      assert.ok(editButton !== undefined, 'waiting page card has Edit')
      editButton.props.onClick()
      tree = page.hooks.rerender()
      let dialog = findElementOfType(tree, page.internals.FollowupDialog)
      assert.ok(dialog !== null && dialog.props.editRow.id === original.id, 'Edit opens the dialog in edit mode')
      assert.ok(findNodeByText(tree, page.en['followups.editTitle']))
      const listCallsBefore = page.state.followupListUrls.length
      dialog.props.onEditConflict(serverChanged)
      tree = page.hooks.rerender()
      assert.equal(page.internals.followupState.items.find(row => row.id === original.id).updatedAt, serverChanged.updatedAt,
        'conflict upserts the returned current row into the store')
      dialog = findElementOfType(tree, page.internals.FollowupDialog)
      assert.ok(dialog !== null, 'waiting conflict keeps the editor open; the dialog owns its draft')
      assert.equal(page.state.followupListUrls.length, listCallsBefore, 'waiting conflict relies on the upserted row until the next refresh')
      page.state.followupRows = [saved]
      dialog.props.onUpdated(saved)
      tree = await page.settle()
      assert.equal(findElementOfType(tree, page.internals.FollowupDialog), null, 'success closes the edit dialog')
      assert.equal(page.internals.followupState.items.find(row => row.id === original.id).text, 'My page draft.')
      assert.ok(findNodeByText(tree, page.en['followups.noticeUpdated']))
      assert.ok(page.state.followupListUrls.length > listCallsBefore, 'success refreshes the list')
    } finally {
      page.cleanup()
    }
  }
  {
    const original = makeFollowupRow({ id: 'fu-page-gone', status: 'waiting', text: 'Waiting draft.' })
    const firing = { ...original, status: 'firing', text: 'Waiting draft.', updatedAt: '2026-11-15T07:00:05.000Z' }
    const page = await setupPage({ followupRows: [original] })
    try {
      let tree = await page.settle()
      findButtonByText(tree, page.en['followups.edit']).props.onClick()
      tree = page.hooks.rerender()
      const dialog = findElementOfType(tree, page.internals.FollowupDialog)
      assert.ok(dialog !== null)
      const listCallsBefore = page.state.followupListUrls.length
      page.state.followupRows = [firing]
      dialog.props.onEditConflict(firing)
      tree = await page.settle()
      assert.equal(findNodeByText(tree, page.en['followups.editTitle']), undefined, 'non-waiting conflict closes the editor')
      assert.equal(page.internals.followupState.items.find(row => row.id === original.id).status, 'firing')
      assert.ok(findNodeByText(tree, page.en['followups.noticeEditEnded']))
      assert.ok(page.state.followupListUrls.length > listCallsBefore, 'non-waiting conflict refreshes the list')
    } finally {
      page.cleanup()
    }
  }
})
