/**
 * Browser half of dsh-scheduled-message — source template.
 *
 * This file is not loaded by the browser. `scripts/build-client.mjs` inlines
 * `lib/core.js` and `locale/*.json` into it and writes the module-loader
 * bundle `client.js`, which is what the package exports as `./client`.
 * Run `node scripts/build-client.mjs` after editing either half; the test
 * suite fails when `client.js` is stale.
 *
 * The bundle must not import another DSH package: it may only require the
 * platform table (`react`, `react-dom`).
 *
 * @module dsh-scheduled-message/client
 */

/**
 * Build one client plugin instance.
 * @param require - the module-loader require handed to the bundle factory.
 * @returns the cordis plugin object.
 */
export function createClientPlugin(require) {
  'use strict'

  const React = require('react')
  const ReactDOM = require('react-dom')
  const h = React.createElement
  const { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } = React

  const NS = core.NS
  const API = '/api/dsh-scheduled-message'
  const SHORTCUT_ID = 'dsh-scheduled-message.open'
  const SHORTCUT_PROFILES = ['desktop:macos', 'desktop:windows', 'desktop:linux', 'web:macos', 'web:windows', 'web:linux']
  const TASKS_PANEL = 'schedules'
  const ORANGE = '#F97316'
  const ORANGE_HOVER = '#EA6A0C'
  const STYLE_ID = 'dsm-styles'
  const MINUTE_STEPS = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]
  const HOURS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
  const WEEKDAY_KEYS = ['weekday.mon', 'weekday.tue', 'weekday.wed', 'weekday.thu', 'weekday.fri', 'weekday.sat', 'weekday.sun']

  /** Id of the Scheduled tab: one id shared by the page and the sidebar entry. */
  const PANEL_ID = 'scheduled-messages'

  /** Stable machine codes the Host answers with, mapped onto localized copy. */
  const ERROR_KEYS = {
    'too-soon': 'error.tooSoon',
    empty: 'error.empty',
    'repeat-with-attachments': 'error.repeatWithAttachments',
    'repeat-unavailable': 'error.repeatUnavailable',
    'unknown-receipt': 'error.unknownReceipt',
    'unknown-session': 'error.unknownSession',
    'not-pending': 'error.notPending',
    'not-found': 'error.notFound',
    'too-many-pending': 'error.tooManyPending',
    'unknown-workspace': 'error.unknownWorkspace',
    'repeat-with-new-conversation': 'error.repeatWithNewConversation',
    'invalid-auto-continue': 'error.invalidAutoContinue',
    'auto-continue-with-repeat': 'error.autoContinueWithRepeat',
    'not-auto': 'error.notAuto',
    'not-exhausted': 'error.notExhausted',
    'not-active': 'error.notActive',
    'auto-limit': 'error.autoLimit',
    'invalid-images': 'error.invalidImages',
    'invalid-request': 'error.generic',
    conflict: 'editor.conflict',
    'too-many-images': 'editor.imageLimit',
    'unknown-file': 'error.unknownReceipt',
    'nothing-to-update': 'editor.errNothingToUpdate',
    'body-too-large': 'editor.errBodyTooLarge',
    'empty-body': 'editor.errEmptyBody',
    'invalid-id': 'editor.errInvalidId',
    'invalid-target': 'editor.errInvalidTarget',
    'invalid-text': 'editor.errInvalidText',
    'invalid-due-at': 'editor.errInvalidDueAt',
    'invalid-expected-updated-at': 'editor.errInvalidVersion',
    'invalid-files': 'editor.errInvalidFiles',
    'invalid-attachment-ids': 'editor.errInvalidAttachmentIds',
    'image-too-large': 'editor.errImageTooLarge',
    'images-too-large': 'editor.errImagesTooLarge',
    internal: 'error.generic',
  }

  /** Machine error codes specific to follow-up sessions, mapped to localized copy. */
  const FOLLOWUP_ERROR_KEYS = {
    'invalid-request': 'followups.error.generic',
    empty: 'followups.error.empty',
    'invalid-id': 'followups.error.invalidId',
    'invalid-time-zone': 'followups.error.invalidTimeZone',
    'unknown-session': 'followups.error.unknownSession',
    'invalid-session': 'followups.error.unknownSession',
    'unknown-workspace': 'followups.error.unknownWorkspace',
    'archived-session': 'followups.error.archivedSession',
    'unsupported-session': 'followups.error.unsupportedSession',
    'unknown-file': 'followups.error.unknownFile',
    'unknown-receipt': 'followups.error.unknownFile',
    'too-many-images': 'followups.error.tooManyImages',
    'invalid-images': 'followups.error.invalidImages',
    'invalid-files': 'followups.error.invalidFiles',
    'invalid-attachment-ids': 'followups.error.invalidAttachmentIds',
    'text-too-long': 'followups.error.textTooLong',
    'nothing-to-update': 'followups.error.nothingToUpdate',
    'too-many-pending': 'followups.error.tooManyPending',
    conflict: 'followups.error.conflict',
    'not-waiting': 'followups.error.notWaiting',
    'not-failed': 'followups.error.notFailed',
    'followups-unavailable': 'followups.error.unavailable',
    internal: 'followups.error.generic',
  }

  /**
   * Stable Host failure codes that get a specific localized sentence. Anything
   * else falls back to the bounded, user-safe `error` text the Host stored.
   */
  const FOLLOWUP_FAILURE_KEYS = {
    'source-archived': 'followups.failure.sourceArchived',
    'archived-source': 'followups.failure.sourceArchived',
    'archived-session': 'followups.failure.sourceArchived',
    'source-missing': 'followups.failure.sourceMissing',
    'source-deleted': 'followups.failure.sourceMissing',
    'source-unavailable': 'followups.failure.sourceMissing',
    'unknown-session': 'followups.failure.sourceMissing',
    'source-unsupported': 'followups.failure.sourceUnsupported',
    'unsupported-session': 'followups.failure.sourceUnsupported',
    'source-changed': 'followups.failure.sourceChanged',
    'workspace-missing': 'followups.failure.workspaceMissing',
    'unknown-workspace': 'followups.failure.workspaceMissing',
    'destination-missing': 'followups.failure.workspaceMissing',
    'destination-archived': 'followups.failure.promptFailed',
    'destination-unverified': 'followups.failure.ambiguous',
    'ownership-ambiguous': 'followups.failure.ambiguous',
    'prompt-unconfirmed': 'followups.failure.ambiguous',
    'create-failed': 'followups.failure.createFailed',
    'create-session-failed': 'followups.failure.createFailed',
    'session-create-failed': 'followups.failure.createFailed',
    'prompt-failed': 'followups.failure.promptFailed',
    'prompt-rejected': 'followups.failure.promptFailed',
    'delivery-failed': 'followups.failure.promptFailed',
    'prompt-timeout': 'followups.failure.promptTimeout',
    'delivery-timeout': 'followups.failure.promptTimeout',
    timeout: 'followups.failure.promptTimeout',
    'timed-out': 'followups.failure.promptTimeout',
    ambiguous: 'followups.failure.ambiguous',
    'ambiguous-ownership': 'followups.failure.ambiguous',
    'ownership-unclear': 'followups.failure.ambiguous',
    'delivery-uncertain': 'followups.failure.ambiguous',
    'acceptance-unclear': 'followups.failure.ambiguous',
    'needs-review': 'followups.failure.ambiguous',
    'attachments-unavailable': 'followups.failure.attachmentsUnavailable',
    'unknown-file': 'followups.failure.attachmentsUnavailable',
    'staged-files-expired': 'followups.failure.attachmentsUnavailable',
    internal: 'followups.failure.generic',
  }

  /** Contextual timing copy for a source lookup result. */
  const FOLLOWUP_TIMING_KEYS = {
    'already-answered': 'followups.timing.alreadyAnswered',
    empty: 'followups.timing.empty',
    stopped: 'followups.timing.stopped',
    busy: 'followups.timing.unknown',
    unknown: 'followups.timing.unknown',
  }

  /** Waiting reasons, most actionable (requests for input) first. */
  const FOLLOWUP_WAITING_PRIORITY = [
    'needs-approval',
    'needs-answer',
    'waiting-answer',
    'waiting-subagents',
    'waiting-queued',
    'waiting-goal',
    'stopped-without-answer',
    'checking',
    'unverified',
    'unknown',
  ]

  const FOLLOWUP_WAITING_KEYS = {
    'needs-approval': 'followups.status.needsApproval',
    'needs-answer': 'followups.status.needsAnswer',
    'waiting-answer': 'followups.status.waitingAnswer',
    'waiting-subagents': 'followups.status.waitingSubagents',
    'waiting-queued': 'followups.status.waitingQueued',
    'waiting-goal': 'followups.status.waitingGoal',
    'stopped-without-answer': 'followups.status.stoppedWithoutAnswer',
    checking: 'followups.status.checking',
    unverified: 'followups.status.unverified',
    unknown: 'followups.status.waitingUnknown',
  }

  const FOLLOWUP_SOURCE_ERROR_KEYS = {
    'unknown-session': 'followups.sourceError.unknownSession',
    'archived-session': 'followups.sourceError.archivedSession',
    'unsupported-session': 'followups.sourceError.unsupportedSession',
    'invalid-session': 'followups.sourceError.invalidSession',
  }

  const FOLLOWUP_POLL_MS = 3000
  const FOLLOWUP_BACKOFF_MAX_MS = 30000

  // ---------------------------------------------------------------- stores

  const openRequests = new Map()
  const openListeners = new Set()
  let refreshSeq = 0
  const refreshListeners = new Set()
  // One conversation's flash: `{ sessionId, text }`. It never crosses into
  // another composer, and a delete clears it, so it cannot outlive its record.
  let toast = null

  function bumpOpen(sessionId) {
    openRequests.set(sessionId, (openRequests.get(sessionId) ?? 0) + 1)
    for (const listener of [...openListeners]) listener()
  }

  function bumpRefresh() {
    refreshSeq += 1
    for (const listener of [...refreshListeners]) listener()
    // The tab and the strip share one signal: an action in either one reloads
    // both, so the sidebar badge and the list can never disagree.
    void loadAll()
    // The Scheduled page registers this while mounted: focus/visibility and
    // ordinary list actions also refresh the scoped follow-up rows. Unmounted
    // pages leave it null, so follow-ups are never polled app-wide.
    if (pageFollowupRefresh !== null) pageFollowupRefresh()
  }

  function setToast(sessionId, text) {
    toast = { sessionId, text }
    bumpRefresh()
    const captured = toast
    const timer = setTimeout(() => {
      if (toast === captured) {
        toast = null
        bumpRefresh()
      }
    }, 7000)
    // A pending timer must not hold a Node test process open. Browsers return a
    // number here and simply skip this.
    if (typeof timer?.unref === 'function') timer.unref()
  }

  /** The flash this conversation may show, or null when it belongs to another. */
  function toastFor(sessionId) {
    return toast !== null && toast.sessionId === sessionId ? toast.text : null
  }

  /** Drop the flash: the record it announced no longer exists. */
  function clearToast() {
    if (toast === null) return
    toast = null
    bumpRefresh()
  }

  function subscribeOpen(listener) {
    openListeners.add(listener)
    return () => openListeners.delete(listener)
  }

  function subscribeRefresh(listener) {
    refreshListeners.add(listener)
    return () => refreshListeners.delete(listener)
  }

  function useOpenRequest(sessionId) {
    return useSyncExternalStore(subscribeOpen, () => openRequests.get(sessionId) ?? 0, () => 0)
  }

  function useRefreshSignal() {
    return useSyncExternalStore(subscribeRefresh, () => refreshSeq, () => 0)
  }

  // ---------------------------------------------------------------- open conversation

  /**
   * The conversation a composer seat last showed.
   *
   * A `main` panel receives no session context of its own, so this is how the
   * Scheduled tab learns which workspace "This workspace" means. Both composer
   * seats record it while rendered; the seat that set it clears it on unmount,
   * and only if the value still matches.
   */
  let lastOpenSessionId = null

  function rememberOpenSession(sessionId) {
    if (typeof sessionId === 'string' && sessionId.length > 0) lastOpenSessionId = sessionId
  }

  function forgetOpenSession(sessionId) {
    if (lastOpenSessionId === sessionId) lastOpenSessionId = null
  }

  // ---------------------------------------------------------------- scheduled tab store

  /** Translator for components the platform mounts outside a localized seat. */
  let translate = key => key

  /**
   * One shared `/list-all` answer for the tab, the sidebar badge and the strip.
   *
   * The store lives outside React because the sidebar entry is mounted without
   * the page, and because the due-time timer must keep running while the page
   * is closed. There is one timer and never an interval: it is re-armed for the
   * earliest pending instant after every load.
   */
  let allVersion = 0
  const allListeners = new Set()
  const allState = { items: [], nowMs: 0, loading: false, loaded: false, error: null, finished: 0 }
  let allInFlight = null
  let allRequestSeq = 0
  let allScope = { kind: 'all' }
  let dueTimer = null
  let dueArmedFor = null

  function subscribeAll(listener) {
    allListeners.add(listener)
    return () => allListeners.delete(listener)
  }

  function allSnapshot() {
    return allVersion
  }

  function emitAll(patch) {
    if (patch !== undefined) Object.assign(allState, patch)
    allVersion += 1
    for (const listener of [...allListeners]) listener()
  }

  function armDueTimer() {
    if (dueTimer !== null) {
      clearTimeout(dueTimer)
      dueTimer = null
    }
    let nextMs = null
    for (const record of allState.items) {
      if (record === null || record === undefined) continue
      if (record.status !== 'pending' && record.status !== 'sending') continue
      const dueMs = Date.parse(record.dueAt)
      if (!Number.isFinite(dueMs)) continue
      if (nextMs === null || dueMs < nextMs) nextMs = dueMs
    }
    if (nextMs === null) {
      dueArmedFor = null
      return
    }
    const now = Date.now()
    // One refresh about two seconds after each due instant. An instant that is
    // already past is refreshed once, not polled: the Host delivery (or the
    // next focus/visibility refresh) reports the outcome.
    if (nextMs <= now && dueArmedFor === nextMs) return
    dueArmedFor = nextMs
    const wait = nextMs <= now
      ? 2000
      : Math.min(Math.max(nextMs - now + 2000, 500), core.MAX_TIMER_DELAY_MS)
    dueTimer = setTimeout(() => {
      dueTimer = null
      void loadAll()
    }, wait)
    if (typeof dueTimer?.unref === 'function') dueTimer.unref()
  }

  /**
   * The scope query both `/list-all` and `/clear-history` take.
   *
   * The header control, the list and the Clear history command read this one
   * value, so a filtered page never clears a row it is not showing.
   */
  function scopeQuery(scope) {
    const value = scope === null || scope === undefined ? { kind: 'all' } : scope
    if (value.kind === 'workspace' && typeof value.workspaceId === 'string' && value.workspaceId.length > 0) {
      return '?scope=workspace&workspaceId=' + encodeURIComponent(value.workspaceId)
    }
    return '?scope=all'
  }

  /** The `/list-all` URL for one scope, so the header control and the URL agree. */
  function listAllUrl(scope) {
    return API + '/list-all' + scopeQuery(scope)
  }

  /**
   * The `/clear-history` URL for the same scope the list is showing.
   *
   * The current client explicitly opts into clearing settled follow-ups; an old
   * request shape still clears only scheduled messages on the Host.
   */
  function clearHistoryUrl(scope, includeFollowups) {
    const base = API + '/clear-history' + scopeQuery(scope)
    return includeFollowups === true ? base + '&includeFollowups=true' : base
  }

  /**
   * Load the shared list, or point it at another scope first.
   *
   * A newer request always wins, so a slow answer for the old filter can never
   * overwrite the rows the user is looking at.
   */
  function loadAll(force) {
    if (allInFlight !== null && force !== true) return allInFlight
    const scope = allScope
    allRequestSeq += 1
    const seq = allRequestSeq
    emitAll({ loading: true })
    const promise = requestJson(listAllUrl(scope), { method: 'GET' }).then((value) => {
      const items = Array.isArray(value?.items) ? value.items : []
      // The Host reports how many finished entries it still holds, including the
      // ones the 24 h window keeps out of `items`. Clear history removes all of
      // them, so the button follows that number, not the visible rows.
      const finished = Number.isFinite(value?.finished) && value.finished > 0
        ? Math.trunc(value.finished)
        : core.historyTargets(items).length
      if (seq === allRequestSeq) {
        emitAll({
          items,
          finished,
          nowMs: Number.isFinite(value?.now) ? value.now : Date.now(),
          loading: false,
          loaded: true,
          error: null,
        })
        armDueTimer()
      }
      return items
    }, (error) => {
      if (seq === allRequestSeq) emitAll({ loading: false, loaded: true, error })
      return []
    })
    allInFlight = promise.then((items) => {
      if (seq === allRequestSeq) allInFlight = null
      return items
    })
    return allInFlight
  }

  /** Point the shared list at All or at one workspace, then reload it. */
  function setListScope(scope) {
    const next = scope !== null && scope !== undefined
      && scope.kind === 'workspace'
      && typeof scope.workspaceId === 'string'
      && scope.workspaceId.length > 0
      ? { kind: 'workspace', workspaceId: scope.workspaceId }
      : { kind: 'all' }
    const same = next.kind === allScope.kind
      && (next.kind === 'all' || next.workspaceId === allScope.workspaceId)
    if (same) return
    allScope = next
    void loadAll(true)
  }

  /** The `/targets` answer is cached: the editor is opened many times per session. */
  const targetCache = { value: null, loading: false, error: null }
  let targetInFlight = null
  let targetRequestSeq = 0

  /**
   * Keep a `/targets` answer without turning malformed data into an empty registry.
   * @param value - raw value returned by the Host.
   * @returns the normalized snapshot.
   */
  function normalizeTargets(value) {
    if (value === null || typeof value !== 'object' || !Array.isArray(value.workspaces)) {
      throw Object.assign(new Error('The targets response is invalid.'), { code: 'invalid-targets' })
    }
    return {
      workspaces: value.workspaces,
      ...(typeof value.registryAvailable === 'boolean' ? { registryAvailable: value.registryAvailable } : {}),
      ...(typeof value.sessionResolution === 'string' ? { sessionResolution: value.sessionResolution } : {}),
    }
  }

  /**
   * Add the current session as a targeted lookup hint without changing ordinary
   * list callers. A forced request never joins an older in-flight response.
   * @param force - whether to start a distinct fresh request.
   * @param sessionId - current conversation to ask the Host to verify.
   * @returns the normalized snapshot.
   */
  function loadTargets(force, sessionId) {
    if (force !== true && targetCache.value !== null && targetCache.error === null) return Promise.resolve(targetCache.value)
    if (force !== true && targetInFlight !== null) return targetInFlight
    targetRequestSeq += 1
    const seq = targetRequestSeq
    targetCache.loading = true
    const query = typeof sessionId === 'string' && sessionId.length > 0
      ? '?sessionId=' + encodeURIComponent(sessionId)
      : ''
    const promise = requestJson(API + '/targets' + query, { method: 'GET' }).then((value) => {
      let targets
      try {
        targets = normalizeTargets(value)
      } catch (error) {
        if (seq === targetRequestSeq) {
          targetCache.loading = false
          targetCache.error = error
          targetInFlight = null
        }
        throw error
      }
      if (seq === targetRequestSeq) {
        targetCache.value = targets
        targetCache.loading = false
        targetCache.error = null
        targetInFlight = null
      }
      return targets
    }, (error) => {
      if (seq === targetRequestSeq) {
        targetCache.loading = false
        targetCache.error = error
        targetInFlight = null
      }
      throw error
    })
    targetInFlight = promise
    return promise
  }

  // ---------------------------------------------------------------- follow-up store

  /**
   * Scoped `/followups/list` store.
   *
   * Only the mounted Scheduled page activates the watcher; while it is active
   * and the list reports pending (`waiting` + `firing`) rows, one non-overlapping
   * timer refresh runs about every three seconds. Errors keep the last good
   * rows, double the delay up to 30 s, and a successful refresh resets it.
   */
  const followupState = {
    items: [],
    pending: 0,
    clearable: 0,
    loaded: false,
    loading: false,
    error: null,
    scope: { kind: 'all' },
    nowMs: 0,
  }
  let followupVersion = 0
  const followupListeners = new Set()
  let followupInFlight = null
  let followupRequestSeq = 0
  let followupScope = { kind: 'all' }
  let followupWatch = false
  let followupTimer = null
  let followupBackoffMs = FOLLOWUP_POLL_MS
  let pageFollowupRefresh = null

  function subscribeFollowups(listener) {
    followupListeners.add(listener)
    return () => followupListeners.delete(listener)
  }

  function followupSnapshot() {
    return followupVersion
  }

  function emitFollowups(patch) {
    if (patch !== undefined) Object.assign(followupState, patch)
    followupVersion += 1
    for (const listener of [...followupListeners]) listener()
  }

  function normalizeFollowupScope(scope) {
    if (scope !== null && scope !== undefined
      && scope.kind === 'workspace'
      && typeof scope.workspaceId === 'string'
      && scope.workspaceId.length > 0) {
      return { kind: 'workspace', workspaceId: scope.workspaceId }
    }
    return { kind: 'all' }
  }

  function sameFollowupScope(left, right) {
    return left.kind === right.kind
      && (left.kind === 'all' || left.workspaceId === right.workspaceId)
  }

  function followupListUrl(scope) {
    return API + '/followups/list' + scopeQuery(scope)
  }

  function followupSourcesUrl(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return API + '/followups/sources'
    return API + '/followups/sources?sessionId=' + encodeURIComponent(sessionId)
  }

  function followupActionUrl(action) {
    return API + '/followups/' + action
  }

  function clearFollowupTimer() {
    if (followupTimer !== null) {
      clearTimeout(followupTimer)
      followupTimer = null
    }
  }

  function armFollowupTimer(waitMs) {
    clearFollowupTimer()
    if (!followupWatch) return
    if (!(followupState.pending > 0)) return
    const wait = Number.isFinite(waitMs) ? Math.max(0, waitMs) : followupBackoffMs
    followupTimer = setTimeout(() => {
      followupTimer = null
      if (!followupWatch) return
      if (!(followupState.pending > 0)) return
      if (followupInFlight !== null) {
        armFollowupTimer()
        return
      }
      void loadFollowups(false)
    }, wait)
    if (typeof followupTimer?.unref === 'function') followupTimer.unref()
  }

  function setFollowupWatcher(active) {
    const next = active === true
    if (followupWatch === next) {
      if (next && followupTimer === null && followupState.pending > 0) armFollowupTimer(FOLLOWUP_POLL_MS)
      return
    }
    followupWatch = next
    if (!followupWatch) {
      clearFollowupTimer()
      return
    }
    if (followupState.pending > 0) armFollowupTimer(FOLLOWUP_POLL_MS)
  }

  /**
   * Load the scoped follow-up list. `force` lets an explicit action supersede an
   * older in-flight request while the sequence number keeps the stale answer
   * from touching state.
   */
  function loadFollowups(force) {
    if (followupInFlight !== null && force !== true) return followupInFlight
    const scope = followupScope
    followupRequestSeq += 1
    const seq = followupRequestSeq
    emitFollowups({ loading: true })
    const promise = requestJson(followupListUrl(scope), { method: 'GET' }).then((value) => {
      if (seq === followupRequestSeq) {
        const rawItems = Array.isArray(value?.items) ? value.items : []
        const items = rawItems.filter(row => row !== null && row !== undefined && typeof row === 'object')
        const pending = Number.isFinite(value?.pending) && value.pending >= 0
          ? Math.trunc(value.pending)
          : countFollowupPending(items)
        const clearable = Number.isFinite(value?.clearable) && value.clearable >= 0
          ? Math.trunc(value.clearable)
          : countFollowupClearable(items)
        followupBackoffMs = FOLLOWUP_POLL_MS
        emitFollowups({
          items,
          pending,
          clearable,
          loaded: true,
          loading: false,
          error: null,
          scope,
          nowMs: Number.isFinite(value?.now) ? value.now : Date.now(),
        })
      }
      return true
    }, (error) => {
      if (seq === followupRequestSeq) {
        followupBackoffMs = Math.min(Math.max(FOLLOWUP_POLL_MS, followupBackoffMs * 2), FOLLOWUP_BACKOFF_MAX_MS)
        // Preserve the last good rows and counts; only the error changes.
        emitFollowups({ loaded: true, loading: false, error })
      }
      return false
    }).then((ok) => {
      if (seq === followupRequestSeq) {
        followupInFlight = null
        armFollowupTimer()
      }
      return ok
    })
    followupInFlight = promise
    return promise
  }

  /** Immediate refresh used by mount, actions, focus and visibility return. */
  function refreshFollowupsNow() {
    clearFollowupTimer()
    return loadFollowups(true)
  }

  /**
   * Point the follow-up store at another destination scope. Rows from the old
   * scope are filtered immediately so a count never disagrees with the filter
   * while the fresh request runs.
   */
  function setFollowupScope(scope) {
    const next = normalizeFollowupScope(scope)
    if (sameFollowupScope(next, followupScope)) return false
    followupScope = next
    const items = filterFollowupsByScope(followupState.items, next)
    emitFollowups({
      scope: next,
      items,
      pending: countFollowupPending(items),
      clearable: countFollowupClearable(items),
      error: null,
    })
    followupBackoffMs = FOLLOWUP_POLL_MS
    void loadFollowups(true)
    return true
  }

  /** Replace one row in place (or insert it) after a create/action response. */
  function upsertFollowup(row) {
    if (row === null || row === undefined || typeof row !== 'object' || typeof row.id !== 'string') return false
    if (!followupInScope(row, followupScope)) return false
    const current = followupState.items
    const index = current.findIndex(item => item !== null && item !== undefined && item.id === row.id)
    const items = index >= 0
      ? current.map((item, position) => (position === index ? row : item))
      : [row, ...current]
    emitFollowups({ items, pending: countFollowupPending(items) })
    if (followupWatch) armFollowupTimer(FOLLOWUP_POLL_MS)
    return true
  }

  function removeFollowup(id) {
    if (typeof id !== 'string') return
    const items = followupState.items.filter(item => item === null || item === undefined || item.id !== id)
    emitFollowups({ items, pending: countFollowupPending(items) })
  }

  // ---------------------------------------------------------------- tab helpers (pure)

  let localIdSeq = 0

  function nextLocalId() {
    localIdSeq += 1
    return 'local-' + String(Date.now()) + '-' + String(localIdSeq)
  }

  /** Localized plural copy for the waiting count under the title. */
  function countText(count) {
    const value = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0
    return { key: value === 1 ? 'panel.waitingOne' : 'panel.waitingMany', params: { count: value } }
  }

  /**
   * The workspace that owns one conversation, exactly as `/targets` described it.
   *
   * Null when there is no such conversation, or when the workspace carries no id
   * to address it by: a workspace is never guessed from a path.
   * @param targets - the `/targets` answer.
   * @param sessionId - one conversation id.
   * @returns the workspace entry, or null.
   */
  function workspaceForSession(targets, sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return null
    const workspaces = Array.isArray(targets?.workspaces) ? targets.workspaces : []
    for (const workspace of workspaces) {
      if (workspace === null || workspace === undefined) continue
      if (typeof workspace.id !== 'string' || workspace.id.length === 0) continue
      const sessions = Array.isArray(workspace.sessions) ? workspace.sessions : []
      const owns = sessions.some(session => session !== null && session !== undefined && session.id === sessionId)
      if (owns) return workspace
    }
    return null
  }

  /**
   * Find the workspace that owns one open conversation.
   *
   * Returns null when no conversation has been open, when the targets answer has
   * no such session, or when that workspace has no id. The tab then hides the
   * "This workspace" control and stays on All.
   * @param targets - the `/targets` answer.
   * @param sessionId - the conversation a composer seat last showed.
   * @returns `{ workspaceId, workspaceTitle }`, or null.
   */
  function resolveWorkspaceFilter(targets, sessionId) {
    const workspace = workspaceForSession(targets, sessionId)
    if (workspace === null) return null
    return {
      workspaceId: workspace.id,
      workspaceTitle: typeof workspace.title === 'string' ? workspace.title : '',
    }
  }

  /**
   * Decide what the read-only Repeating group shows.
   *
   * The Automation service owns these rows, so the tab only mirrors what the
   * Host reports: no group when the service is unavailable or the list is empty,
   * one plain row per task otherwise, with no edit affordances.
   * @param repeating - the `/repeating` answer, or null.
   * @returns `{ show, items: [{ id, title, rrule }] }`.
   */
  function repeatingView(repeating) {
    const available = repeating !== null && repeating !== undefined && repeating.available === true
    const raw = available && Array.isArray(repeating.items) ? repeating.items : []
    const items = []
    for (const item of raw) {
      if (item === null || item === undefined) continue
      const title = typeof item.title === 'string' ? item.title.trim() : ''
      if (title.length === 0) continue
      items.push({
        id: typeof item.id === 'string' && item.id.length > 0 ? item.id : 'repeating-' + String(items.length),
        title,
        rrule: typeof item.rrule === 'string' && item.rrule.length > 0 ? item.rrule : null,
      })
    }
    return { show: available && items.length > 0, items }
  }

  /** Readable byte size for an attachment chip. */
  function formatBytes(bytes) {
    const value = Number(bytes)
    if (!Number.isFinite(value) || value < 0) return ''
    if (value < 1024) return String(Math.round(value)) + ' B'
    const units = ['KB', 'MB', 'GB']
    let size = value / 1024
    let index = 0
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024
      index += 1
    }
    const rounded = size >= 10 ? Math.round(size) : Math.round(size * 10) / 10
    return String(rounded) + ' ' + units[index]
  }

  /** The 12-hour clock face one instant shows in one zone, e.g. 9:00 PM. */
  function clockOf(instantMs, zone) {
    if (!Number.isFinite(instantMs)) return ''
    const parts = core.localParts(instantMs, zone)
    const clock = core.toMeridiem(parts.hour24)
    return core.formatClock(clock.hour12, parts.minute, clock.meridiem)
  }

  function formatDate(instantMs, locale, zone) {
    try {
      return new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: zone }).format(new Date(instantMs))
    } catch {
      return ''
    }
  }

  /** Where one record will be delivered, resolved as far as the tab can see. */
  function destinationOf(record, index) {
    const label = record?.targetLabel ?? {}
    const target = record?.target ?? {}
    const sessionId = typeof record?.sessionId === 'string'
      ? record.sessionId
      : (target.kind === 'session' ? target.sessionId : undefined)
    const entry = index !== null && index !== undefined && typeof sessionId === 'string' ? index[sessionId] : undefined
    const workspaceTitle = typeof label.workspaceTitle === 'string' && label.workspaceTitle.length > 0
      ? label.workspaceTitle
      : (typeof entry?.workspaceTitle === 'string' ? entry.workspaceTitle : undefined)
    if (target.kind === 'new') return { kind: 'new', workspaceTitle, sessionTitle: undefined }
    let sessionTitle = typeof label.sessionTitle === 'string' && label.sessionTitle.length > 0
      ? label.sessionTitle
      : undefined
    if (sessionTitle === undefined && typeof entry?.sessionTitle === 'string' && entry.sessionTitle.length > 0) {
      sessionTitle = entry.sessionTitle
    }
    if (sessionTitle === undefined && typeof sessionId === 'string' && sessionId.length > 0) {
      sessionTitle = sessionId.slice(0, 8)
    }
    return { kind: 'session', workspaceTitle, sessionTitle }
  }

  /** Button copy for a destination: Workspace > Conversation. */
  function destinationText(t, destination) {
    if (destination === null || destination === undefined) return t('editor.noTarget')
    const workspace = typeof destination.workspaceTitle === 'string' ? destination.workspaceTitle : ''
    const session = destination.kind === 'new'
      ? t('panel.newConversation')
      : (typeof destination.sessionTitle === 'string' ? destination.sessionTitle : '')
    if (workspace.length > 0 && session.length > 0) return workspace + ' \u203A ' + session
    if (session.length > 0) return session
    if (workspace.length > 0) return workspace
    return t('editor.noTarget')
  }

  /**
   * The locale key that describes one settled record.
   *
   * DSH accepts a prompt into the conversation's queue and reports nothing about
   * the turn that carries it — not when it starts, not when it ends. "Accepted"
   * is therefore the strongest true claim, and the copy never says Sent.
   * @param record - one record, wire or stored shape.
   * @returns 'dock.acceptedLate' or 'dock.accepted'.
   */
  function settledLabelKey(record) {
    return record !== null && record !== undefined && record.late === true ? 'dock.acceptedLate' : 'dock.accepted'
  }

  /**
   * Describe the automatic-continuation guard of one record for the UI.
   *
   * Pure: returns a locale key and its parameters rather than text, so the
   * card, the composer strip and the tests all read the same lifecycle. The
   * wording never claims a running turn finished: only a completed turn makes
   * `done`, and an accepted continuation stays `sending` until its own
   * `turn/end` says otherwise.
   * @param record - wire or stored record.
   * @returns `{ state, key, params, tone }`, or null when there is nothing to show.
   */
  function autoContinueView(record) {
    const auto = record?.autoContinue
    if (auto === null || auto === undefined || typeof auto !== 'object') return null
    const max = Number.isInteger(auto.max) && auto.max > 0 ? auto.max : 0
    const attempts = Number.isInteger(auto.attempts) && auto.attempts >= 0 ? auto.attempts : 0
    if (max === 0) return null
    if (record.status === 'pending' || record.status === 'sending') {
      return { state: 'planned', key: 'auto.planned', params: { max }, tone: 'muted' }
    }
    if (record.status !== 'sent') return null
    switch (auto.state) {
      case 'armed':
        return { state: 'armed', key: 'auto.statusArmed', params: { max }, tone: 'active' }
      case 'waiting':
        return {
          state: 'waiting',
          key: 'auto.statusWaiting',
          params: { next: Math.min(attempts + 1, max), max },
          tone: 'active',
          nextAttemptAt: typeof auto.nextAttemptAt === 'string' ? auto.nextAttemptAt : null,
        }
      case 'sending':
        return {
          state: 'sending',
          key: 'auto.statusSending',
          params: { attempt: Math.max(attempts, 1), max },
          tone: 'active',
        }
      case 'done':
        return attempts > 0
          ? { state: 'done', key: 'auto.statusDone', params: { attempts }, tone: 'done' }
          : null
      case 'exhausted':
        return {
          state: 'exhausted',
          key: 'auto.statusExhausted',
          params: { attempts, max },
          tone: 'warn',
        }
      case 'stopped':
        return { state: 'stopped', key: 'auto.statusStopped', params: { attempts }, tone: 'muted' }
      default:
        return null
    }
  }

  /**
   * The two destinations the compose dialog offers.
   *
   * "This conversation" is always available. "New conversation" exists only when
   * the conversation being scheduled into resolves to a workspace with a path and
   * an id, so a record opened in the editor shows the same destination it was
   * created with. A path is never guessed: when it cannot be resolved, the option
   * is unavailable and the dialog says so.
   * @param targets - the `/targets` answer, or null while it is unknown.
   * @param sessionId - the conversation the composer belongs to.
   * @returns `{ sessionTarget, newTarget, workspaceTitle, unavailable }`.
   */
  function destinationChoices(targets, sessionId) {
    const workspace = workspaceForSession(targets, sessionId)
    const newTarget = newConversationTarget(workspace)
    return {
      sessionTarget: typeof sessionId === 'string' && sessionId.length > 0 ? { kind: 'session', sessionId } : null,
      newTarget,
      workspaceTitle: typeof workspace?.title === 'string' ? workspace.title : '',
      workspacePath: typeof workspace?.path === 'string' ? workspace.path : '',
      unavailable: newTarget === null,
      // A new conversation is what the dialog lands on; without a resolvable
      // workspace the only usable destination is this conversation.
      defaultChoice: newTarget === null ? 'session' : 'new',
    }
  }

  /**
   * Decide whether one `/targets` answer can be trusted for destination choice.
   *
   * An unavailable registry and an ambiguous session lookup are errors, not
   * proof that the conversation has no workspace. A plain empty list without
   * the explicit availability marker is unconfirmed for the same reason; older
   * Hosts sent that shape for every registry failure.
   * @param targets - normalized snapshot, or null.
   * @param sessionId - current conversation.
   * @returns `{ state: 'ready' | 'error', code? }`.
   */
  function targetsCheckState(targets, sessionId) {
    if (targets === null || typeof targets !== 'object' || !Array.isArray(targets.workspaces)) {
      return { state: 'error', code: 'invalid-targets' }
    }
    if (targets.registryAvailable === false) return { state: 'error', code: 'workspace-registry-unavailable' }
    if (targets.sessionResolution === 'unavailable' || targets.sessionResolution === 'ambiguous') {
      return { state: 'error', code: 'targets-' + targets.sessionResolution }
    }
    if (targets.workspaces.length === 0 && targets.registryAvailable !== true) {
      return { state: 'error', code: 'targets-unconfirmed' }
    }
    const validSession = typeof sessionId === 'string' && sessionId.length > 0
    return validSession ? { state: 'ready' } : { state: 'error', code: 'invalid-session' }
  }

  /**
   * Pure destination view for one dialog state.
   *
   * Loading never uses a stale answer and never claims the workspace is missing.
   * A real error has its own retryable state; only a ready snapshot that lacks
   * the session for a healthy registry shows `dialog.newUnavailable`.
   * @param targets - the last applied `/targets` snapshot, or null.
   * @param sessionId - current conversation.
   * @param status - `loading`, `ready`, or `error`.
   * @param failure - `{ code }` for an error state.
   * @param picked - explicit `'session'` or `'new'`, or null for auto-default.
   * @returns the complete view consumed by the dialog.
   */
  function destinationUiState(targets, sessionId, status, failure, picked) {
    const sessionTarget = typeof sessionId === 'string' && sessionId.length > 0
      ? { kind: 'session', sessionId }
      : null
    const preference = picked === 'new' || picked === 'session' ? picked : null
    if (status !== 'ready') {
      if (status === 'error') {
        return {
          status: 'error',
          error: typeof failure?.code === 'string' ? failure.code : 'targets-fetch-failed',
          sessionTarget,
          newTarget: null,
          workspaceTitle: '',
          workspacePath: '',
          unavailable: false,
          defaultChoice: 'session',
          choice: 'session',
          canPickNew: false,
          canSubmit: sessionTarget !== null,
          hintKey: 'dialog.targetsError',
          retryable: true,
          chosenTarget: sessionTarget,
          picked: preference,
        }
      }
      return {
        status: 'loading',
        error: null,
        sessionTarget,
        newTarget: null,
        workspaceTitle: '',
        workspacePath: '',
        unavailable: false,
        defaultChoice: 'session',
        // Keep an explicit New pick visible while revalidating, but with no
        // resolved target and submission locked; an automatic default still
        // stays on the always-usable current conversation until ready.
        choice: preference === 'new' ? 'new' : 'session',
        canPickNew: false,
        canSubmit: false,
        hintKey: 'dialog.checkingDestination',
        retryable: false,
        chosenTarget: null,
        picked: preference,
      }
    }
    const choices = destinationChoices(targets, sessionId)
    const hasNew = choices.newTarget !== null && choices.newTarget !== undefined
    const choice = preference === 'session'
      ? 'session'
      : preference === 'new' && hasNew
        ? 'new'
        : preference === null
          ? choices.defaultChoice
          : 'session'
    const chosenTarget = choice === 'new' && hasNew ? choices.newTarget : choices.sessionTarget
    return {
      status: 'ready',
      error: null,
      sessionTarget: choices.sessionTarget,
      newTarget: choices.newTarget,
      workspaceTitle: choices.workspaceTitle,
      workspacePath: choices.workspacePath,
      unavailable: choices.unavailable,
      defaultChoice: choices.defaultChoice,
      choice,
      canPickNew: hasNew,
      canSubmit: chosenTarget !== null,
      hintKey: hasNew ? null : 'dialog.newUnavailable',
      retryable: false,
      chosenTarget,
      picked: preference,
    }
  }

  /**
   * Per-dialog destination monitor: one forced lookup per start/session/retry.
   *
   * The loader is injected so the complete freshness, race-ordering, sticky
   * choice and retry state machine can be driven without a browser. Only the
   * newest generation may apply its answer; stopped monitors update nothing.
   * @param options - `sessionId`, `load(force, sessionId)`, optional `autoStart`.
   * @returns the monitor facade.
   */
  function createDestinationMonitor(options) {
    const load = typeof options?.load === 'function' ? options.load : loadTargets
    let sessionId = typeof options?.sessionId === 'string' && options.sessionId.length > 0 ? options.sessionId : null
    let picked = null
    let active = false
    let generation = 0
    let status = 'loading'
    let targets = null
    let failure = null
    let snapshot = destinationUiState(targets, sessionId, status, failure, picked)
    const listeners = new Set()

    const emit = () => {
      if (!active) return
      snapshot = destinationUiState(targets, sessionId, status, failure, picked)
      for (const listener of [...listeners]) {
        try {
          listener()
        } catch {
          // One failing subscriber must not stop the other subscribers.
        }
      }
    }

    const request = () => {
      if (!active) return
      generation += 1
      const token = generation
      status = 'loading'
      targets = null
      failure = null
      emit()
      let pending
      try {
        pending = Promise.resolve(load(true, sessionId))
      } catch (error) {
        pending = Promise.reject(error)
      }
      pending.then((value) => {
        if (!active || token !== generation) return
        const checked = targetsCheckState(value, sessionId)
        if (checked.state !== 'ready') {
          status = 'error'
          targets = null
          failure = checked
          emit()
          return
        }
        status = 'ready'
        targets = value
        failure = null
        emit()
      }, (error) => {
        if (!active || token !== generation) return
        status = 'error'
        targets = null
        failure = { code: typeof error?.code === 'string' ? error.code : 'targets-fetch-failed' }
        emit()
      })
    }

    const monitor = {
      subscribe(listener) {
        if (typeof listener === 'function') listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getSnapshot() {
        return snapshot
      },
      start() {
        if (active) return
        active = true
        request()
      },
      stop() {
        active = false
        generation += 1
      },
      setSession(next) {
        const normalized = typeof next === 'string' && next.length > 0 ? next : null
        if (normalized === sessionId) return
        sessionId = normalized
        if (active) request()
        else snapshot = destinationUiState(null, sessionId, 'loading', null, picked)
      },
      refresh() {
        request()
      },
      retry() {
        request()
      },
      pick(choice) {
        if (!active || (choice !== 'session' && choice !== 'new')) return false
        if (choice === 'new' && snapshot.canPickNew !== true) return false
        if (picked === choice) return true
        picked = choice
        emit()
        return true
      },
    }
    if (options?.autoStart !== false) monitor.start()
    return monitor
  }

  const NOOP_SUBSCRIBE = () => () => {}
  const NO_TARGET_SNAPSHOT = () => null

  /** Pure card model: everything the card renders, with no DOM access. */
  function cardModel(record, zone, index) {
    const dueMs = Date.parse(record?.dueAt)
    const text = typeof record?.text === 'string' ? record.text : ''
    const images = Array.isArray(record?.images) ? record.images : []
    const files = Array.isArray(record?.files) ? record.files : []
    const status = record?.status
    return {
      record,
      id: record?.id,
      status,
      dueAt: record?.dueAt,
      updatedAt: record?.updatedAt,
      createdAt: record?.createdAt,
      time: Number.isFinite(dueMs) ? clockOf(dueMs, zone) : String(record?.dueAt ?? ''),
      preview: firstLine(text, 2),
      hasText: text.trim().length > 0,
      images: images.length,
      files: files.length,
      attachments: images.length + files.length,
      late: status === 'sent' && record?.late === true,
      cancelled: status === 'cancelled',
      failed: status === 'failed',
      sending: status === 'sending',
      sent: status === 'sent' || status === 'cancelled',
      autoInfo: autoContinueView(record),
      autoContinue: record?.autoContinue ?? null,
      error: typeof record?.error === 'string' ? record.error : undefined,
      destination: destinationOf(record, index),
    }
  }

  /** Day-group heading: a locale key for today/tomorrow/weekday, text for far dates. */
  function groupHeading(group, zone, locale) {
    if (group === null || group === undefined) return { kind: 'text', text: '' }
    // Settled rows are accepted by DSH's queue, not confirmed sent; see settledLabelKey.
    if (group.kind === 'sent') return { kind: 'key', key: 'panel.accepted' }
    if (group.kind === 'autoContinue') return { kind: 'key', key: 'panel.autoContinueGroup' }
    if (group.kind === 'today') return { kind: 'key', key: 'panel.today' }
    if (group.kind === 'tomorrow') return { kind: 'key', key: 'panel.tomorrow' }
    const dueMs = group.rows !== undefined && group.rows.length > 0 ? Date.parse(group.rows[0].dueAt) : Number.NaN
    if (group.kind === 'weekday' && Number.isFinite(dueMs)) {
      return { kind: 'key', key: WEEKDAY_KEYS[core.localParts(dueMs, zone).isoWeekday - 1] }
    }
    const text = Number.isFinite(dueMs) ? formatDate(dueMs, locale, zone) : ''
    return { kind: 'text', text: text.length > 0 ? text : String(group.date ?? '') }
  }

  function headingText(t, heading) {
    if (heading === null || heading === undefined) return ''
    if (heading.kind === 'text') return heading.text
    return t(heading.key, heading.params)
  }

  /** Ordered day groups with pure card models, ready for rendering or assertions. */
  function buildGroups(records, nowMs, zone, locale, index) {
    return core.groupRecords(records, nowMs, zone).map(group => ({
      kind: group.kind,
      date: group.date,
      heading: groupHeading(group, zone, locale),
      rows: group.rows.map(record => cardModel(record, zone, index)),
    }))
  }

  function sameTarget(left, right) {
    if (left === null || left === undefined || right === null || right === undefined) return false
    if (left.kind !== right.kind) return false
    if (left.kind === 'session') return left.sessionId === right.sessionId
    const leftKey = typeof left.workspaceId === 'string' ? left.workspaceId : left.cwd
    const rightKey = typeof right.workspaceId === 'string' ? right.workspaceId : right.cwd
    return leftKey === rightKey
  }

  function targetKey(target) {
    if (target === null || target === undefined || typeof target !== 'object') return ''
    if (target.kind === 'session') return 'session:' + String(target.sessionId)
    if (target.kind === 'new') return 'new:' + String(typeof target.workspaceId === 'string' ? target.workspaceId : target.cwd)
    return ''
  }

  /**
   * Build the \`/update\` body from an editor draft.
   *
   * Only changed fields travel, so a concurrent edit of one field is not
   * clobbered by an untouched one. The record version always travels, so the
   * Host can refuse a stale save instead of overwriting it.
   */
  function buildUpdate(record, draft) {
    if (record === null || record === undefined || typeof record.id !== 'string') return null
    const changes = { id: record.id, expectedUpdatedAt: String(record.updatedAt ?? '') }
    let count = 0
    if (typeof draft?.dueAt === 'string' && draft.dueAt !== record.dueAt) {
      changes.dueAt = draft.dueAt
      count += 1
    }
    if (typeof draft?.text === 'string' && draft.text.trim() !== String(record.text ?? '').trim()) {
      changes.text = draft.text
      count += 1
    }
    if (draft?.target !== undefined && draft.target !== null && !sameTarget(draft.target, record.target)) {
      changes.target = draft.target
      count += 1
    }
    const nextAuto = Number.isInteger(draft?.autoMax) ? draft.autoMax : null
    const currentAuto = Number.isInteger(record?.autoContinue?.max) ? record.autoContinue.max : null
    if (nextAuto !== currentAuto) {
      changes.autoContinue = nextAuto
      count += 1
    }
    const removed = Array.isArray(draft?.removeIds) ? [...new Set(draft.removeIds)] : []
    if (removed.length > 0) {
      changes.removeAttachmentIds = removed
      count += 1
    }
    const fileIds = Array.isArray(draft?.addedFiles)
      ? [...new Set(draft.addedFiles.map(file => file?.fileId).filter(id => typeof id === 'string' && id.length > 0))]
      : []
    if (fileIds.length > 0) {
      changes.addFileIds = fileIds
      count += 1
    }
    const images = Array.isArray(draft?.addedImages) ? draft.addedImages : []
    if (images.length > 0) {
      changes.addImages = images.map(image => ({
        mediaType: image.mediaType,
        data: image.data,
        ...(typeof image.name === 'string' && image.name.length > 0 ? { name: image.name } : {}),
      }))
      count += 1
    }
    return count === 0 ? null : changes
  }

  /** The editor draft one record starts from. */
  function draftOf(record, zone) {
    const dueMs = Date.parse(record?.dueAt)
    return {
      text: typeof record?.text === 'string' ? record.text : '',
      dueAt: typeof record?.dueAt === 'string' ? record.dueAt : '',
      selection: selectionOf(Number.isFinite(dueMs) ? dueMs : Date.now() + 60 * 60_000, zone),
      target: record?.target ?? null,
      autoMax: Number.isInteger(record?.autoContinue?.max) ? record.autoContinue.max : null,
      removeIds: [],
      addedImages: [],
      addedFiles: [],
    }
  }

  /** Resolve the chosen wall clock into the \`/update\` draft shape. */
  function draftPayload(draft, zone) {
    const resolved = resolveSelection(draft.selection, zone)
    return {
      dueAt: resolved.ok === true ? resolved.iso : draft.dueAt,
      text: draft.text,
      target: draft.target,
      autoMax: draft.autoMax,
      removeIds: draft.removeIds,
      addedImages: draft.addedImages,
      addedFiles: draft.addedFiles,
    }
  }

  /** Attachments a draft would leave on the record, existing-first. */
  function pendingAttachments(record, draft) {
    const removed = new Set(Array.isArray(draft?.removeIds) ? draft.removeIds : [])
    const keep = refs => (Array.isArray(refs) ? refs : []).filter(ref => ref !== null && ref !== undefined && !removed.has(ref.attachmentId))
    const images = keep(record?.images)
    const files = keep(record?.files)
    const addedImages = Array.isArray(draft?.addedImages) ? draft.addedImages : []
    const addedFiles = Array.isArray(draft?.addedFiles) ? draft.addedFiles : []
    return {
      images,
      files,
      addedImages,
      addedFiles,
      total: images.length + files.length + addedImages.length + addedFiles.length,
    }
  }

  /** Conversations newest first; a summary without a timestamp sorts last. */
  function sortSessions(sessions) {
    const rows = Array.isArray(sessions) ? sessions.map((session, position) => ({ session, position })) : []
    rows.sort((left, right) => {
      const first = Number.isFinite(left.session?.updatedAt) ? left.session.updatedAt : -1
      const second = Number.isFinite(right.session?.updatedAt) ? right.session.updatedAt : -1
      if (first !== second) return second - first
      return left.position - right.position
    })
    return rows.map(row => row.session)
  }

  /** Filter the target popover by workspace title or conversation label. */
  function filterTargets(targets, query) {
    const workspaces = Array.isArray(targets?.workspaces) ? targets.workspaces : []
    const needle = String(query ?? '').trim().toLowerCase()
    const groups = []
    for (const workspace of workspaces) {
      if (workspace === null || workspace === undefined) continue
      const title = typeof workspace.title === 'string' && workspace.title.length > 0
        ? workspace.title
        : String(workspace.path ?? '')
      const sessions = sortSessions(workspace.sessions)
      const titleMatch = needle.length === 0 || title.toLowerCase().includes(needle)
      const matched = needle.length === 0
        ? sessions
        : sessions.filter(session => String(session?.label ?? session?.title ?? session?.id ?? '').toLowerCase().includes(needle))
      if (!titleMatch && matched.length === 0) continue
      groups.push({ workspace, sessions: matched })
    }
    return groups
  }

  function newConversationTarget(workspace) {
    const cwd = typeof workspace?.path === 'string' ? workspace.path : ''
    if (cwd.length === 0) return null
    const target = { kind: 'new', cwd }
    if (typeof workspace.id === 'string' && workspace.id.length > 0) target.workspaceId = workspace.id
    return target
  }

  function sessionIndexOf(targets) {
    const index = {}
    const workspaces = Array.isArray(targets?.workspaces) ? targets.workspaces : []
    for (const workspace of workspaces) {
      if (workspace === null || workspace === undefined) continue
      const workspaceTitle = typeof workspace.title === 'string' && workspace.title.length > 0
        ? workspace.title
        : workspace.path
      for (const session of Array.isArray(workspace.sessions) ? workspace.sessions : []) {
        if (session === null || session === undefined || typeof session.id !== 'string') continue
        index[session.id] = {
          workspaceTitle: typeof workspaceTitle === 'string' ? workspaceTitle : undefined,
          sessionTitle: typeof session.label === 'string' ? session.label : session.title,
        }
      }
    }
    return index
  }

  function thumbUrl(recordId, attachmentId) {
    return API + '/thumb?id=' + encodeURIComponent(recordId) + '&attachmentId=' + encodeURIComponent(attachmentId)
  }

  function followupThumbUrl(recordId, attachmentId) {
    return API + '/followups/thumb?id=' + encodeURIComponent(recordId) + '&attachmentId=' + encodeURIComponent(attachmentId)
  }

  /** Read one pasted or dropped image as a data URL, for \`addImages\`. */
  function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
      reader.onerror = () => reject(reader.error ?? new Error('read failed'))
      reader.readAsDataURL(file)
    })
  }

  /** POST raw bytes to /upload, reporting real progress through XHR. */
  function uploadFile(file, onProgress) {
    return new Promise((resolve, reject) => {
      const name = typeof file?.name === 'string' ? file.name : 'file'
      const xhr = new XMLHttpRequest()
      xhr.open('POST', API + '/upload?name=' + encodeURIComponent(name))
      xhr.withCredentials = true
      if (xhr.upload !== null && xhr.upload !== undefined && typeof onProgress === 'function') {
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total)
        }
      }
      xhr.onload = () => {
        let body = null
        try {
          body = JSON.parse(xhr.responseText)
        } catch {
          body = null
        }
        if (body?.ok === true && body.value !== undefined) {
          resolve(body.value)
          return
        }
        const failure = body?.error
        reject(Object.assign(new Error(failure?.message ?? ('HTTP ' + String(xhr.status))), {
          code: typeof failure?.code === 'string' ? failure.code : 'internal',
        }))
      }
      xhr.onerror = () => reject(Object.assign(new Error('network'), { code: 'internal' }))
      xhr.send(file)
    })
  }

  // ---------------------------------------------------------------- follow-up helpers (pure)

  function normalizeTiming(timing) {
    return typeof timing === 'string' && Object.prototype.hasOwnProperty.call(FOLLOWUP_TIMING_KEYS, timing)
      ? timing
      : 'unknown'
  }

  function timingHintKey(timing) {
    return FOLLOWUP_TIMING_KEYS[normalizeTiming(timing)]
  }

  function followupErrorText(t, error) {
    const code = typeof error?.code === 'string' ? error.code : undefined
    if (code !== undefined && Object.prototype.hasOwnProperty.call(FOLLOWUP_ERROR_KEYS, code)) {
      return t(FOLLOWUP_ERROR_KEYS[code])
    }
    if (code !== undefined && Object.prototype.hasOwnProperty.call(ERROR_KEYS, code)) {
      return t(ERROR_KEYS[code])
    }
    return t('followups.error.generic')
  }

  function sourceLookupErrorKey(code) {
    if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(FOLLOWUP_SOURCE_ERROR_KEYS, code)) {
      return FOLLOWUP_SOURCE_ERROR_KEYS[code]
    }
    return 'followups.sourceError.generic'
  }

  /** Bound Host diagnostic text for a failed row; never throws on odd shapes. */
  function safeBoundError(error) {
    const raw = typeof error === 'string' ? error : (typeof error?.message === 'string' ? error.message : '')
    // eslint-disable-next-line no-control-regex
    return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500)
  }

  function normalizeSourceRow(row) {
    if (row === null || row === undefined || typeof row !== 'object') return null
    const id = typeof row.id === 'string' && row.id.length > 0 ? row.id : ''
    if (id.length === 0) return null
    const title = typeof row.title === 'string' ? row.title.trim() : ''
    const shortId = typeof row.shortId === 'string' && row.shortId.length > 0 ? row.shortId : id.slice(0, 8)
    return {
      id,
      title,
      shortId,
      workspaceId: typeof row.workspaceId === 'string' && row.workspaceId.length > 0 ? row.workspaceId : undefined,
      workspaceTitle: typeof row.workspaceTitle === 'string' && row.workspaceTitle.length > 0 ? row.workspaceTitle : undefined,
      workspacePath: typeof row.workspacePath === 'string' && row.workspacePath.length > 0 ? row.workspacePath : undefined,
      updatedAt: typeof row.updatedAt === 'number' || typeof row.updatedAt === 'string' ? row.updatedAt : undefined,
      blank: row.blank === true,
    }
  }

  function sourceTimestamp(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string' && value.length > 0) {
      const parsed = Date.parse(value)
      if (Number.isFinite(parsed)) return parsed
    }
    return -Infinity
  }

  function isBlankSource(row) {
    return row !== null && row !== undefined && row.blank === true
  }

  function sourceTitleOf(t, row) {
    if (row === null || row === undefined) return t('followups.unknownSource')
    const title = typeof row.title === 'string' ? row.title.trim() : ''
    if (title.length > 0) return title
    const shortId = typeof row.shortId === 'string' && row.shortId.length > 0
      ? row.shortId
      : (typeof row.id === 'string' && row.id.length > 0 ? row.id.slice(0, 8) : '')
    return shortId.length > 0 ? shortId : t('followups.unknownSource')
  }

  function followupSourceTitle(t, row) {
    if (row === null || row === undefined) return t('followups.unknownSource')
    const title = typeof row.sourceTitle === 'string' ? row.sourceTitle.trim() : ''
    if (title.length > 0) return title
    const shortId = typeof row.sourceShortId === 'string' && row.sourceShortId.length > 0
      ? row.sourceShortId
      : (typeof row.sourceSessionId === 'string' && row.sourceSessionId.length > 0 ? row.sourceSessionId.slice(0, 8) : '')
    return shortId.length > 0 ? shortId : t('followups.unknownSource')
  }

  function followupDestinationTitle(t, row) {
    const title = typeof row?.targetWorkspaceTitle === 'string' ? row.targetWorkspaceTitle.trim() : ''
    if (title.length > 0) return title
    const path = typeof row?.targetWorkspacePath === 'string' ? row.targetWorkspacePath.trim() : ''
    return path.length > 0 ? path : t('followups.unknownWorkspace')
  }

  /** All eligible non-blank rows, newest first. */
  function sortSourceRows(items) {
    const rows = Array.isArray(items) ? items.filter(row => row !== null && row !== undefined && typeof row === 'object' && !isBlankSource(row)) : []
    return rows.map((row, index) => ({ row, index }))
      .sort((left, right) => {
        const first = sourceTimestamp(left.row.updatedAt)
        const second = sourceTimestamp(right.row.updatedAt)
        if (first !== second) return second - first
        return left.index - right.index
      })
      .map(entry => entry.row)
  }

  function latestSourceRows(items, limit) {
    const max = Number.isFinite(limit) && limit >= 0 ? Math.trunc(limit) : 5
    return sortSourceRows(items).slice(0, max)
  }

  function sourceMatchesQuery(row, needle) {
    if (needle.length === 0) return true
    const fields = [row?.title, row?.workspaceTitle, row?.workspacePath, row?.id, row?.shortId]
    return fields.some(field => typeof field === 'string' && field.toLowerCase().includes(needle))
  }

  /** Search every eligible non-blank row by title, workspace or ID. */
  function searchSourceRows(items, query) {
    const needle = String(query ?? '').trim().toLowerCase()
    return sortSourceRows(items).filter(row => sourceMatchesQuery(row, needle))
  }

  function sourceListModel(items, query) {
    const all = sortSourceRows(items)
    const eligibleCount = Array.isArray(items) ? items.filter(row => row !== null && row !== undefined && typeof row === 'object').length : 0
    const needsFilter = eligibleCount > 5 || all.length > 5
    const needle = String(query ?? '').trim().toLowerCase()
    const rows = needle.length === 0 ? all.slice(0, 5) : all.filter(row => sourceMatchesQuery(row, needle))
    return { needsFilter, rows, totalNonblank: all.length }
  }

  function findWorkspaceById(workspaces, id) {
    if (typeof id !== 'string' || id.length === 0 || !Array.isArray(workspaces)) return null
    for (const workspace of workspaces) {
      if (workspace !== null && workspace !== undefined && workspace.id === id) return workspace
    }
    return null
  }

  function workspaceDisplayOf(workspace) {
    const id = typeof workspace?.id === 'string' ? workspace.id : ''
    const title = typeof workspace?.title === 'string' ? workspace.title.trim() : ''
    const path = typeof workspace?.path === 'string' ? workspace.path.trim() : ''
    return { id, title: title.length > 0 ? title : (path.length > 0 ? path : id), rawTitle: title, path }
  }

  function workspaceTitleIsDuplicate(workspaces, workspace) {
    const raw = typeof workspace?.title === 'string' ? workspace.title.trim() : ''
    if (raw.length === 0 || !Array.isArray(workspaces)) return false
    let count = 0
    for (const candidate of workspaces) {
      if (candidate !== null && candidate !== undefined && typeof candidate.title === 'string' && candidate.title.trim() === raw) {
        count += 1
        if (count > 1) return true
      }
    }
    return false
  }

  function workspaceOptionLabel(workspace, workspaces) {
    const display = workspaceDisplayOf(workspace)
    if (display.path.length > 0 && display.rawTitle.length > 0 && workspaceTitleIsDuplicate(workspaces, workspace)) {
      return display.rawTitle + ' — ' + display.path
    }
    return display.title
  }

  function workspaceInfoForRow(row, workspaces) {
    const byId = findWorkspaceById(workspaces, row?.workspaceId)
    if (byId !== null) {
      const display = workspaceDisplayOf(byId)
      return {
        id: display.id,
        title: display.rawTitle.length > 0 ? display.rawTitle : display.title,
        path: display.path,
        duplicate: workspaceTitleIsDuplicate(workspaces, byId),
        found: true,
      }
    }
    const title = typeof row?.workspaceTitle === 'string' ? row.workspaceTitle.trim() : ''
    const path = typeof row?.workspacePath === 'string' ? row.workspacePath.trim() : ''
    return {
      id: typeof row?.workspaceId === 'string' ? row.workspaceId : '',
      title: title.length > 0 ? title : path,
      path,
      duplicate: false,
      found: false,
    }
  }

  function sourceWorkspaceLine(t, row, workspaces) {
    const info = workspaceInfoForRow(row, workspaces)
    if (info.title.length === 0) return t('followups.ungrouped')
    if (info.path.length > 0 && info.duplicate && info.path !== info.title) return info.title + ' — ' + info.path
    return info.title
  }

  /** Relative time that does not depend on the host locale files. */
  function relativeTimeText(t, updatedAt, nowMs, locale) {
    const ms = sourceTimestamp(updatedAt)
    if (!Number.isFinite(ms)) return ''
    const now = Number.isFinite(nowMs) ? nowMs : Date.now()
    const diff = Math.max(0, now - ms)
    if (diff < 60_000) return t('followups.time.justNow')
    if (diff < 3_600_000) return t('followups.time.minutesAgo', { count: Math.floor(diff / 60_000) })
    if (diff < 86_400_000) return t('followups.time.hoursAgo', { count: Math.floor(diff / 3_600_000) })
    if (diff < 7 * 86_400_000) return t('followups.time.daysAgo', { count: Math.floor(diff / 86_400_000) })
    try {
      return new Intl.DateTimeFormat(locale || currentLocale(), { month: 'short', day: 'numeric' }).format(new Date(ms))
    } catch {
      return ''
    }
  }

  function sourceDuplicateTitles(rows) {
    const counts = new Map()
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row === null || row === undefined) continue
      const title = typeof row.title === 'string' ? row.title.trim().toLowerCase() : ''
      if (title.length === 0) continue
      counts.set(title, (counts.get(title) ?? 0) + 1)
    }
    return counts
  }

  function sourceNeedsShortId(row, duplicateCounts) {
    const title = typeof row?.title === 'string' ? row.title.trim().toLowerCase() : ''
    if (title.length === 0) return true
    return (duplicateCounts?.get(title) ?? 0) > 1
  }

  function attachmentNamesOf(row) {
    const raw = Array.isArray(row?.attachments) ? row.attachments : []
    const names = []
    for (const entry of raw) {
      if (typeof entry === 'string' && entry.trim().length > 0) names.push(entry.trim())
      else if (entry !== null && entry !== undefined && typeof entry.name === 'string' && entry.name.trim().length > 0) names.push(entry.name.trim())
    }
    return names
  }

  function followupAttachmentCount(row) {
    const images = Number.isFinite(row?.imageCount) && row.imageCount > 0 ? Math.trunc(row.imageCount) : 0
    const files = Number.isFinite(row?.fileCount) && row.fileCount > 0 ? Math.trunc(row.fileCount) : 0
    if (images + files > 0) return images + files
    return attachmentNamesOf(row).length
  }

  function followupPreview(t, row) {
    const text = typeof row?.text === 'string' ? row.text : ''
    if (text.trim().length > 0) return firstLine(text, 2)
    const names = attachmentNamesOf(row)
    const images = Number.isFinite(row?.imageCount) && row.imageCount > 0 ? Math.trunc(row.imageCount) : 0
    const files = Number.isFinite(row?.fileCount) && row.fileCount > 0 ? Math.trunc(row.fileCount) : 0
    if (names.length > 0) {
      return names.join(', ') + (images > 0 ? ' · ' + t(images === 1 ? 'attachments.image' : 'attachments.images', { count: images }) : '')
    }
    if (images + files > 0) return attachmentSummary(t, images, files)
    return t('panel.noText')
  }

  function pickWaitingReason(row) {
    const reasons = Array.isArray(row?.waitingReasons) ? row.waitingReasons : null
    if (reasons !== null) {
      for (const candidate of FOLLOWUP_WAITING_PRIORITY) {
        if (reasons.includes(candidate)) return candidate
      }
      return 'unknown'
    }
    const reason = typeof row?.waitingReason === 'string' ? row.waitingReason : 'unknown'
    return Object.prototype.hasOwnProperty.call(FOLLOWUP_WAITING_KEYS, reason) ? reason : 'unknown'
  }

  /**
   * Pure view model for one follow-up row. Keeps the status wording, tone and
   * available actions in one place so the page and the tests agree.
   */
  function followupView(row) {
    const status = typeof row?.status === 'string' ? row.status : 'unknown'
    const recovery = typeof row?.recoveryAction === 'string' ? row.recoveryAction : null
    const actions = {
      openSource: typeof row?.sourceSessionId === 'string' && row.sourceSessionId.length > 0,
      cancel: status === 'waiting',
      edit: status === 'waiting',
      retry: status === 'failed' && recovery === 'retry',
      review: status === 'failed' && recovery === 'review',
      dismiss: status === 'failed',
      open: status === 'started' && typeof row?.newSessionId === 'string' && row.newSessionId.length > 0,
    }
    if (status === 'waiting') {
      const reason = pickWaitingReason(row)
      const tone = reason === 'needs-approval' || reason === 'needs-answer'
        ? 'attention'
        : (reason === 'stopped-without-answer' ? 'warn' : 'active')
      return {
        status,
        kind: 'active',
        key: FOLLOWUP_WAITING_KEYS[reason],
        params: {},
        detail: null,
        tone,
        actions,
      }
    }
    if (status === 'firing') {
      return { status, kind: 'active', key: 'followups.status.firing', params: {}, detail: null, tone: 'active', actions }
    }
    if (status === 'failed') {
      const code = typeof row?.failureCode === 'string' ? row.failureCode : ''
      const mapped = Object.prototype.hasOwnProperty.call(FOLLOWUP_FAILURE_KEYS, code) ? FOLLOWUP_FAILURE_KEYS[code] : null
      const detail = mapped === null ? safeBoundError(row?.error) : ''
      return {
        status,
        kind: 'active',
        key: mapped,
        params: {},
        detail: detail.length > 0 ? detail : null,
        tone: 'error',
        actions,
      }
    }
    if (status === 'started') {
      return { status, kind: 'recent', key: 'followups.status.started', params: {}, detail: null, tone: 'done', actions }
    }
    if (status === 'cancelled') {
      return { status, kind: 'recent', key: 'followups.status.cancelled', params: {}, detail: null, tone: 'muted', actions: { ...actions, openSource: false, cancel: false, edit: false, retry: false, review: false, dismiss: false, open: false } }
    }
    return { status, kind: 'active', key: 'followups.status.unknown', params: {}, detail: null, tone: 'muted', actions }
  }

  function followupStatusText(t, row) {
    const view = followupView(row)
    if (typeof view.key === 'string' && view.key.length > 0) return t(view.key, view.params)
    if (typeof view.detail === 'string' && view.detail.length > 0) return view.detail
    return t('followups.failure.generic')
  }

  function reviewTargetId(row) {
    if (typeof row?.newSessionId === 'string' && row.newSessionId.length > 0) return row.newSessionId
    if (typeof row?.sourceSessionId === 'string' && row.sourceSessionId.length > 0) return row.sourceSessionId
    return null
  }

  function countFollowupPending(rows) {
    let count = 0
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row !== null && row !== undefined && (row.status === 'waiting' || row.status === 'firing')) count += 1
    }
    return count
  }

  function countFollowupClearable(rows) {
    let count = 0
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row !== null && row !== undefined && (row.status === 'started' || row.status === 'cancelled')) count += 1
    }
    return count
  }

  function followupInScope(row, scope) {
    const normalized = scope !== null && scope !== undefined && scope.kind === 'workspace' ? scope : { kind: 'all' }
    if (normalized.kind === 'all') return true
    return row !== null && row !== undefined && row.targetWorkspaceId === normalized.workspaceId
  }

  function filterFollowupsByScope(rows, scope) {
    const list = Array.isArray(rows) ? rows : []
    if (scope === null || scope === undefined || scope.kind !== 'workspace') return list
    return list.filter(row => followupInScope(row, scope))
  }

  /**
   * Pure validation for the dialog's primary action and field hints.
   */
  function followupSubmitState(input) {
    const initializing = input?.initializing === true
    const pickerOpen = input?.pickerOpen === true
    const selected = input?.selected ?? null
    const hasSelected = selected !== null && selected !== undefined
      && typeof selected.id === 'string' && selected.id.length > 0
    const workspaces = Array.isArray(input?.workspaces) ? input.workspaces : []
    const override = typeof input?.destOverride === 'string' && input.destOverride.length > 0
      ? input.destOverride
      : null
    const sourceWorkspaceId = hasSelected && typeof selected.workspaceId === 'string' && selected.workspaceId.length > 0
      ? selected.workspaceId
      : null
    const intendedDestId = override ?? sourceWorkspaceId
    const destWorkspace = intendedDestId === null ? null : findWorkspaceById(workspaces, intendedDestId)
    let sourceProblem = null
    if (!initializing) {
      if (pickerOpen) sourceProblem = hasSelected ? 'followups.needSelection' : 'followups.needSource'
      else if (!hasSelected) sourceProblem = 'followups.needSource'
    }
    let destProblem = null
    let destWorkspaceId = null
    if (!initializing) {
      if (intendedDestId === null) destProblem = 'followups.destChoose'
      else if (destWorkspace === null) destProblem = 'followups.destMissing'
      else destWorkspaceId = destWorkspace.id
    }
    const text = typeof input?.text === 'string' ? input.text : ''
    const hasText = text.trim().length > 0
    const images = Array.isArray(input?.images) ? input.images : []
    const files = Array.isArray(input?.files) ? input.files : []
    const uploads = Array.isArray(input?.uploads) ? input.uploads : []
    const validFiles = files.filter(file => file !== null && file !== undefined
      && typeof file.fileId === 'string' && file.fileId.length > 0 && file.expired !== true).length
    const expired = files.some(file => file !== null && file !== undefined && file.expired === true)
    const uploadsBlocking = uploads.length > 0
    const hasAttachment = images.length > 0 || validFiles > 0
    const uploadProblem = expired
      ? 'followups.attachmentsExpired'
      : (uploadsBlocking ? 'followups.uploadsPending' : null)
    const contentProblem = hasText || hasAttachment ? null : 'followups.contentEmpty'
    const canSubmit = !initializing && !pickerOpen && hasSelected
      && sourceProblem === null && destProblem === null && uploadProblem === null
      && (hasText || hasAttachment)
    return {
      canSubmit,
      sourceProblem,
      destProblem,
      contentProblem,
      uploadProblem,
      destWorkspaceId,
      hasSelected,
      hasText,
      hasAttachment,
      intendedDestId,
    }
  }

  function followupCreatePayload(input) {
    const images = Array.isArray(input?.images) ? input.images : []
    const files = Array.isArray(input?.files) ? input.files : []
    return {
      id: String(input?.id ?? ''),
      sourceSessionId: String(input?.sourceSessionId ?? ''),
      targetWorkspaceId: String(input?.targetWorkspaceId ?? ''),
      text: typeof input?.text === 'string' ? input.text : '',
      images: images.map(image => ({
        data: image.data,
        mediaType: image.mediaType,
        ...(typeof image.name === 'string' && image.name.length > 0 ? { name: image.name } : {}),
      })),
      fileIds: files
        .filter(file => file !== null && file !== undefined
          && typeof file.fileId === 'string' && file.fileId.length > 0 && file.expired !== true)
        .map(file => file.fileId),
      timeZone: typeof input?.timeZone === 'string' && input.timeZone.length > 0 ? input.timeZone : 'UTC',
    }
  }

  /**
   * Build the minimal edit payload for one waiting follow-up.
   *
   * Existing images and files stay durable refs and are never resent as base64.
   * New images/files are sent as additions; removed ids name only existing refs
   * from the loaded row. Returns null when no field would change, so a Save
   * with nothing to do can be disabled and the Host never gets a no-op edit.
   */
  function followupEditPayload(row, input) {
    if (row === null || row === undefined || typeof row.id !== 'string' || row.id.length === 0) return null
    if (typeof row.updatedAt !== 'string' || row.updatedAt.length === 0) return null
    const version = typeof input?.version === 'string' && input.version.length > 0 ? input.version : row.updatedAt
    const payload = { id: row.id, updatedAt: version }
    let changes = 0

    const baseText = typeof row.text === 'string' ? row.text : ''
    const nextText = typeof input?.text === 'string' ? input.text.trim() : baseText
    if (nextText !== baseText) {
      payload.text = nextText
      changes += 1
    }

    const nextTarget = typeof input?.targetWorkspaceId === 'string' ? input.targetWorkspaceId.trim() : ''
    if (nextTarget.length > 0 && nextTarget !== row.targetWorkspaceId) {
      payload.targetWorkspaceId = nextTarget
      changes += 1
    }

    const images = Array.isArray(input?.images) ? input.images : []
    if (images.length > 0) {
      payload.addImages = images.map(image => ({
        data: image.data,
        mediaType: image.mediaType,
        ...(typeof image.name === 'string' && image.name.length > 0 ? { name: image.name } : {}),
      }))
      changes += 1
    }

    const files = Array.isArray(input?.files) ? input.files : []
    const fileIds = []
    for (const file of files) {
      if (file === null || file === undefined || typeof file.fileId !== 'string' || file.fileId.length === 0) continue
      if (file.expired === true || fileIds.includes(file.fileId)) continue
      fileIds.push(file.fileId)
    }
    if (fileIds.length > 0) {
      payload.addFileIds = fileIds
      changes += 1
    }

    const existingIds = new Set()
    for (const ref of [
      ...(Array.isArray(row.images) ? row.images : []),
      ...(Array.isArray(row.files) ? row.files : []),
    ]) {
      if (ref !== null && ref !== undefined && typeof ref.attachmentId === 'string' && ref.attachmentId.length > 0) {
        existingIds.add(ref.attachmentId)
      }
    }
    const removed = []
    for (const attachmentId of Array.isArray(input?.removedAttachmentIds) ? input.removedAttachmentIds : []) {
      if (existingIds.has(attachmentId) && !removed.includes(attachmentId)) removed.push(attachmentId)
    }
    if (removed.length > 0) {
      payload.removeAttachmentIds = removed
      changes += 1
    }

    return changes > 0 ? payload : null
  }

  /** Pure save readiness for the edit dialog's current draft. */
  function followupEditState(input) {
    const row = input?.row
    if (row === null || row === undefined || typeof row.id !== 'string' || row.status !== 'waiting') {
      return {
        canSubmit: false,
        payload: null,
        destWorkspaceId: null,
        destWorkspace: null,
        destProblem: 'followups.destMissing',
        uploadProblem: null,
        contentProblem: null,
      }
    }
    const workspaces = Array.isArray(input?.workspaces) ? input.workspaces : []
    const targetId = typeof input?.targetWorkspaceId === 'string' && input.targetWorkspaceId.length > 0
      ? input.targetWorkspaceId
      : null
    const destWorkspace = targetId === null ? null : findWorkspaceById(workspaces, targetId)
    let destProblem = null
    if (targetId === null) destProblem = 'followups.destChoose'
    else if (destWorkspace === null && input?.workspacesLoading !== true) destProblem = 'followups.destMissing'

    const removed = Array.isArray(input?.removedAttachmentIds) ? input.removedAttachmentIds : []
    const existingImages = (Array.isArray(row.images) ? row.images : [])
      .filter(ref => ref !== null && ref !== undefined && !removed.includes(ref.attachmentId))
    const existingFiles = (Array.isArray(row.files) ? row.files : [])
      .filter(ref => ref !== null && ref !== undefined && !removed.includes(ref.attachmentId))
    const images = Array.isArray(input?.images) ? input.images : []
    const files = Array.isArray(input?.files) ? input.files : []
    const uploads = Array.isArray(input?.uploads) ? input.uploads : []
    const validFiles = files.filter(file => file !== null && file !== undefined
      && typeof file.fileId === 'string' && file.fileId.length > 0 && file.expired !== true)
    const expired = files.some(file => file !== null && file !== undefined && file.expired === true)
    const uploadProblem = expired
      ? 'followups.attachmentsExpired'
      : (uploads.length > 0 ? 'followups.editUploadsPending' : null)
    const hasText = typeof input?.text === 'string' && input.text.trim().length > 0
    const hasAttachment = existingImages.length + existingFiles.length + images.length + validFiles.length > 0
    const contentProblem = hasText || hasAttachment ? null : 'followups.contentEmpty'
    const payload = followupEditPayload(row, {
      version: input?.version,
      text: input?.text,
      targetWorkspaceId: targetId ?? '',
      images,
      files,
      removedAttachmentIds: removed,
    })
    const canSubmit = input?.busy !== true && destWorkspace !== null
      && destProblem === null && uploadProblem === null && contentProblem === null
      && payload !== null
    return {
      canSubmit,
      payload,
      destWorkspaceId: destWorkspace === null ? null : destWorkspace.id,
      destWorkspace,
      destProblem,
      uploadProblem,
      contentProblem,
    }
  }

  /** Whether closing the edit dialog would throw away an unsaved local change. */
  function followupEditDirty(row, input) {
    if (row === null || row === undefined) return false
    if ((typeof input?.text === 'string' ? input.text : '') !== (typeof row.text === 'string' ? row.text : '')) return true
    const target = typeof input?.targetWorkspaceId === 'string' ? input.targetWorkspaceId : null
    if (target !== row.targetWorkspaceId) return true
    if ((Array.isArray(input?.images) ? input.images.length : 0) > 0) return true
    if ((Array.isArray(input?.files) ? input.files.length : 0) > 0) return true
    if ((Array.isArray(input?.uploads) ? input.uploads.length : 0) > 0) return true
    const removed = Array.isArray(input?.removedAttachmentIds) ? input.removedAttachmentIds : []
    if (removed.some(id => [...(row.images ?? []), ...(row.files ?? [])].some(ref => ref?.attachmentId === id))) return true
    return false
  }

  /** Client UUID for one unchanged draft; reused across retries of that draft. */
  function mintDraftId() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
    } catch {
      // fall through to the manual form
    }
    const bytes = new Uint8Array(16)
    let filled = false
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        crypto.getRandomValues(bytes)
        filled = true
      }
    } catch {
      filled = false
    }
    if (!filled) {
      for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256)
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20)
  }

  /**
   * Pick the current non-blank root only when exactly one snapshot row is
   * retained by the main view. Missing/ambiguous/blank answers null.
   */
  function pickPreselectedSession(byId) {
    if (byId === null || byId === undefined || typeof byId !== 'object') return null
    const entries = Object.entries(byId).filter(([, row]) => row !== null && row !== undefined && typeof row === 'object')
    const mainRows = entries.filter(([, row]) => Number(row?.retainedBy?.mainView ?? 0) > 0)
    if (mainRows.length !== 1) return null
    const [key, row] = mainRows[0]
    if (row.blank === true) return null
    const explicit = typeof row.id === 'string' && row.id.length > 0
      ? row.id
      : (typeof row.sessionId === 'string' && row.sessionId.length > 0 ? row.sessionId : null)
    const id = explicit ?? (typeof key === 'string' && key.length > 0 ? key : null)
    return typeof id === 'string' && id.length > 0 ? id : null
  }

  function autoOpenDecision(input) {
    const row = input?.row
    const intent = input?.intent
    const sessionId = typeof row?.newSessionId === 'string' && row.newSessionId.length > 0 ? row.newSessionId : null
    const checks = {
      intentMatches: intent !== null && intent !== undefined && typeof intent.id === 'string'
        && row !== null && row !== undefined && intent.id === row.id && row.status === 'started',
      unchangedScope: input?.unchangedScope === true,
      focused: input?.focused === true,
      visible: input?.visible === true,
      panelActive: input?.activePanelId === PANEL_ID,
      noDialogOrDraft: !(input?.hasDialog === true) && !(input?.hasDraft === true),
      noActiveInput: !(input?.activeInput === true),
      noPendingAction: !(input?.pendingAction === true),
      hasSessionId: sessionId !== null,
      canNavigate: input?.canNavigate === true,
    }
    const open = Object.values(checks).every(Boolean)
    return { open, sessionId: open ? sessionId : null, checks }
  }

  function clearHistoryNotice(t, removed, followupsRemoved, followupsFailed) {
    const parts = []
    if (Number.isFinite(removed) && removed > 0) {
      parts.push(t(removed === 1 ? 'panel.noticeClearedOne' : 'panel.noticeClearedMany', { count: removed }))
    }
    if (Number.isFinite(followupsRemoved) && followupsRemoved > 0) {
      parts.push(t(followupsRemoved === 1 ? 'followups.clearedOne' : 'followups.clearedMany', { count: followupsRemoved }))
    }
    let text = parts.length > 0 ? parts.join(' · ') : t('followups.clearedNone')
    if (Number.isFinite(followupsFailed) && followupsFailed > 0) {
      text += ' ' + t('followups.clearedFailed', { count: followupsFailed })
    }
    return text
  }

  async function copyTextToClipboard(text) {
    const value = String(text ?? '')
    if (value.length === 0) return false
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined
        && navigator.clipboard !== null && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value)
        return true
      }
    } catch {
      // fall through to the selection fallback
    }
    try {
      if (typeof document === 'undefined' || document.body === undefined || document.body === null
        || typeof document.createElement !== 'function') return false
      const area = document.createElement('textarea')
      area.value = value
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.top = '-1000px'
      area.style.opacity = '0'
      document.body.appendChild(area)
      if (typeof area.select === 'function') area.select()
      const ok = typeof document.execCommand === 'function' && document.execCommand('copy') === true
      if (typeof area.remove === 'function') area.remove()
      else if (typeof document.body.removeChild === 'function') document.body.removeChild(area)
      return ok
    } catch {
      return false
    }
  }

  function layoutActivePanelId() {
    try {
      return services.layout?.panelInfo?.getSnapshot?.()?.activePanelId
    } catch {
      return undefined
    }
  }

  function isEditableElement(element) {
    if (element === null || element === undefined || typeof element !== 'object') return false
    const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : ''
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
    return element.isContentEditable === true
  }


  /**
   * The session's current model id, read from the same shared directory the
   * composer's model seat renders, so the dialog follows a model switch live.
   * @param sessionId - owning conversation, or undefined outside a seat.
   * @returns the model id, or null when the profile has no model selection.
   */
  /**
   * The Session's durable model selection, read straight from its projection.
   *
   * A fallback for the first paint, or a profile whose model catalog failed to
   * load, where the shared directory has no `current` yet. Every step is
   * optional-chained: an unexpected shape answers null instead of throwing.
   * @param sessionId - owning conversation.
   * @returns the model id, or null when the projection cannot be read.
   */
  function projectSessionModel(sessionId) {
    try {
      const face = services.sessions?.binding?.(sessionId)?.session?.projections?.faceOf?.('modelSelection')
      const projected = face?.getSnapshot?.()
      const selection = projected?.next ?? projected?.lastUsed ?? null
      return typeof selection?.model === 'string' ? selection.model : null
    } catch {
      return null
    }
  }  function useSessionModelName(sessionId) {
    const store = useMemo(() => {
      const resolver = services.modelDirectories
      if (resolver === undefined || sessionId === undefined || typeof resolver.directoryFor !== 'function') return null
      try {
        return resolver.directoryFor(sessionId)?.store ?? null
      } catch {
        return null
      }
    }, [sessionId])
    const subscribe = useCallback(
      (listener) => (store === null ? () => {} : store.subscribe(() => listener())),
      [store],
    )
    const state = useSyncExternalStore(
      subscribe,
      () => (store === null ? null : store.getSnapshot()),
      () => null,
    )
    const selection = state?.current ?? state?.pending ?? null
    if (typeof selection?.model === 'string') return selection.model
    // The directory only reports a selection once the shared catalog has
    // loaded; the Session's own durable projection answers before that.
    return projectSessionModel(sessionId)
  }

  /** Mounted composers, used by the shortcut to find the focused conversation. */
  const composers = new Map()
  let lastTouchedSession = null

  function preferComposer(sessionId) {
    lastTouchedSession = sessionId
  }

  function pickComposer() {
    if (composers.size === 0) return null
    const preferred = lastTouchedSession === null ? undefined : composers.get(lastTouchedSession)
    if (preferred !== undefined) return preferred
    return composers.values().next().value ?? null
  }

  /** Inert snapshot for a seat rendered outside the composer tree. */
  const EMPTY_INPUT = Object.freeze({ draft: '', attachmentIds: Object.freeze([]), phase: 'plain' })

  /** Stand-in for `props.useInput`: registered in the same hook position, so hook order stays fixed. */
  function useNoopInput() {
    return EMPTY_INPUT
  }

  /** Identity selector; `InputState` is immutable, so a seat re-renders only when it changes. */
  function selectInput(state) {
    return state ?? EMPTY_INPUT
  }

  // ---------------------------------------------------------------- helpers

  function currentZone() {
    try {
      const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone
      return typeof zone === 'string' && zone.length > 0 ? zone : 'UTC'
    } catch {
      return 'UTC'
    }
  }

  function currentLocale() {
    try {
      const declared = document?.documentElement?.getAttribute('lang')
      if (typeof declared === 'string' && declared.length > 0) return declared
    } catch {
      // A missing document is not an error here: fall through to the navigator.
    }
    try {
      return navigator.language || 'en'
    } catch {
      return 'en'
    }
  }

  function selectionOf(instantMs, zone) {
    const parts = core.localParts(instantMs, zone)
    const clock = core.toMeridiem(parts.hour24)
    return { date: parts.date, hour12: clock.hour12, minute: parts.minute, meridiem: clock.meridiem }
  }

  function addDays(date, days) {
    const [year, month, day] = date.split('-').map(Number)
    const shifted = new Date(Date.UTC(year, month - 1, day + days))
    return `${shifted.getUTCFullYear()}-${core.pad2(shifted.getUTCMonth() + 1)}-${core.pad2(shifted.getUTCDate())}`
  }

  function defaultSelection(zone) {
    const rounded = Math.ceil((Date.now() + 30 * 60_000) / 300_000) * 300_000
    return selectionOf(rounded, zone)
  }

  function resolveSelection(selection, zone) {
    return core.wallClockToInstant({
      date: selection.date,
      hour24: core.to24Hour(selection.hour12, selection.meridiem),
      minute: selection.minute,
    }, zone)
  }

  function firstLine(text, lines) {
    return String(text ?? '').split('\n').slice(0, lines).join('\n').trim()
  }

  function attachmentSummary(t, imageCount, fileCount) {
    const parts = []
    if (imageCount > 0) parts.push(t(imageCount === 1 ? 'attachments.image' : 'attachments.images', { count: imageCount }))
    if (fileCount > 0) parts.push(t(fileCount === 1 ? 'attachments.file' : 'attachments.files', { count: fileCount }))
    return parts.join(' · ')
  }

  function attachmentCountText(t, count) {
    if (count <= 0) return ''
    return t(count === 1 ? 'attachments.any' : 'attachments.anyMany', { count })
  }

  /**
   * Optional services, filled by nested `ctx.inject` scopes.
   *
   * Reading a service the plugin did not declare throws in cordis, so each
   * optional service is taken from its own scope; when the profile has no such
   * service the scope never runs and the feature that needs it degrades to a
   * no-op.
   */
  const services = { sessions: undefined, layout: undefined, modelDirectories: undefined, uiWorkspace: undefined }
  let servicesVersion = 0
  const servicesListeners = new Set()

  function subscribeServices(listener) {
    servicesListeners.add(listener)
    return () => servicesListeners.delete(listener)
  }

  function servicesSnapshot() {
    return servicesVersion
  }

  function bumpServices() {
    servicesVersion += 1
    for (const listener of [...servicesListeners]) listener()
  }

  function errorText(t, error) {
    const code = error?.code
    const key = typeof code === 'string' ? ERROR_KEYS[code] : undefined
    if (key !== undefined) return t(key)
    const message = error?.message
    if (typeof message === 'string' && message.length > 0) return message
    return t('error.generic')
  }

  async function requestJson(path, init) {
    const response = await fetch(path, { credentials: 'include', ...init })
    let body
    try {
      body = await response.json()
    } catch {
      throw Object.assign(new Error(`HTTP ${response.status}`), { code: 'internal' })
    }
    if (body?.ok !== true) {
      const failure = body?.error
      const currentRow = failure?.current !== undefined ? failure.current : body?.current
      throw Object.assign(new Error(failure?.message ?? `HTTP ${response.status}`), {
        code: typeof failure?.code === 'string' ? failure.code : 'internal',
        ...(currentRow !== undefined ? { current: currentRow } : {}),
        statusCode: response.status,
      })
    }
    return body.value
  }

  function postJson(path, payload) {
    return requestJson(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  function listScheduled(sessionId) {
    return requestJson(`${API}/list?sessionId=${encodeURIComponent(sessionId)}`, { method: 'GET' })
  }

  // ---------------------------------------------------------------- icons

  function ClockSendIcon() {
    return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', focusable: 'false' },
      h('circle', { cx: 6.5, cy: 8, r: 4.75, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }),
      h('path', { d: 'M6.5 5.4V8l1.9 1.2', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
      h('path', { d: 'M11.6 9.1 15 11l-3.4 1.9', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }))
  }

  function BellIcon() {
    return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', focusable: 'false' },
      h('path', {
        d: 'M4.2 11.1V7.3a3.8 3.8 0 0 1 7.6 0v3.8l1 1.1H3.2l1-1.1Z',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round',
      }),
      h('path', { d: 'M6.6 14a1.5 1.5 0 0 0 2.8 0', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }))
  }

  function CloseIcon() {
    return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', focusable: 'false' },
      h('path', { d: 'm4.5 4.5 7 7m0-7-7 7', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }))
  }

  /** Small upward-trend mark for the peak-window notice. */
  function PeakIcon() {
    return h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': 'true', focusable: 'false' },
      h('path', {
        d: 'M2.4 11.6 6 7.6l2.6 2.2 3.9-5',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
      }),
      h('path', {
        d: 'M10.6 4.4h2.6v2.6',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
  }

  /** Outline clock shared by the sidebar entry, the empty state and cards. */
  function ClockGlyph(props) {
    const size = Number.isFinite(props?.size) ? props.size : 16
    return h('svg', {
      viewBox: '0 0 16 16', width: size, height: size, fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.4, 'aria-hidden': 'true', focusable: 'false',
    },
      h('circle', { cx: 8, cy: 8, r: 6.1 }),
      h('path', { d: 'M8 4.6V8l2.4 1.5', strokeLinecap: 'round' }))
  }

  /** The sidebar entry: the clock plus a small badge while anything is waiting. */
  function panelIcon(size, count) {
    const pending = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0
    const children = [h(ClockGlyph, { size: Number.isFinite(size) ? size : 16 })]
    if (pending > 0) {
      children.push(h('span', { className: 'dsm-panel-badge', 'aria-hidden': 'true' }, pending > 99 ? '99+' : String(pending)))
    }
    return h('span', { className: 'dsm-panel-icon' }, ...children)
  }

  function SendGlyph() {
    return h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': 'true', focusable: 'false',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M14 2 6.6 9.4' }),
      h('path', { d: 'M14 2 9.6 14 6.6 9.4 2 6.4 14 2Z' }))
  }

  function PencilGlyph() {
    return h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': 'true', focusable: 'false',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'm10.6 2.9 2.5 2.5-7.4 7.4-3 .5.5-3 7.4-7.4Z' }))
  }

  function TrashGlyph() {
    return h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': 'true', focusable: 'false',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M3 4.5h10' }),
      h('path', { d: 'M6.2 4.5V2.8h3.6v1.7' }),
      h('path', { d: 'M4.4 4.5 5 13h6l.6-8.5' }))
  }

  function RetryGlyph() {
    return h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': 'true', focusable: 'false',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M13.2 8a5.2 5.2 0 1 1-1.6-3.7' }),
      h('path', { d: 'M13.4 2.4v3.2h-3.2' }))
  }

  function ChevronGlyph() {
    return h('svg', { viewBox: '0 0 16 16', width: 12, height: 12, 'aria-hidden': 'true', focusable: 'false',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'm4.5 6 3.5 3.5L11.5 6' }))
  }

  function PaperclipGlyph() {
    return h('svg', { viewBox: '0 0 16 16', width: 12, height: 12, 'aria-hidden': 'true', focusable: 'false',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M10.9 5.3 6 10.2a1.7 1.7 0 0 0 2.4 2.4l5.4-5.4a3.4 3.4 0 0 0-4.8-4.8L3.2 8.2a4.6 4.6 0 0 0 6.5 6.5l4-4' }))
  }

  function FileGlyph() {
    return h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true', focusable: 'false',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M9.2 2.2H4.8v11.6h6.4V4.2L9.2 2.2Z' }),
      h('path', { d: 'M9.2 2.2v2.2h2' }))
  }

  /** Warning triangle for the two destructive confirmations. */
  function WarnGlyph(props) {
    const size = Number.isFinite(props?.size) ? props.size : 18
    return h('svg', { viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true', focusable: 'false',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M8 2.1 1.9 13h12.2L8 2.1Z' }),
      h('path', { d: 'M8 6.1v3.2' }),
      h('path', { d: 'M8 11.4h.01' }))
  }

  // ---------------------------------------------------------------- auto-continue

  /** Compact pill describing an automatic-continuation guard. */
  function AutoContinueTag(props) {
    const { t, info } = props
    if (info === null || info === undefined) return null
    return h('span', {
      className: 'dsm-auto-tag dsm-auto-tag-' + info.tone,
      title: core.CONTINUE_PROMPT,
    }, t(info.key, info.params))
  }

  /** Localized label for one automatic-continuation budget. */
  function autoCountLabel(t, count) {
    return count === 1 ? t('auto.once') : t('auto.times', { count })
  }

  /**
   * The checkbox and, once checked, its budget selector and prompt preview.
   *
   * Shared by the Schedule dialog and the pending-record editor so both seats
   * look and behave identically. Off is null; on is the chosen budget.
   */
  function AutoContinueControl(props) {
    const { t, value, onChange, disabled = false, unavailable = false } = props
    const checked = Number.isInteger(value)
    const locked = disabled || unavailable
    return h('div', { className: 'dsm-repeat dsm-auto-control' },
      h('label', {
        className: `dsm-check${unavailable ? ' dsm-check-off' : ''}`,
        title: unavailable ? t('dialog.autoContinueRepeat') : t('dialog.autoContinueHint'),
      },
        h('input', {
          type: 'checkbox',
          checked,
          disabled: locked,
          onChange: (event) => onChange(event.target.checked ? 1 : null),
        }),
        h('span', null, t('dialog.autoContinue'))),
      checked
        ? h('div', { className: 'dsm-repeat-body' },
          h('select', {
            className: 'dsm-select',
            value: String(value),
            disabled,
            'aria-label': t('dialog.autoContinueMax'),
            title: t('dialog.autoContinueMax'),
            onChange: (event) => onChange(Number(event.target.value)),
          }, core.AUTO_CONTINUE_CHOICES.map(count => h('option', {
            key: count,
            value: String(count),
          }, autoCountLabel(t, count)))),
          h('p', { className: 'dsm-hint' }, t('dialog.autoContinueDetail')),
          h('p', { className: 'dsm-auto-prompt' }, t('dialog.autoContinuePrompt', { prompt: core.CONTINUE_PROMPT })))
        : h('p', { className: 'dsm-hint' },
          unavailable ? t('dialog.autoContinueRepeat') : t('dialog.autoContinueHint')))
  }

  // ---------------------------------------------------------------- dialog

  /**
   * Date, 12-hour clock, AM/PM and Repeat editor.
   *
   * @param props - localized translator, current zone, mode, initial selection,
   *   whether Repeat is available, and the submit callback (which throws to
   *   keep the dialog open with an inline error).
   */
  function ScheduleDialog(props) {
    const { t, zone, mode, initial, repeatLocked, previewText, attachmentCount, modelName, sessionId, destination: legacyDestination, others, onSubmit, onClose } = props
    const locale = currentLocale()
    const titleId = useId()
    const panel = useRef(null)
    const restore = useRef(null)
    const hasSession = typeof sessionId === 'string' && sessionId.length > 0
    // The live dialog owns a small generation-guarded store. A legacy static
    // caller may still pass `destination` without a session.
    const monitor = useMemo(() => hasSession
      ? createDestinationMonitor({
        sessionId,
        autoStart: false,
        load: (force, wantedSessionId) => loadTargets(true, wantedSessionId),
      })
      : null, [hasSession, sessionId])
    useEffect(() => {
      if (monitor === null) return undefined
      monitor.start()
      return () => monitor.stop()
    }, [monitor])
    const monitoredDestination = useSyncExternalStore(
      monitor === null ? NOOP_SUBSCRIBE : monitor.subscribe,
      monitor === null ? NO_TARGET_SNAPSHOT : monitor.getSnapshot,
      monitor === null ? NO_TARGET_SNAPSHOT : monitor.getSnapshot,
    )
    const destination = monitor === null ? legacyDestination : monitoredDestination

    const [selection, setSelection] = useState(() => initial ?? defaultSelection(zone))
    const [repeat, setRepeat] = useState(null)
    const [autoMax, setAutoMax] = useState(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(null)

    const resolved = useMemo(() => resolveSelection(selection, zone), [selection, zone])
    const now = Date.now()
    const tooSoon = resolved.ok !== true || resolved.instantMs < now + core.MIN_LEAD_MS

    const quickPicks = useMemo(() => listQuickPicks(t, zone, now), [t, zone, Math.floor(now / 60_000)])

    /** Peak-price notice: DeepSeek models only, and only inside a peak window. */
    const peak = useMemo(
      () => core.deepSeekPeakNotice({
        instantMs: resolved.ok === true ? resolved.instantMs : null,
        modelName,
        timeZone: zone,
      }) ?? null,
      [resolved, modelName, zone],
    )

    // A new conversation is the default; This conversation is one click away. The
    // default follows `/targets`, so a dialog opened before that answer arrives
    // still ends up on New once the workspace is known, unless the user has picked.
    const defaultChoice = destination?.defaultChoice === 'new' ? 'new' : 'session'
    const mayOpenNew = destination?.canPickNew === true || (destination?.canPickNew === undefined
      && destination !== undefined && destination !== null
      && destination.newTarget !== null && destination.newTarget !== undefined)
    const choice = destination?.choice === 'new' && mayOpenNew
      ? 'new'
      : destination?.choice === 'session'
        ? 'session'
        : defaultChoice

    /** The destination this submit will use: this conversation, or a new one. */
    const chosenTarget = destination?.chosenTarget !== undefined
      ? destination.chosenTarget
      : destination === undefined || destination === null
        ? null
        : choice === 'new' && mayOpenNew && destination.newTarget !== null && destination.newTarget !== undefined
          ? destination.newTarget
          : destination.sessionTarget ?? null

    // Informational only: another message to one conversation queues behind this
    // one instead of refusing it, so the dialog warns and still saves.
    const conflicts = core.sameConversationConflict(
      { target: chosenTarget, dueAt: resolved?.ok === true ? new Date(resolved.instantMs).toISOString() : null },
      others,
    )

    useEffect(() => {
      restore.current = typeof document !== 'undefined' ? document.activeElement : null
      const first = panel.current?.querySelector('button, select, input')
      first?.focus?.()
      return () => {
        const target = restore.current
        if (target !== null && typeof target?.focus === 'function') target.focus()
      }
    }, [])

    const onKeyDown = useCallback((event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (event.key !== 'Tab' || panel.current === null) return
      const focusable = [...panel.current.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }, [onClose])

    const update = (patch) => setSelection(current => ({ ...current, ...patch }))

    const submit = async () => {
      if (busy || tooSoon || destination?.canSubmit === false) return
      setBusy(true)
      setError(null)
      try {
        await onSubmit({
          selection,
          repeat,
          autoMax: repeat === null ? autoMax : null,
          instantMs: resolved.instantMs,
          target: chosenTarget,
        })
      } catch (failure) {
        setError(failure)
        setBusy(false)
      }
    }

    const minDate = core.localParts(now, zone).date
    const dayOfMonth = Number(selection.date.slice(8, 10))
    const weekday = (() => {
      const probe = resolved.ok === true ? resolved.instantMs : now
      return WEEKDAY_KEYS[core.localParts(probe, zone).isoWeekday - 1]
    })()

    const summary = tooSoon
      ? t('dialog.pastWarning')
      : t('dialog.summary', {
        time: core.describeDue(resolved.instantMs, locale, zone),
        zone: core.describeZone(resolved.instantMs, locale, zone),
      })

    const primaryLabel = mode === 'reschedule'
      ? t('dialog.saveTime')
      : repeat === null ? t('dialog.submit') : t('dialog.createAutomation')

    return ReactDOM.createPortal(
      h('div', {
        className: 'dsm-backdrop',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) onClose()
        },
      },
      h('div', {
        className: 'dsm-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': titleId,
        ref: panel,
        onKeyDown,
      },
      h('header', { className: 'dsm-dialog-head' },
        h('h2', { id: titleId, className: 'dsm-dialog-title' }, mode === 'reschedule' ? t('dialog.rescheduleTitle') : t('dialog.title')),
        h('button', { type: 'button', className: 'dsm-icon-btn', 'aria-label': t('dialog.close'), onClick: onClose }, h(CloseIcon))),

      mode === 'create'
        ? h('div', { className: 'dsm-preview' },
          h('p', { className: 'dsm-preview-text' }, firstLine(previewText, 2) || t('dialog.noText')),
          attachmentCount > 0
            ? h('p', { className: 'dsm-preview-meta' }, attachmentCountText(t, attachmentCount))
            : null)
        : null,

      quickPicks.length > 0
        ? h('div', { className: 'dsm-quick' },
          quickPicks.map(pick => h('button', {
            key: pick.id,
            type: 'button',
            className: 'dsm-chip',
            disabled: busy,
            onClick: () => setSelection(pick.selection),
          }, t(pick.label))))
        : null,

      h('div', { className: 'dsm-fields' },
        h('label', { className: 'dsm-field dsm-field-date' },
          h('span', { className: 'dsm-label' }, t('dialog.date')),
          h('input', {
            className: 'dsm-input',
            type: 'date',
            value: selection.date,
            min: minDate,
            disabled: busy,
            onChange: (event) => {
              const value = event.target.value
              if (typeof value === 'string' && value.length === 10) update({ date: value })
            },
          })),
        h('label', { className: 'dsm-field' },
          h('span', { className: 'dsm-label' }, t('dialog.hour')),
          h('select', {
            className: 'dsm-select',
            value: String(selection.hour12),
            disabled: busy,
            onChange: (event) => update({ hour12: Number(event.target.value) }),
          }, HOURS.map(hour => h('option', { key: hour, value: String(hour) }, String(hour))))),
        h('label', { className: 'dsm-field' },
          h('span', { className: 'dsm-label' }, t('dialog.minute')),
          h('select', {
            className: 'dsm-select',
            value: String(selection.minute),
            disabled: busy,
            onChange: (event) => update({ minute: Number(event.target.value) }),
          }, MINUTE_STEPS.map(minute => h('option', { key: minute, value: String(minute) }, core.pad2(minute))))),
        h('div', { className: 'dsm-field dsm-field-meridiem', role: 'group', 'aria-label': t('dialog.meridiem') },
          ['AM', 'PM'].map(meridiem => h('button', {
            key: meridiem,
            type: 'button',
            className: `dsm-seg${selection.meridiem === meridiem ? ' dsm-seg-on' : ''}`,
            'aria-pressed': selection.meridiem === meridiem,
            disabled: busy,
            onClick: () => update({ meridiem }),
          }, meridiem)))),

      destination === undefined || destination === null
        ? null
        : h('div', { className: 'dsm-dest' },
          h('span', { className: 'dsm-label' }, t('dialog.destination')),
          h('div', { className: 'dsm-seg-row', role: 'group', 'aria-label': t('dialog.destination') },
            h('button', {
              type: 'button',
              className: 'dsm-seg dsm-seg-wide' + (choice === 'new' ? ' dsm-seg-on' : ''),
              'aria-pressed': choice === 'new',
              disabled: busy || !mayOpenNew,
              title: typeof destination.workspaceTitle === 'string' && destination.workspaceTitle.length > 0
                ? destination.workspaceTitle + (typeof destination.workspacePath === 'string' && destination.workspacePath.length > 0
                  ? ' — ' + destination.workspacePath
                  : '')
                : undefined,
              'data-workspace-path': destination.workspacePath,
              onClick: () => monitor?.pick('new'),
            }, t('panel.newConversation')),
            h('button', {
              type: 'button',
              className: 'dsm-seg dsm-seg-wide' + (choice === 'session' ? ' dsm-seg-on' : ''),
              'aria-pressed': choice === 'session',
              disabled: busy,
              onClick: () => monitor?.pick('session'),
            }, t('dialog.thisConversation'))),
          destination.hintKey === 'dialog.targetsError'
            ? h('div', { className: 'dsm-dest-msg' },
              h('p', { className: 'dsm-hint', role: 'status' }, t('dialog.targetsError')),
              destination.retryable === true && monitor !== null
                ? h('button', {
                  type: 'button',
                  className: 'dsm-link',
                  disabled: busy,
                  onClick: () => monitor.retry(),
                }, t('dialog.retryTargets'))
                : null)
            : destination.hintKey === 'dialog.checkingDestination'
              ? h('p', { className: 'dsm-hint dsm-dest-checking', role: 'status' }, t('dialog.checkingDestination'))
              : destination.hintKey === 'dialog.newUnavailable'
                ? h('p', { className: 'dsm-hint' }, t('dialog.newUnavailable'))
                : null),

      h('p', { className: `dsm-summary${tooSoon ? ' dsm-summary-bad' : ''}`, role: 'status' }, summary),
      peak === null
        ? null
        : h('p', { className: 'dsm-peak' },
          h(PeakIcon),
          h('span', null, t('dialog.peakHint', { windows: peak.windows }))),

      conflicts.length === 0
        ? null
        : h('p', { className: 'dsm-hint dsm-hint-warn', role: 'note' }, t('dialog.conflictHint')),

      mode === 'create'
        ? h('div', { className: 'dsm-repeat' },
          h('label', { className: `dsm-check${repeatLocked ? ' dsm-check-off' : ''}` },
            h('input', {
              type: 'checkbox',
              checked: repeat !== null,
              disabled: busy || repeatLocked,
              onChange: (event) => {
                const checked = event.target.checked
                setRepeat(checked ? 'daily' : null)
                if (checked) setAutoMax(null)
              },
            }),
            h('span', null, t('dialog.repeat'))),
          repeat === null
            ? h('p', { className: 'dsm-hint' }, repeatLocked ? t('dialog.repeatLocked') : t('dialog.repeatHint'))
            : h('div', { className: 'dsm-repeat-body' },
              h('select', {
                className: 'dsm-select',
                value: repeat,
                disabled: busy,
                'aria-label': t('dialog.repeat'),
                onChange: (event) => setRepeat(event.target.value),
              },
              core.REPEAT_FREQUENCIES.map(frequency => h('option', { key: frequency, value: frequency }, t(`repeat.${frequency}`)))),
              h('p', { className: 'dsm-hint' }, repeatDetail(t, repeat, weekday)),
              repeat === 'monthly' && core.skipsShortMonths(dayOfMonth)
                ? h('p', { className: 'dsm-hint dsm-hint-warn' }, t('dialog.repeatShortMonths'))
                : null))
        : null,

      mode === 'create'
        ? h(AutoContinueControl, {
          t,
          value: autoMax,
          disabled: busy,
          unavailable: repeat !== null,
          onChange: setAutoMax,
        })
        : null,

      error !== null
        ? h('p', { className: 'dsm-error', role: 'alert' }, errorText(t, error))
        : null,

      h('footer', { className: 'dsm-foot' },
        h('button', { type: 'button', className: 'dsm-btn-ghost', disabled: busy, onClick: onClose }, t('dialog.cancel')),
        h('button', {
          type: 'button',
          className: 'dsm-btn dsm-btn-primary',
          disabled: busy || tooSoon || destination?.canSubmit === false,
          onClick: submit,
        }, busy ? h('span', { className: 'dsm-spinner', 'aria-hidden': 'true' }) : null, primaryLabel)))),
      document.body)
  }

  function listQuickPicks(t, zone, now) {
    const picks = []
    const current = selectionOf(now + 60 * 60_000, zone)
    picks.push({ id: 'hour', label: 'quick.inHour', selection: current })

    const today = core.localParts(now, zone).date
    const evening = core.wallClockToInstant({ date: today, hour24: 20, minute: 0 }, zone)
    if (evening.ok === true && evening.instantMs > now + core.MIN_LEAD_MS) {
      picks.push({ id: 'evening', label: 'quick.thisEvening', selection: selectionOf(evening.instantMs, zone) })
    }

    const tomorrow = core.wallClockToInstant({ date: addDays(today, 1), hour24: 9, minute: 0 }, zone)
    if (tomorrow.ok === true) {
      picks.push({ id: 'tomorrow', label: 'quick.tomorrow', selection: selectionOf(tomorrow.instantMs, zone) })
    }

    const isoWeekday = core.localParts(now, zone).isoWeekday
    const toMonday = ((8 - isoWeekday) % 7) || 7
    const monday = core.wallClockToInstant({ date: addDays(today, toMonday), hour24: 9, minute: 0 }, zone)
    if (monday.ok === true) {
      picks.push({ id: 'monday', label: 'quick.nextMonday', selection: selectionOf(monday.instantMs, zone) })
    }
    return picks
  }

  function repeatDetail(t, repeat, weekdayKey) {
    if (repeat === 'weekly') return t('repeat.detail.weekly', { weekday: t(weekdayKey) })
    if (repeat === 'monthly') return t('repeat.detail.monthly')
    return t(`repeat.detail.${repeat}`)
  }

  // ---------------------------------------------------------------- create plumbing

  /**
   * Decide which destination fields one create request carries.
   *
   * A session form is byte-identical to 0.3.x: exactly `{ sessionId }`. A target
   * travels alone, except that a new conversation carrying staged files also
   * names the conversation that uploaded them (`sourceSessionId`): the receipt
   * is memory-only and belongs to this conversation, so the Host can resolve it
   * only now. Images need no such id because they travel as base64, so an
   * image-only draft keeps the same request it always sent.
   * @param target - the dialog's chosen target, or null for this conversation.
   * @param sessionId - the conversation the composer shows.
   * @param fileCount - how many staged files the draft serialized.
   * @returns the destination fields spread into the create body.
   */
  function createDestination(target, sessionId, fileCount) {
    if (target === null || target === undefined) return { sessionId }
    if (target.kind === 'session' && target.sessionId === sessionId) return { sessionId }
    if (target.kind === 'new' && fileCount > 0) return { target, sourceSessionId: sessionId }
    return { target }
  }

  /**
   * Turn the current composer draft into a create request and send it.
   *
   * Attachment ids are serialized by the concrete conversation service, so an
   * unfinished upload is reported instead of scheduling a partial attachment.
   */
  async function createScheduledMessage(environment, plan) {
    const { t, sessionId, draft, attachmentIds, inputActions } = environment
    const zone = currentZone()
    let images = []
    const fileReceipts = []
    if (attachmentIds.length > 0) {
      const conversation = conversationOf(sessionId)
      if (conversation === undefined || typeof conversation.serializeDraftAttachments !== 'function') {
        throw Object.assign(new Error(t('error.attachmentsUnavailable')), { code: 'internal' })
      }
      let serialized
      try {
        serialized = await conversation.serializeDraftAttachments(attachmentIds)
      } catch {
        throw Object.assign(new Error(t('error.uploading')), { code: 'internal' })
      }
      for (const part of serialized.attachments) {
        if (part.type === 'image') {
          images.push({
            mediaType: part.mediaType,
            data: part.data,
            ...(typeof part.name === 'string' && part.name.length > 0 ? { name: part.name } : {}),
          })
        } else if (part.type === 'file') {
          fileReceipts.push(part.receiptId)
        }
      }
    }

    // The default destination keeps the v1 request byte-identical: `sessionId`
    // names this conversation, exactly as a 0.3.x client sends it. Any other
    // destination travels as `target`, and the two never travel together.
    const addressed = createDestination(plan?.target ?? null, sessionId, fileReceipts.length)
    const value = await postJson(API + '/create', {
      ...addressed,
      dueAt: new Date(plan.instantMs).toISOString(),
      timeZone: zone,
      text: draft,
      images,
      fileReceipts,
      repeat: plan.repeat,
      ...(Number.isInteger(plan.autoMax) ? { autoContinue: plan.autoMax } : {}),
    })

    const locale = currentLocale()
    const when = core.describeDue(plan.instantMs, locale, zone)
    if (value.kind === 'automation') {
      setToast(sessionId, t('notice.automationCreated', { time: when }))
      openTasksPanel()
    } else {
      try {
        inputActions.setDraft('')
        for (const id of attachmentIds) inputActions.removeAttachment(id)
      } catch {
        // A composer that already settled its draft is not an error here.
      }
      // The strip already reports this record, so the composer gets only a
      // self-clearing flash. A pushed session notice is a sentence the plugin
      // cannot retract, and it outlived a deleted record (docs/DETAIL.md §7.3).
      setToast(sessionId, t('notice.scheduled', { time: when }))
    }
    bumpRefresh()
    return value
  }

  function conversationOf(sessionId) {
    try {
      const scope = services.sessions?.scope?.(sessionId)
      if (scope === undefined) return undefined
      return scope.get?.('conversation')
    } catch {
      return undefined
    }
  }

  function openTasksPanel() {
    try {
      services.layout?.selectPanel?.(TASKS_PANEL)
    } catch {
      // A profile without the task page simply keeps the current panel.
    }
  }

  /** Open this plugin's own panel, e.g. from the composer strip. */
  function openPanel() {
    try {
      services.layout?.selectPanel?.(PANEL_ID)
    } catch {
      // A profile without the layout service simply keeps the current panel.
    }
  }

  // ---------------------------------------------------------------- button

  /**
   * Orange Schedule control in the composer tool row.
   *
   * Enter, Shift+Enter, Ctrl/Cmd+Enter and the Send button keep their meaning:
   * this only stages the current draft for later delivery.
   */
  function ScheduleButton(props) {
    const { t, inputActions } = props
    const sessionId = props.dsmSessionId ?? props.sessionId ?? props.session?.sessionId
    // `conversation.input.right` is a session-scope list slot: the owner passes
    // no per-seat `input` (only `conversation.input.dock` gets the `InputZone`
    // owner values). Live draft state arrives through the standard
    // `useInput` selector hook that every session-scope entry receives.
    const useInputHook = typeof props.useInput === 'function' ? props.useInput : useNoopInput
    const input = useInputHook(selectInput)
    const draft = typeof input?.draft === 'string' ? input.draft : ''
    const attachmentIds = Array.isArray(input?.attachmentIds) ? input.attachmentIds : []
    const phase = typeof input?.phase === 'string' ? input.phase : 'plain'
    const openSeq = useOpenRequest(sessionId)
    const modelName = useSessionModelName(sessionId)
    const [open, setOpen] = useState(false)
    const zone = useMemo(currentZone, [])
    // The list the tab already holds lets the dialog warn about a second message
    // to one conversation. Destination data is revalidated by the dialog itself.
    useSyncExternalStore(subscribeAll, allSnapshot, () => 0)

    useEffect(() => {
      if (!open) return undefined
      void loadAll()
      return undefined
    }, [open])

    useEffect(() => {
      if (sessionId === undefined) return undefined
      rememberOpenSession(sessionId)
      return () => forgetOpenSession(sessionId)
    }, [sessionId])

    useEffect(() => {
      if (openSeq > 0) setOpen(true)
    }, [openSeq])

    const hasContent = draft.trim().length > 0 || attachmentIds.length > 0
    const disabled = !hasContent || phase !== 'plain'

    useEffect(() => {
      if (sessionId === undefined) return undefined
      composers.set(sessionId, {
        sessionId,
        draft,
        attachments: attachmentIds.length,
        phase,
        open: () => setOpen(true),
      })
      if (hasContent) preferComposer(sessionId)
      return () => {
        if (composers.get(sessionId)?.sessionId === sessionId) composers.delete(sessionId)
      }
    }, [sessionId, draft, attachmentIds.length, phase, hasContent])

    if (sessionId === undefined) return null

    // The tab has no session context of its own: remember the conversation the
    // composer last showed so "This workspace" can resolve to its workspace.
    rememberOpenSession(sessionId)

    const environment = { t, sessionId, draft, attachmentIds, inputActions }

    return h(React.Fragment, null,
      h('button', {
        type: 'button',
        className: 'dsm-btn dsm-btn-schedule',
        disabled,
        'aria-haspopup': 'dialog',
        'aria-label': t('button.label'),
        title: disabled ? (phase !== 'plain' ? t('button.busyHint') : t('button.emptyHint')) : t('button.label'),
        onMouseDown: (event) => event.preventDefault(),
        onClick: () => setOpen(true),
      },
      h(ClockSendIcon),
      h('span', { className: 'dsm-btn-wide' }, t('button.label')),
      h('span', { className: 'dsm-btn-short' }, t('button.shortLabel'))),

      open
        ? h(ScheduleDialog, {
          t,
          zone,
          mode: 'create',
          modelName,
          initial: defaultSelection(zone),
          repeatLocked: attachmentIds.length > 0,
          previewText: draft,
          attachmentCount: attachmentIds.length,
          sessionId,
          others: allState.items,
          onClose: () => setOpen(false),
          onSubmit: async (plan) => {
            await createScheduledMessage(environment, plan)
            setOpen(false)
          },
        })
        : null)
  }

  // ---------------------------------------------------------------- dock

  /** The composer strip that lists and manages this session's scheduled messages. */
  function ScheduleDock(props) {
    const { t } = props
    const sessionId = props.dsmSessionId ?? props.sessionId ?? props.session?.sessionId
    const refresh = useRefreshSignal()
    const zone = useMemo(currentZone, [])
    const locale = useMemo(currentLocale, [])
    const modelName = useSessionModelName(sessionId)
    const [items, setItems] = useState([])
    const [failure, setFailure] = useState(null)
    const [expanded, setExpanded] = useState(false)
    const [busyId, setBusyId] = useState(null)
    const [confirmId, setConfirmId] = useState(null)
    const [editing, setEditing] = useState(null)

    useEffect(() => {
      if (sessionId === undefined) return undefined
      rememberOpenSession(sessionId)
      return () => forgetOpenSession(sessionId)
    }, [sessionId])

    useEffect(() => {
      if (sessionId === undefined) return undefined
      let cancelled = false
      listScheduled(sessionId).then((value) => {
        if (cancelled) return
        setItems(Array.isArray(value.items) ? value.items : [])
        setFailure(null)
      }, (error) => {
        if (cancelled) return
        setFailure(error)
      })
      return () => {
        cancelled = true
      }
    }, [sessionId, refresh])

    useEffect(() => {
      const onFocus = () => bumpRefresh()
      window.addEventListener('focus', onFocus)
      return () => window.removeEventListener('focus', onFocus)
    }, [])

    const nextDueMs = useMemo(() => {
      const pending = items.filter(item => item.status === 'pending')
      if (pending.length === 0) return null
      return Math.min(...pending.map(item => Date.parse(item.dueAt)))
    }, [items])

    useEffect(() => {
      if (nextDueMs === null || !Number.isFinite(nextDueMs)) return undefined
      const wait = Math.max(nextDueMs - Date.now() + 2000, 1000)
      const timer = setTimeout(() => bumpRefresh(), Math.min(wait, 2_147_483_647))
      return () => clearTimeout(timer)
    }, [nextDueMs])

    const act = useCallback(async (id, path, payload) => {
      setBusyId(id)
      try {
        await postJson(`${API}/${path}`, { id, ...payload })
        if (path === 'cancel') clearToast()
        bumpRefresh()
      } catch (error) {
        setFailure(error)
      } finally {
        setBusyId(null)
        setConfirmId(null)
      }
    }, [])

    if (sessionId === undefined) return null

    rememberOpenSession(sessionId)

    const pending = items.filter(item => item.status === 'pending' || item.status === 'sending')
    const failed = items.filter(item => item.status === 'failed')
    const sent = items.filter(item => item.status === 'sent')
    const visible = items.length > 0
    const flash = toastFor(sessionId)
    if (!visible && flash === null) return null

    const head = pending.length > 0
      ? t('dock.collapsed', {
        count: pending.length,
        next: nextDueMs === null ? '' : core.describeDue(nextDueMs, locale, zone),
      })
      : t('dock.collapsedEmpty')

    return h('div', { className: 'dsm-dock' },
      flash !== null ? h('p', { className: 'dsm-toast', role: 'status' }, flash) : null,

      h('div', { className: 'dsm-dock-bar' },
        visible
          ? h('button', {
            type: 'button',
            className: 'dsm-dock-head',
            'aria-expanded': expanded,
            onClick: () => setExpanded(current => !current),
          }, h(BellIcon), h('span', null, head), h('span', { className: 'dsm-dock-caret', 'aria-hidden': 'true' }, expanded ? '▾' : '▸'))
          : null,
        h('button', { type: 'button', className: 'dsm-link dsm-dock-all', onClick: openPanel }, t('panel.viewAll'))),

      expanded
        ? h('ul', { className: 'dsm-dock-list' },
          pending.map(item => h(DockRow, {
            key: item.id,
            t,
            locale,
            zone,
            item,
            busy: busyId === item.id,
            confirming: confirmId === item.id,
            onSendNow: () => act(item.id, 'send-now', {}),
            onAskCancel: () => setConfirmId(item.id),
            onCancelDismiss: () => setConfirmId(null),
            onCancel: () => act(item.id, 'cancel', {}),
            onChangeTime: () => setEditing(item),
          })),
          failed.map(item => h(DockRow, {
            key: item.id,
            t,
            locale,
            zone,
            item,
            busy: busyId === item.id,
            confirming: confirmId === item.id,
            onRetry: () => act(item.id, 'retry', {}),
            onAskCancel: () => setConfirmId(item.id),
            onCancelDismiss: () => setConfirmId(null),
            onCancel: () => act(item.id, 'cancel', {}),
          })),
          sent.map(item => h(DockRow, {
            key: item.id,
            t,
            locale,
            zone,
            item,
            busy: busyId === item.id,
            confirming: false,
            onContinueMore: () => act(item.id, 'continue-more', {}),
            onStopAuto: () => act(item.id, 'auto-stop', {}),
          })))
        : null,

      failure !== null
        ? h('p', { className: 'dsm-error dsm-dock-error', role: 'alert' }, errorText(t, failure))
        : null,

      editing !== null
        ? h(ScheduleDialog, {
          t,
          zone,
          mode: 'reschedule',
          initial: Number.isFinite(Date.parse(editing.dueAt))
            ? selectionOf(Date.parse(editing.dueAt), zone)
            : defaultSelection(zone),
          repeatLocked: true,
          previewText: '',
          modelName,
          attachmentCount: 0,
          onClose: () => setEditing(null),
          onSubmit: async (plan) => {
            setBusyId(editing.id)
            try {
              await postJson(`${API}/reschedule`, { id: editing.id, dueAt: new Date(plan.instantMs).toISOString() })
              setToast(sessionId, t('notice.rescheduled', { time: core.describeDue(plan.instantMs, locale, zone) }))
              bumpRefresh()
              setEditing(null)
            } finally {
              setBusyId(null)
            }
          },
        })
        : null)
  }

  /** One scheduled-message row with its actions. */
  function DockRow(props) {
    const {
      t, locale, zone, item, busy, confirming, onSendNow, onRetry, onAskCancel, onCancel, onCancelDismiss,
      onChangeTime, onContinueMore, onStopAuto,
    } = props
    const dueMs = Date.parse(item.dueAt)
    const time = Number.isFinite(dueMs) ? core.describeDue(dueMs, locale, zone) : item.dueAt
    const preview = firstLine(item.text, 1) || t('dock.noText')
    const meta = attachmentSummary(t, item.imageCount, item.fileCount)
    const auto = autoContinueView(item)
    const attention = auto?.state === 'exhausted'
    const liveAuto = auto?.tone === 'active'

    if (item.status === 'sent') {
      // Accepted, not sent: the plugin watched DSH take the prompt, never the turn.
      return h('li', {
        className: 'dsm-dock-row dsm-dock-row-sent'
          + (attention ? ' dsm-dock-row-attention' : '')
          + (liveAuto ? ' dsm-dock-row-auto' : ''),
      },
        h('span', { className: 'dsm-dock-text' }, preview),
        h('span', { className: 'dsm-dock-time' }, t(settledLabelKey(item), { time })),
        auto === null ? null : h(AutoContinueTag, { t, info: auto }),
        attention
          ? h('div', { className: 'dsm-dock-actions' },
            h('button', { type: 'button', className: 'dsm-link dsm-auto-action', disabled: busy, onClick: onContinueMore }, t('dock.continueMore')),
            h('button', { type: 'button', className: 'dsm-link', disabled: busy, onClick: onStopAuto }, t('dock.turnOffAuto')))
          : liveAuto
            ? h('div', { className: 'dsm-dock-actions' },
              h('button', { type: 'button', className: 'dsm-link', disabled: busy, onClick: onStopAuto }, t('dock.turnOffAuto')))
            : null)
    }

    if (item.status === 'failed') {
      return h('li', { className: 'dsm-dock-row dsm-dock-row-failed' },
        h('span', { className: 'dsm-dock-text' }, preview),
        h('span', { className: 'dsm-dock-time' }, t('dock.failed', { time })),
        item.error === undefined ? null : h('p', { className: 'dsm-dock-error-text' }, item.error),
        h('div', { className: 'dsm-dock-actions' },
          h('button', { type: 'button', className: 'dsm-link', disabled: busy, onClick: onRetry }, t('dock.retry')),
          confirming
            ? h(React.Fragment, null,
              h('button', { type: 'button', className: 'dsm-link dsm-link-danger', disabled: busy, onClick: onCancel }, t('dock.confirmCancel')),
              h('button', { type: 'button', className: 'dsm-link', disabled: busy, onClick: onCancelDismiss }, t('dock.keep')))
            : h('button', { type: 'button', className: 'dsm-link', disabled: busy, onClick: onAskCancel }, t('dock.cancel'))))
    }

    return h('li', { className: 'dsm-dock-row' },
      h('span', { className: 'dsm-dock-text' }, preview),
      h('span', { className: 'dsm-dock-time' }, item.status === 'sending' ? t('dock.sending') : time),
      meta.length > 0 ? h('span', { className: 'dsm-dock-meta' }, meta) : null,
      auto === null ? null : h(AutoContinueTag, { t, info: auto }),
      h('div', { className: 'dsm-dock-actions' },
        h('button', { type: 'button', className: 'dsm-link', disabled: busy, onClick: onSendNow }, t('dock.sendNow')),
        h('button', { type: 'button', className: 'dsm-link', disabled: busy, onClick: onChangeTime }, t('dock.changeTime')),
        confirming
          ? h(React.Fragment, null,
            h('button', { type: 'button', className: 'dsm-link dsm-link-danger', disabled: busy, onClick: onCancel }, t('dock.confirmCancel')),
            h('button', { type: 'button', className: 'dsm-link', disabled: busy, onClick: onCancelDismiss }, t('dock.keep')))
          : h('button', { type: 'button', className: 'dsm-link', disabled: busy, onClick: onAskCancel }, t('dock.cancel'))))
  }

  // ---------------------------------------------------------------- scheduled tab

  /** One card in the tab: time, two-line preview, destination, hover actions. */
  function RecordCard(props) {
    const {
      t, model, confirming, busy, onOpen, onSendNow, onRetry, onEdit, onAskDelete, onDelete, onDeleteDismiss,
      onContinueMore, onStopAuto,
    } = props
    const record = model.record
    const sent = model.sent
    const auto = model.autoInfo
    const attention = auto?.state === 'exhausted'
    const liveAuto = auto?.tone === 'active'
    const cardClass = 'dsm-card'
      + (model.failed ? ' dsm-card-failed' : '')
      + (sent ? ' dsm-card-sent' : '')
      + (attention ? ' dsm-card-attention' : liveAuto ? ' dsm-card-auto' : '')
    const autoActions = []
    if (attention) {
      autoActions.push(h('button', {
        key: 'continue-more',
        type: 'button',
        className: 'dsm-action dsm-auto-action',
        disabled: busy,
        title: t('panel.continueMore'),
        'aria-label': t('panel.continueMore'),
        onClick: () => onContinueMore(record),
      }, h(RetryGlyph), h('span', { className: 'dsm-action-text' }, t('panel.continueMore'))))
    }
    if (liveAuto || attention) {
      autoActions.push(h('button', {
        key: 'auto-stop',
        type: 'button',
        className: 'dsm-action dsm-auto-off',
        disabled: busy,
        title: t('panel.turnOffAuto'),
        'aria-label': t('panel.turnOffAuto'),
        onClick: () => onStopAuto(record),
      }, h(CloseIcon), h('span', { className: 'dsm-action-text' }, t('panel.turnOffAuto'))))
    }
    const open = (element) => {
      if (sent) return
      if (typeof onOpen === 'function') onOpen(record, element)
    }
    return h('article', {
      className: cardClass,
      tabIndex: sent ? undefined : 0,
      role: sent ? undefined : 'button',
      'aria-label': model.preview.length > 0 ? model.preview : t('panel.noText'),
      onClick: sent ? undefined : (event) => open(event.currentTarget),
      onKeyDown: sent ? undefined : (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          open(event.currentTarget)
        }
      },
    },
      h('span', { className: 'dsm-card-time' }, model.time),
      h('div', { className: 'dsm-card-body' },
        h('p', { className: 'dsm-card-text' }, model.preview.length > 0 ? model.preview : t('panel.noText')),
        model.failed && model.error !== undefined ? h('p', { className: 'dsm-card-reason' }, model.error) : null,
        h('p', { className: 'dsm-card-meta' },
          h('span', { className: 'dsm-card-target' }, destinationText(t, model.destination)),
          model.attachments > 0
            ? h('span', { className: 'dsm-card-attach' }, h(PaperclipGlyph), h('span', null, attachmentSummary(t, model.images, model.files)))
            : null,
          auto === null || auto === undefined ? null : h(AutoContinueTag, { t, info: auto }),
          model.late ? h('span', { className: 'dsm-card-late' }, t('panel.acceptedLate')) : null,
          model.cancelled ? h('span', { className: 'dsm-card-late' }, t('panel.cancelled')) : null,
          model.sending ? h('span', null, t('dock.sending')) : null),
        attention && typeof model.autoContinue?.detail === 'string' && model.autoContinue.detail.length > 0
          ? h('p', { className: 'dsm-card-auto-reason' }, model.autoContinue.detail)
          : null),
      sent && autoActions.length === 0 ? null : h('div', {
        className: 'dsm-card-actions',
        onClick: (event) => event.stopPropagation(),
        onKeyDown: (event) => event.stopPropagation(),
      },
        sent ? autoActions : confirming
          ? h(React.Fragment, null,
            h('span', { className: 'dsm-action dsm-action-question' }, t('panel.deleteConfirm')),
            h('button', { type: 'button', className: 'dsm-action dsm-action-danger', disabled: busy, onClick: () => onDelete(record) }, t('panel.deleteYes')),
            h('button', { type: 'button', className: 'dsm-action', disabled: busy, onClick: onDeleteDismiss }, t('panel.deleteKeep')))
          : h(React.Fragment, null,
            model.failed
              ? h('button', { type: 'button', className: 'dsm-action', disabled: busy, title: t('panel.retry'), 'aria-label': t('panel.retry'), onClick: () => onRetry(record) }, h(RetryGlyph), h('span', { className: 'dsm-action-text' }, t('panel.retry')))
              : h('button', { type: 'button', className: 'dsm-action', disabled: busy || model.sending, title: t('panel.sendNow'), 'aria-label': t('panel.sendNow'), onClick: () => onSendNow(record) }, h(SendGlyph), h('span', { className: 'dsm-action-text' }, t('panel.sendNow'))),
            h('button', { type: 'button', className: 'dsm-action', disabled: busy, title: t('panel.edit'), 'aria-label': t('panel.edit'), onClick: () => onEdit(record) }, h(PencilGlyph), h('span', { className: 'dsm-action-text' }, t('panel.edit'))),
            model.failed
              ? null
              : h('button', { type: 'button', className: 'dsm-action dsm-action-danger', disabled: busy, title: t('panel.delete'), 'aria-label': t('panel.delete'), onClick: () => onAskDelete(record) }, h(TrashGlyph), h('span', { className: 'dsm-action-text' }, t('panel.delete')))))
    )
  }

  /** Sidebar entry: subscribes to the shared list so the badge stays current. */
  function ScheduledIcon(props) {
    const size = props !== null && props !== undefined && Number.isFinite(props.size) ? props.size : 16
    useSyncExternalStore(subscribeAll, allSnapshot, () => 0)
    useEffect(() => {
      void loadAll()
    }, [])
    return panelIcon(size, core.countPending(allState.items))
  }

  /**
   * The Scheduled page: one centred column, day groups, cards and the editor.
   *
   * Refresh follows the contract: on open, on window focus, when a hidden page
   * becomes visible, after every action and once about two seconds after the
   * next due instant. There is no interval polling.
   */
  function ScheduledPage(props) {
    const t = typeof props?.t === 'function' ? props.t : translate
    const zone = useMemo(currentZone, [])
    const locale = useMemo(currentLocale, [])
    useSyncExternalStore(subscribeAll, allSnapshot, () => 0)
    const followupVersion = useSyncExternalStore(subscribeFollowups, followupSnapshot, () => 0)
    const servicesVersion = useSyncExternalStore(subscribeServices, servicesSnapshot, () => 0)
    const followupHeadingId = useId()
    const items = allState.items
    const [busyId, setBusyId] = useState(null)
    const [confirmId, setConfirmId] = useState(null)
    const [editing, setEditing] = useState(null)
    const [notice, setNotice] = useState(null)
    const [sentOpen, setSentOpen] = useState(false)
    const [confirmClear, setConfirmClear] = useState(false)
    const [clearing, setClearing] = useState(false)
    const [scope, setScope] = useState('all')
    const [workspaceFilter, setWorkspaceFilter] = useState(null)
    const [repeating, setRepeating] = useState(null)
    const refresh = useRefreshSignal()

    // Follow-up UI state. Dialog drafts live inside FollowupDialog; the page
    // keeps only row actions, notices and the in-memory auto-open intent.
    const [dialogOpen, setDialogOpen] = useState(false)
    const [editingFollowup, setEditingFollowup] = useState(null)
    const [followupBusyId, setFollowupBusyId] = useState(null)
    const [cancelConfirmId, setCancelConfirmId] = useState(null)
    const [recentOpen, setRecentOpen] = useState(false)
    const [followupNotice, setFollowupNotice] = useState(null)
    const [readyNotice, setReadyNotice] = useState(null)
    const autoOpenRef = useRef(null)
    const prevStatusRef = useRef(new Map())
    const transitionsInitializedRef = useRef(false)
    const suppressReadyIdRef = useRef(null)
    const dialogOpenRef = useRef(false)
    const editingRef = useRef(null)
    const confirmClearRef = useRef(false)
    const pendingActionsRef = useRef(0)
    const mountedRef = useRef(false)
    const followupBusyRef = useRef(false)
    const scopeRef = useRef('all')

    const effectiveScope = scope === 'workspace' && workspaceFilter !== null
      ? { kind: 'workspace', workspaceId: workspaceFilter.workspaceId }
      : { kind: 'all' }
    const scopeKey = effectiveScope.kind === 'workspace' ? 'workspace:' + effectiveScope.workspaceId : 'all'
    dialogOpenRef.current = dialogOpen || editingFollowup !== null
    editingRef.current = editing
    confirmClearRef.current = confirmClear
    scopeRef.current = scopeKey

    const dropAutoOpen = () => {
      autoOpenRef.current = null
    }
    const beginPendingAction = () => {
      pendingActionsRef.current = (pendingActionsRef.current ?? 0) + 1
    }
    const endPendingAction = () => {
      pendingActionsRef.current = Math.max(0, (pendingActionsRef.current ?? 0) - 1)
    }
    const setDialogOpenTracked = (open) => {
      dialogOpenRef.current = open
      setDialogOpen(open)
    }
    const setEditingTracked = (value) => {
      editingRef.current = value
      setEditing(value)
    }
    const setConfirmClearTracked = (value) => {
      confirmClearRef.current = value
      setConfirmClear(value)
    }

    useEffect(() => {
      mountedRef.current = true
      pageFollowupRefresh = () => {
        void refreshFollowupsNow()
      }
      void loadAll()
      void refreshFollowupsNow()
      const pageVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
      setFollowupWatcher(pageVisible())
      const onFocus = () => {
        bumpRefresh()
      }
      const onBlur = () => {
        autoOpenRef.current = null
      }
      const onOffline = () => {
        autoOpenRef.current = null
      }
      const onVisible = () => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') {
          setFollowupWatcher(true)
          bumpRefresh()
        } else {
          autoOpenRef.current = null
          setFollowupWatcher(false)
        }
      }
      const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
      const hasDocument = typeof document !== 'undefined' && typeof document.addEventListener === 'function'
      if (hasWindow) {
        window.addEventListener('focus', onFocus)
        window.addEventListener('blur', onBlur)
        window.addEventListener('offline', onOffline)
      }
      if (hasDocument) document.addEventListener('visibilitychange', onVisible)
      return () => {
        mountedRef.current = false
        pageFollowupRefresh = null
        setFollowupWatcher(false)
        autoOpenRef.current = null
        if (hasWindow) {
          window.removeEventListener('focus', onFocus)
          window.removeEventListener('blur', onBlur)
          window.removeEventListener('offline', onOffline)
        }
        if (hasDocument) document.removeEventListener('visibilitychange', onVisible)
      }
    }, [])

    useEffect(() => {
      if (notice === null) return undefined
      const captured = notice
      const timer = setTimeout(() => setNotice(current => (current === captured ? null : current)), 5000)
      return () => clearTimeout(timer)
    }, [notice])

    useEffect(() => {
      if (followupNotice === null) return undefined
      const captured = followupNotice
      const timer = setTimeout(() => setFollowupNotice(current => (current === captured ? null : current)), 9000)
      return () => clearTimeout(timer)
    }, [followupNotice])

    // Keep the follow-up store pointed at the same All / This workspace scope
    // as the scheduled list. Scope changes also drop any auto-open intent.
    useEffect(() => {
      setFollowupScope(effectiveScope)
    }, [scopeKey])

    useEffect(() => {
      autoOpenRef.current = null
    }, [scopeKey])

    // Navigation (changing the active main panel) invalidates the in-memory
    // intent before any late follow-up response could arrive.
    useEffect(() => {
      const info = services.layout?.panelInfo
      if (info === null || info === undefined || typeof info.subscribe !== 'function') return undefined
      const read = () => {
        try {
          return info.getSnapshot?.()?.activePanelId ?? null
        } catch {
          return null
        }
      }
      let last = read()
      if (last !== null && last !== PANEL_ID) autoOpenRef.current = null
      const unsubscribe = info.subscribe(() => {
        const next = read()
        if (next !== last) {
          last = next
          autoOpenRef.current = null
        }
      })
      return typeof unsubscribe === 'function' ? unsubscribe : undefined
    }, [servicesVersion])

    // Detect newly accepted follow-ups (ready notice), and consume the one
    // in-memory auto-open intent only when every guard holds at that moment.
    useEffect(() => {
      const rows = followupState.items
      if (!transitionsInitializedRef.current) {
        if (!followupState.loaded) return
        const baseline = new Map()
        for (const row of rows) {
          if (row !== null && row !== undefined && typeof row.id === 'string') baseline.set(row.id, row.status)
        }
        prevStatusRef.current = baseline
        transitionsInitializedRef.current = true
        if (followupState.error !== null) autoOpenRef.current = null
        return
      }
      const statuses = prevStatusRef.current instanceof Map ? prevStatusRef.current : new Map()
      prevStatusRef.current = statuses
      const newlyStarted = []
      for (const row of rows) {
        if (row === null || row === undefined || typeof row.id !== 'string') continue
        const previous = statuses.get(row.id)
        if (row.status === 'started' && previous !== undefined && previous !== 'started') newlyStarted.push(row)
        statuses.set(row.id, row.status)
      }
      if (followupState.error !== null) autoOpenRef.current = null
      const intent = autoOpenRef.current
      if (intent !== null) {
        const row = rows.find(candidate => candidate !== null && candidate !== undefined && candidate.id === intent.id)
        if (row === undefined) {
          if (followupState.loaded && followupState.error === null) autoOpenRef.current = null
        } else if (row.status === 'cancelled' || row.status === 'failed') {
          autoOpenRef.current = null
        } else if (row.status === 'started') {
          // Consume first: no late response or second tick may reuse the intent.
          autoOpenRef.current = null
          const focused = typeof document !== 'undefined' && typeof document.hasFocus === 'function'
            ? document.hasFocus() === true
            : false
          const visible = typeof document !== 'undefined' && document.visibilityState === 'visible'
          const decision = autoOpenDecision({
            intent,
            row,
            unchangedScope: intent.scopeKey === scopeRef.current,
            focused,
            visible,
            activePanelId: layoutActivePanelId(),
            hasDialog: dialogOpenRef.current === true || editingRef.current !== null || confirmClearRef.current === true,
            hasDraft: false,
            activeInput: isEditableElement(typeof document === 'undefined' ? null : document.activeElement),
            pendingAction: (pendingActionsRef.current ?? 0) > 0,
            canNavigate: typeof services.uiWorkspace?.openSession === 'function',
          })
          if (decision.open) {
            let opened = false
            try {
              services.uiWorkspace.openSession(decision.sessionId)
              opened = true
            } catch {
              opened = false
            }
            if (opened) suppressReadyIdRef.current = row.id
          }
        }
      }
      let noticeRow = null
      for (const row of newlyStarted) {
        if (row.id === suppressReadyIdRef.current) continue
        if (typeof row.newSessionId !== 'string' || row.newSessionId.length === 0) continue
        if (noticeRow === null) {
          noticeRow = row
        } else {
          const first = sourceTimestamp(row.promptAcceptedAt ?? row.updatedAt ?? row.createdAt)
          const second = sourceTimestamp(noticeRow.promptAcceptedAt ?? noticeRow.updatedAt ?? noticeRow.createdAt)
          if (first >= second) noticeRow = row
        }
      }
      suppressReadyIdRef.current = null
      if (noticeRow !== null) setReadyNotice({ id: noticeRow.id, sessionId: noticeRow.newSessionId })
    }, [followupVersion, servicesVersion])

    // Resolve "This workspace" from the last open conversation. Without a
    // mapping the control stays hidden and the list stays on All.
    useEffect(() => {
      let cancelled = false
      const apply = (targets) => {
        if (cancelled) return
        const filter = resolveWorkspaceFilter(targets, lastOpenSessionId)
        setWorkspaceFilter(filter)
        if (filter === null) {
          setScope('all')
          setListScope({ kind: 'all' })
          setFollowupScope({ kind: 'all' })
        }
      }
      if (targetCache.value !== null) apply(targetCache.value)
      else loadTargets().then(apply, () => apply(null))
      return () => {
        cancelled = true
      }
    }, [])

    // Repeating messages belong to the Automation service; the tab mirrors the
    // Host answer after every refresh and never edits one.
    useEffect(() => {
      let cancelled = false
      requestJson(API + '/repeating', { method: 'GET' }).then((value) => {
        if (!cancelled) setRepeating(value === undefined ? null : value)
      }, () => {
        if (!cancelled) setRepeating(null)
      })
      return () => {
        cancelled = true
      }
    }, [refresh])

    const act = (record, path, noticeKey) => {
      dropAutoOpen()
      beginPendingAction()
      setBusyId(record.id)
      postJson(API + '/' + path, { id: record.id }).then(() => {
        if (path === 'cancel') clearToast()
        bumpRefresh()
        if (noticeKey !== undefined) setNotice(t(noticeKey))
      }, (error) => {
        setNotice(errorText(t, error))
      }).then(() => {
        setBusyId(null)
        setConfirmId(null)
        endPendingAction()
      })
    }

    /**
     * Clear every finished entry from the list.
     *
     * The confirm dialog guards it and the Host deletes only settled records, so
     * a waiting, failed or repeat message can never be lost here. The notice
     * reports how many entries actually left, which is the Host's answer rather
     * than a guess made from the rows this tab happens to show.
     */
    const clearHistory = () => {
      dropAutoOpen()
      beginPendingAction()
      setClearing(true)
      postJson(clearHistoryUrl(allScope, true), {}).then((value) => {
        const removed = Number.isFinite(value?.removed) && value.removed > 0 ? Math.trunc(value.removed) : 0
        const followupsRemoved = Number.isFinite(value?.followupsRemoved) && value.followupsRemoved > 0
          ? Math.trunc(value.followupsRemoved)
          : 0
        const rawFailed = value?.followupsFailed
        const followupsFailed = Array.isArray(rawFailed)
          ? rawFailed.length
          : (Number.isFinite(rawFailed) && rawFailed > 0 ? Math.trunc(rawFailed) : 0)
        setSentOpen(false)
        if (followupsRemoved > 0) {
          setRecentOpen(false)
          setReadyNotice(null)
        }
        bumpRefresh()
        setNotice(clearHistoryNotice(t, removed, followupsRemoved, followupsFailed))
      }, (error) => {
        // A 404 here means the page is newer than the Host half that is running:
        // the bundle is served from disk on a refresh, but the routes are only
        // registered at boot, so the fix is a real restart, not a retry.
        const message = typeof error?.message === 'string' ? error.message : ''
        setNotice(message.includes('404') ? t('panel.clearHistoryUnavailable') : errorText(t, error))
      }).then(() => {
        setClearing(false)
        setConfirmClearTracked(false)
        endPendingAction()
      })
    }

    const openEditor = (record, element) => {
      dropAutoOpen()
      let opener = element === undefined ? null : element
      if (opener === null && typeof document !== 'undefined' && document.activeElement !== null) {
        const card = document.activeElement.closest === undefined ? null : document.activeElement.closest('.dsm-card')
        if (card !== null && card !== undefined) opener = card
      }
      setEditingTracked({ id: record.id, opener })
    }

    const closeEditor = () => {
      setEditingTracked(null)
      bumpRefresh()
    }

    const copySessionFeedback = (sessionId) => {
      void copyTextToClipboard(sessionId).then((ok) => {
        if (!mountedRef.current) return
        setFollowupNotice({ type: 'text', text: t(ok ? 'followups.copied' : 'followups.copyFailed') })
      })
    }

    const openKnownSession = (sessionId) => {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      dropAutoOpen()
      if (typeof services.uiWorkspace?.openSession === 'function') {
        try {
          services.uiWorkspace.openSession(sessionId)
          return
        } catch {
          // fall through to the copy affordance
        }
      }
      copySessionFeedback(sessionId)
    }

    const openFollowupDialog = () => {
      dropAutoOpen()
      setCancelConfirmId(null)
      setEditingFollowup(null)
      setDialogOpenTracked(true)
    }

    const closeFollowupDialog = () => {
      setDialogOpenTracked(false)
    }

    const openFollowupEdit = (row) => {
      if (row === null || row === undefined || typeof row.id !== 'string' || row.status !== 'waiting') return
      dropAutoOpen()
      setCancelConfirmId(null)
      setFollowupNotice(null)
      setDialogOpenTracked(false)
      setEditingFollowup(row)
    }

    const closeFollowupEdit = () => {
      setEditingFollowup(null)
    }

    const handleFollowupUpdated = (row) => {
      setEditingFollowup(null)
      if (row !== null && row !== undefined && typeof row.id === 'string') upsertFollowup(row)
      setFollowupNotice({ type: 'text', text: t('followups.noticeUpdated') })
      refreshFollowupsNow()
    }

    const handleFollowupEditConflict = (current) => {
      if (current !== null && current !== undefined && typeof current.id === 'string') upsertFollowup(current)
      if (current !== null && current !== undefined && current.status === 'waiting') return
      setEditingFollowup(null)
      setFollowupNotice({ type: 'text', text: t('followups.noticeEditEnded') })
      refreshFollowupsNow()
    }

    const handleFollowupCreated = (row, info) => {
      setDialogOpenTracked(false)
      const currentScope = scopeRef.current
      const targetWorkspaceId = typeof row?.targetWorkspaceId === 'string' ? row.targetWorkspaceId : ''
      if (row === null || row === undefined || typeof row.id !== 'string') {
        autoOpenRef.current = null
        setFollowupNotice({ type: 'text', text: t('followups.noticeQueued') })
        refreshFollowupsNow()
        return
      }
      const inScope = row !== null && row !== undefined && typeof row.id === 'string'
        && (currentScope === 'all' || currentScope === 'workspace:' + targetWorkspaceId)
      if (inScope) {
        upsertFollowup(row)
        const visible = typeof document !== 'undefined' && document.visibilityState === 'visible'
        const focused = typeof document !== 'undefined' && typeof document.hasFocus === 'function'
          ? document.hasFocus() === true
          : false
        const canArm = visible && focused && layoutActivePanelId() === PANEL_ID
          && typeof services.uiWorkspace?.openSession === 'function'
        autoOpenRef.current = canArm ? { id: row.id, scopeKey: currentScope } : null
        setFollowupNotice({ type: 'queued', text: t('followups.noticeQueued'), armed: canArm })
      } else {
        autoOpenRef.current = null
        const rowTitle = typeof row?.targetWorkspaceTitle === 'string' ? row.targetWorkspaceTitle.trim() : ''
        const infoTitle = typeof info?.workspaceTitle === 'string' ? info.workspaceTitle.trim() : ''
        const rowPath = typeof row?.targetWorkspacePath === 'string' ? row.targetWorkspacePath.trim() : ''
        const workspaceName = rowTitle.length > 0
          ? rowTitle
          : (infoTitle.length > 0 ? infoTitle : (rowPath.length > 0 ? rowPath : t('followups.unknownWorkspace')))
        setFollowupNotice({ type: 'hidden', workspace: workspaceName })
      }
      refreshFollowupsNow()
    }

    const actFollowup = (row, action) => {
      if (row === null || row === undefined || typeof row.id !== 'string') return
      if (followupBusyRef.current === true) return
      dropAutoOpen()
      followupBusyRef.current = true
      beginPendingAction()
      setFollowupBusyId(row.id)
      setCancelConfirmId(null)
      setFollowupNotice(null)
      postJson(followupActionUrl(action), { id: row.id, updatedAt: row.updatedAt }).then((value) => {
        if (!mountedRef.current) return
        const next = value?.followup
        if (next !== null && next !== undefined && typeof next === 'object') {
          upsertFollowup(next)
          if (action === 'cancel') {
            setFollowupNotice({
              type: 'text',
              text: next.status === 'cancelled' ? t('followups.noticeCancelled') : t('followups.noticeChanged'),
            })
          } else if (action === 'dismiss') {
            setFollowupNotice({ type: 'text', text: t('followups.noticeDismissed') })
          } else if (action === 'retry') {
            setFollowupNotice({ type: 'text', text: t('followups.noticeRetried') })
          }
        } else if (action === 'dismiss') {
          removeFollowup(row.id)
          setFollowupNotice({ type: 'text', text: t('followups.noticeDismissed') })
        }
        refreshFollowupsNow()
      }, (error) => {
        if (!mountedRef.current) return
        const current = error?.current
        if (current !== null && current !== undefined && typeof current === 'object') {
          upsertFollowup(current)
          setFollowupNotice({ type: 'text', text: t('followups.noticeChanged') })
        } else {
          setFollowupNotice({ type: 'text', text: followupErrorText(t, error) })
        }
        refreshFollowupsNow()
      }).then(() => {
        followupBusyRef.current = false
        endPendingAction()
        if (!mountedRef.current) return
        setFollowupBusyId(null)
        setCancelConfirmId(null)
      })
    }

    const renderFollowupCard = (row) => h(FollowupCard, {
      key: row.id,
      t,
      row,
      busy: followupBusyId !== null,
      confirming: cancelConfirmId === row.id && row.status === 'waiting',
      canNavigate: typeof services.uiWorkspace?.openSession === 'function',
      onOpenSource: (target) => {
        dropAutoOpen()
        openKnownSession(target?.sourceSessionId)
      },
      onEdit: (target) => openFollowupEdit(target),
      onAskCancel: (target) => {
        dropAutoOpen()
        setCancelConfirmId(target.id)
      },
      onKeepWaiting: () => setCancelConfirmId(null),
      onCancel: (target) => actFollowup(target, 'cancel'),
      onRetry: (target) => actFollowup(target, 'retry'),
      onReview: (target) => {
        dropAutoOpen()
        const targetId = reviewTargetId(target)
        if (targetId !== null) openKnownSession(targetId)
        else setFollowupNotice({ type: 'text', text: t('followups.noSessionToOpen') })
      },
      onDismiss: (target) => actFollowup(target, 'dismiss'),
      onOpenSession: (target) => {
        dropAutoOpen()
        openKnownSession(target?.newSessionId)
      },
    })

    const renderCard = (model) => h(RecordCard, {
      key: model.id,
      t,
      model,
      busy: busyId === model.id,
      confirming: confirmId === model.id,
      onOpen: openEditor,
      onSendNow: (record) => act(record, 'send-now'),
      onRetry: (record) => act(record, 'retry'),
      onEdit: (record) => openEditor(record, null),
      onAskDelete: (record) => setConfirmId(record.id),
      onDelete: (record) => act(record, 'cancel', 'panel.noticeDeleted'),
      onDeleteDismiss: () => setConfirmId(null),
      onContinueMore: (record) => act(record, 'continue-more', 'panel.noticeContinueMore'),
      onStopAuto: (record) => act(record, 'auto-stop', 'panel.noticeAutoStopped'),
    })

    const renderGroup = (group) => {
      if (group.kind === 'sent') {
        return h('section', { key: 'sent', className: 'dsm-group' },
          h('button', {
            type: 'button',
            className: 'dsm-group-head dsm-group-toggle',
            'aria-expanded': sentOpen,
            onClick: () => setSentOpen(current => !current),
          },
            h('span', { className: 'dsm-group-caret', 'aria-hidden': 'true' }, sentOpen ? '\u25BE' : '\u25B8'),
            h('span', null, t('panel.accepted') + ' (' + String(group.rows.length) + ')')),
          sentOpen ? h('div', { className: 'dsm-cards' }, group.rows.map(renderCard)) : null)
      }
      return h('section', {
        key: group.kind === 'autoContinue' ? 'autoContinue' : String(group.date ?? group.heading.text),
        className: 'dsm-group',
      },
        h('h2', { className: 'dsm-group-head' }, headingText(t, group.heading)),
        h('div', { className: 'dsm-cards' }, group.rows.map(renderCard)))
    }

    const chooseScope = (next) => {
      dropAutoOpen()
      setScope(next)
      const nextScope = next === 'workspace' && workspaceFilter !== null
        ? { kind: 'workspace', workspaceId: workspaceFilter.workspaceId }
        : { kind: 'all' }
      setListScope(nextScope)
      setFollowupScope(nextScope)
      setReadyNotice(null)
      setFollowupNotice(null)
      setCancelConfirmId(null)
    }

    const now = Date.now()
    const groups = buildGroups(items, now, zone, locale, null)
    // Finished entries are the only thing Clear history touches, so the button
    // appears exactly when there is something to clear — including entries the
    // 24 h window keeps off the list, which the Host counts for us.
    const finishedCount = Number.isFinite(allState.finished) && allState.finished > 0
      ? allState.finished
      : core.historyTargets(items).length
    const repeatingModel = repeatingView(repeating)
    const count = countText(core.countPending(items))
    const firstLoad = !allState.loaded
    const failure = allState.error
    const followupItems = filterFollowupsByScope(followupState.items, effectiveScope)
    const activeFollowups = followupItems.filter(row => row !== null && row !== undefined
      && (row.status === 'waiting' || row.status === 'firing' || row.status === 'failed'))
    const recentFollowups = followupItems.filter(row => row !== null && row !== undefined
      && (row.status === 'started' || row.status === 'cancelled'))
    const followupPending = Math.max(
      Number.isFinite(followupState.pending) ? Math.trunc(followupState.pending) : 0,
      countFollowupPending(followupItems),
    )
    const followupClearable = Math.max(
      Number.isFinite(followupState.clearable) ? Math.trunc(followupState.clearable) : 0,
      countFollowupClearable(followupItems),
    )
    const countLabel = t(count.key, count.params)
      + (followupPending > 0
        ? ' \u00B7 ' + t(followupPending === 1 ? 'panel.followupOne' : 'panel.followupMany', { count: followupPending })
        : '')
    const canNavigate = typeof services.uiWorkspace?.openSession === 'function'
    let latestStarted = null
    for (const row of recentFollowups) {
      if (row.status !== 'started' || typeof row.newSessionId !== 'string' || row.newSessionId.length === 0) continue
      if (latestStarted === null) {
        latestStarted = row
        continue
      }
      const first = sourceTimestamp(row.promptAcceptedAt ?? row.updatedAt ?? row.createdAt)
      const second = sourceTimestamp(latestStarted.promptAcceptedAt ?? latestStarted.updatedAt ?? latestStarted.createdAt)
      if (first >= second) latestStarted = row
    }
    const showClear = finishedCount > 0 || followupClearable > 0
    const empty = !firstLoad && failure === null
      && items.length === 0
      && activeFollowups.length === 0
      && recentFollowups.length === 0
      && !repeatingModel.show
      && followupState.loaded
      && followupState.error === null

    const openReadyNotice = () => {
      if (readyNotice === null || typeof readyNotice.sessionId !== 'string') return
      dropAutoOpen()
      const sessionId = readyNotice.sessionId
      if (typeof services.uiWorkspace?.openSession === 'function') {
        try {
          services.uiWorkspace.openSession(sessionId)
          setReadyNotice(null)
          return
        } catch {
          // fall through to copy
        }
      }
      copySessionFeedback(sessionId)
    }

    const followupNoticeNode = followupNotice === null
      ? null
      : followupNotice.type === 'hidden'
        ? h('div', { className: 'dsm-page-notice dsm-fu-hidden-notice' },
          h('span', { role: 'status' }, t('followups.noticeQueuedHidden', { workspace: followupNotice.workspace })),
          h('span', { 'aria-hidden': 'true' }, ' \u00B7 '),
          h('button', {
            type: 'button',
            className: 'dsm-link dsm-fu-viewall',
            onClick: () => {
              setFollowupNotice(null)
              setReadyNotice(null)
              chooseScope('all')
            },
          }, t('followups.viewAll')))
        : h('p', { className: 'dsm-page-notice', role: 'status' },
          followupNotice.type === 'queued'
            ? followupNotice.text + (followupNotice.armed === true ? ' ' + t('followups.noticeQueuedArmed') : '')
            : followupNotice.text)

    return h('div', { className: 'dsm-page' },
      h('div', { className: 'dsm-page-inner' },
        h('header', { className: 'dsm-page-head' },
          h('div', { className: 'dsm-page-head-row' },
            h('div', { className: 'dsm-page-heading' },
              h('h1', { className: 'dsm-page-title' }, t('panel.title')),
              h('p', { className: 'dsm-page-count' }, countLabel)),
            h('div', { className: 'dsm-page-tools' },
              h('button', {
                type: 'button',
                className: 'dsm-btn dsm-btn-primary dsm-fu-new',
                onClick: openFollowupDialog,
              }, t('followups.queueNew')),
              showClear
                ? h('button', {
                  type: 'button',
                  className: 'dsm-page-clear',
                  disabled: clearing,
                  title: t('panel.clearHistory'),
                  onClick: () => setConfirmClearTracked(true),
                }, t('panel.clearHistory'))
                : null,
              workspaceFilter === null
                ? null
                : h('div', { className: 'dsm-scope', role: 'group', 'aria-label': t('panel.scope') },
                  h('button', {
                    type: 'button',
                    className: 'dsm-scope-btn' + (scope === 'all' ? ' dsm-scope-on' : ''),
                    'aria-pressed': scope === 'all',
                    onClick: () => chooseScope('all'),
                  }, t('panel.scopeAll')),
                  h('button', {
                    type: 'button',
                    className: 'dsm-scope-btn' + (scope === 'workspace' ? ' dsm-scope-on' : ''),
                    'aria-pressed': scope === 'workspace',
                    title: workspaceFilter.workspaceTitle,
                    onClick: () => chooseScope('workspace'),
                  }, t('panel.scopeWorkspace'))))),
          notice !== null ? h('p', { className: 'dsm-page-notice', role: 'status' }, notice) : null,
          followupNoticeNode),
        failure !== null
          ? h('p', { className: 'dsm-error dsm-page-error', role: 'alert' },
            errorText(t, failure),
            ' ',
            h('button', { type: 'button', className: 'dsm-link', onClick: () => { void loadAll() } }, t('panel.retry')))
          : null,
        followupState.error !== null
          ? h('p', { className: 'dsm-error dsm-fu-list-error', role: 'alert' },
            followupErrorText(t, followupState.error),
            ' ',
            h('button', {
              type: 'button',
              className: 'dsm-link',
              onClick: () => { void refreshFollowupsNow() },
            }, t('followups.retryLoad')))
          : null,
        readyNotice !== null && typeof readyNotice.sessionId === 'string'
          ? h('div', { className: 'dsm-fu-ready' },
            h('span', null, t('followups.readyNotice') + ' \u00B7 '),
            h('button', {
              type: 'button',
              className: 'dsm-link dsm-fu-ready-open',
              onClick: openReadyNotice,
            }, canNavigate ? t('followups.open') : t('followups.copySessionId')),
            canNavigate
              ? null
              : h('code', { className: 'dsm-fu-sessionid' }, readyNotice.sessionId),
            h('button', {
              type: 'button',
              className: 'dsm-icon-btn dsm-fu-ready-dismiss',
              'aria-label': t('dialog.close'),
              title: t('dialog.close'),
              onClick: () => setReadyNotice(null),
            }, h(CloseIcon)))
          : null,
        activeFollowups.length > 0
          ? h('section', { className: 'dsm-group dsm-fu-section', 'aria-labelledby': followupHeadingId },
            h('h2', { id: followupHeadingId, className: 'dsm-group-head' },
              t('followups.section') + ' (' + String(activeFollowups.length) + ')'),
            h('div', { className: 'dsm-cards' }, ...activeFollowups.map(renderFollowupCard)))
          : null,
        recentFollowups.length > 0
          ? h('section', { className: 'dsm-group dsm-fu-recent' },
            h('div', { className: 'dsm-fu-recent-head' },
              h('button', {
                type: 'button',
                className: 'dsm-group-head dsm-group-toggle',
                'aria-expanded': recentOpen,
                onClick: () => setRecentOpen(current => !current),
              },
                h('span', { className: 'dsm-group-caret', 'aria-hidden': 'true' }, recentOpen ? '\u25BE' : '\u25B8'),
                h('span', null, t('followups.recentTitle') + ' (' + String(recentFollowups.length) + ')')),
              latestStarted === null
                ? null
                : h('button', {
                  type: 'button',
                  className: 'dsm-link dsm-fu-open-latest',
                  onClick: () => {
                    dropAutoOpen()
                    openKnownSession(latestStarted.newSessionId)
                  },
                }, canNavigate ? t('followups.openLatest') : t('followups.copySessionId'))),
            recentOpen
              ? h('div', { className: 'dsm-cards' }, ...recentFollowups.map(renderFollowupCard))
              : null)
          : null,
        firstLoad || (!followupState.loaded && followupState.error === null && items.length === 0 && !repeatingModel.show)
          ? h('div', { className: 'dsm-loading' },
            h('span', { className: 'dsm-spinner dsm-spinner-dark', 'aria-hidden': 'true' }),
            h('span', null, t('panel.loading')))
          : null,
        empty
          ? h('div', { className: 'dsm-empty' },
            h('span', { className: 'dsm-empty-icon', 'aria-hidden': 'true' }, h(ClockGlyph, { size: 40 })),
            h('p', { className: 'dsm-empty-title' }, t('panel.empty')),
            h('p', { className: 'dsm-empty-hint' }, t('panel.emptyHint')))
          : null,
        firstLoad ? null : groups.map(renderGroup),
        repeatingModel.show
          ? h('section', { className: 'dsm-group dsm-group-repeating' },
            h('div', { className: 'dsm-group-headrow' },
              h('h2', { className: 'dsm-group-head' }, t('panel.repeating') + ' (' + String(repeatingModel.items.length) + ')'),
              h('button', { type: 'button', className: 'dsm-link', onClick: openTasksPanel }, t('panel.openTasks'))),
            h('div', { className: 'dsm-repeating-list' }, repeatingModel.items.map(item => h('div', {
              key: item.id,
              className: 'dsm-repeating-row',
            },
              h('span', { className: 'dsm-repeating-title' }, item.title),
              item.rrule === null ? null : h('span', { className: 'dsm-repeating-rule' }, item.rrule)))))
          : null,
        editing !== null
          ? h(EditorSheet, {
            t,
            zone,
            locale,
            messageId: editing.id,
            opener: editing.opener,
            others: items,
            onNotice: (text) => setNotice(text),
            onClose: closeEditor,
          })
          : null,
        dialogOpen
          ? h(FollowupDialog, {
            t,
            zone,
            locale,
            onClose: closeFollowupDialog,
            onCreated: handleFollowupCreated,
          })
          : null,
        editingFollowup !== null
          ? h(FollowupDialog, {
            key: 'followup-edit-' + editingFollowup.id,
            t,
            zone,
            locale,
            editRow: editingFollowup,
            onClose: closeFollowupEdit,
            onUpdated: handleFollowupUpdated,
            onEditConflict: handleFollowupEditConflict,
          })
          : null,
        confirmClear
          ? h(ConfirmDialog, {
            t,
            title: t('panel.clearHistoryTitle'),
            body: t('panel.clearHistoryBody'),
            confirmLabel: t('panel.clearHistoryYes'),
            cancelLabel: t('panel.clearHistoryKeep'),
            busy: clearing,
            onConfirm: clearHistory,
            onCancel: () => {
              if (!clearing) setConfirmClearTracked(false)
            },
          })
          : null))
  }

  // ---------------------------------------------------------------- editor

  /** One attachment chip: thumbnail or file glyph, name, size, remove. */
  function AttachmentChip(props) {
    const { t, name, bytes, image, src, warning, onRemove } = props
    const label = typeof name === 'string' && name.length > 0 ? name : t('attachments.file', { count: 1 })
    const warn = typeof warning === 'string' && warning.length > 0
    return h('span', { className: 'dsm-attach' + (warn ? ' dsm-attach-failed' : '') },
      image === true && typeof src === 'string'
        ? h('img', { className: 'dsm-attach-thumb', src, alt: '', loading: 'lazy' })
        : h('span', { className: 'dsm-attach-icon', 'aria-hidden': 'true' }, h(FileGlyph)),
      h('span', { className: 'dsm-attach-body' },
        h('span', { className: 'dsm-attach-name', title: label }, label),
        h('span', { className: 'dsm-attach-size' }, warn ? warning : formatBytes(bytes))),
      h('button', {
        type: 'button',
        className: 'dsm-attach-remove',
        'aria-label': t('editor.remove'),
        title: t('editor.remove'),
        onClick: onRemove,
      }, h(CloseIcon)))
  }

  /** One in-flight (or failed) upload, with a progress ring. */
  function UploadChip(props) {
    const { t, item, onRemove, onRetry } = props
    const failed = item.state === 'failed'
    return h('span', { className: 'dsm-attach' + (failed ? ' dsm-attach-failed' : '') },
      h('span', {
        className: 'dsm-ring',
        style: { '--dsm-progress': String(Math.round((Number.isFinite(item.progress) ? item.progress : 0) * 100)) },
        'aria-hidden': 'true',
      }),
      h('span', { className: 'dsm-attach-body' },
        h('span', { className: 'dsm-attach-name' }, item.name),
        h('span', { className: 'dsm-attach-size' }, failed ? t('editor.uploadFailed') : t('editor.uploading'))),
      failed ? h('button', { type: 'button', className: 'dsm-link', onClick: onRetry }, t('panel.retry')) : null,
      h('button', {
        type: 'button',
        className: 'dsm-attach-remove',
        'aria-label': t('editor.remove'),
        title: t('editor.remove'),
        onClick: onRemove,
      }, h(CloseIcon)))
  }

  /** Destination popover: search, workspaces as headers, new conversation per workspace. */
  function TargetPicker(props) {
    const { t, targets, error, current, onPick, onClose } = props
    const [query, setQuery] = useState('')
    const searchRef = useRef(null)

    useEffect(() => {
      const node = searchRef.current
      if (node !== null && node !== undefined && typeof node.focus === 'function') node.focus()
    }, [])

    const groups = filterTargets(targets, query)
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }

    return h('div', {
      className: 'dsm-target-pop',
      role: 'dialog',
      'aria-label': t('editor.sendTo'),
      onKeyDown,
    },
      h('input', {
        ref: searchRef,
        className: 'dsm-input dsm-target-search',
        type: 'search',
        value: query,
        placeholder: t('editor.searchTargets'),
        'aria-label': t('editor.searchTargets'),
        onChange: (event) => setQuery(event.target.value),
      }),
      error !== null && error !== undefined ? h('p', { className: 'dsm-error' }, errorText(t, error)) : null,
      targets === null
        ? h('p', { className: 'dsm-hint' }, t('panel.loading'))
        : groups.length === 0
          ? h('p', { className: 'dsm-hint' }, t('editor.noResults'))
          : null,
      groups.map(group => h('div', { key: String(group.workspace.id ?? group.workspace.path), className: 'dsm-target-group' },
        h('div', { className: 'dsm-target-ws' },
          h('span', { className: 'dsm-target-ws-title' }, String(group.workspace.title ?? group.workspace.path ?? '')),
          h('button', {
            type: 'button',
            className: 'dsm-link',
            onClick: () => {
              const target = newConversationTarget(group.workspace)
              if (target !== null) onPick(target)
            },
          }, t('panel.newConversation'))),
        group.sessions.map(session => h('button', {
          key: session.id,
          type: 'button',
          className: 'dsm-target-row' + (targetKey(current) === 'session:' + String(session.id) ? ' dsm-target-on' : ''),
          onClick: () => onPick({ kind: 'session', sessionId: session.id }),
        },
          h('span', { className: 'dsm-target-row-label' }, String(session.label ?? session.title ?? session.id)),
          session.running === true ? h('span', { className: 'dsm-target-row-meta' }, t('dock.sending')) : null)),
        group.sessions.length === 0 ? h('p', { className: 'dsm-hint' }, t('editor.noSessions')) : null)))
  }

  /**
   * One blocking yes/no for a question with a destructive answer.
   *
   * The inline confirm strips this replaces were grey rows of 11.5 px text links
   * sitting in the middle of ordinary chrome: nothing drew the eye, the footer
   * jumped under the pointer as the row appeared, and a sheet scrolled to the top
   * could push the question out of view entirely. This is a real alertdialog —
   * scrim, warning mark, a title and a filled red answer button — stacked above
   * the sheet, with focus parked on the safe answer so Escape, or a stray Enter,
   * keeps the draft instead of discarding it.
   *
   * @param props - localized translator, title, body, both button labels, whether
   *   the question is mid-flight, and the two callbacks.
   */
  function ConfirmDialog(props) {
    const { t, title, body, confirmLabel, cancelLabel, busy, onConfirm, onCancel } = props
    const titleId = useId()
    const bodyId = useId()
    const panelRef = useRef(null)
    const safeRef = useRef(null)

    useEffect(() => {
      const opener = typeof document === 'undefined' ? null : document.activeElement
      const node = safeRef.current
      if (node !== null && node !== undefined && typeof node.focus === 'function') node.focus()
      return () => {
        // Discard closes the sheet at the same moment, so never pull focus back
        // onto a node that is already out of the document.
        if (opener !== null && opener !== undefined && typeof opener.focus === 'function' && opener.isConnected !== false) opener.focus()
      }
    }, [])

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCancel()
        return
      }
      if (event.key !== 'Tab') return
      const node = panelRef.current
      if (node === null || node === undefined) return
      const focusable = [...node.querySelectorAll('button:not([disabled])')]
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    const hasBody = typeof body === 'string' && body.length > 0
    return ReactDOM.createPortal(
      h('div', {
        className: 'dsm-confirm-backdrop',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) onCancel()
        },
      },
        h('div', {
          className: 'dsm-confirm-dialog',
          role: 'alertdialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'aria-describedby': hasBody ? bodyId : undefined,
          tabIndex: -1,
          ref: panelRef,
          onKeyDown,
        },
          h('span', { className: 'dsm-confirm-mark', 'aria-hidden': 'true' }, h(WarnGlyph)),
          h('h2', { id: titleId, className: 'dsm-confirm-title' }, title),
          hasBody ? h('p', { id: bodyId, className: 'dsm-confirm-body' }, body) : null,
          h('div', { className: 'dsm-confirm-actions' },
            h('button', {
              type: 'button',
              className: 'dsm-btn-ghost',
              ref: safeRef,
              disabled: busy,
              onClick: onCancel,
            }, cancelLabel),
            h('button', {
              type: 'button',
              className: 'dsm-btn dsm-btn-danger',
              disabled: busy,
              onClick: onConfirm,
            }, confirmLabel)))),
      document.body)
  }

  /**
   * The editor: time, message, attachments and destination for one record.
   *
   * It loads the record from `/get` (so a stale list row cannot be saved over a
   * newer edit), sends only changed fields, and keeps the user's text when the
   * Host answers `conflict`.
   */
  function EditorSheet(props) {
    const { t, zone, locale, messageId, opener, onClose, onNotice, others } = props
    const titleId = useId()
    const panelRef = useRef(null)
    const textRef = useRef(null)
    const dirtyRef = useRef(false)
    const [record, setRecord] = useState(null)
    const [draft, setDraft] = useState(null)
    const [failure, setFailure] = useState(null)
    const [conflict, setConflict] = useState(false)
    const [saving, setSaving] = useState(false)
    const [deleting, setDeleting] = useState(false)
    const [confirmDelete, setConfirmDelete] = useState(false)
    const [confirmDiscard, setConfirmDiscard] = useState(false)
    const [uploads, setUploads] = useState([])
    const [imageLimitHit, setImageLimitHit] = useState(false)
    const [dropping, setDropping] = useState(false)
    const [targets, setTargets] = useState(targetCache.value)
    const [targetsFailure, setTargetsFailure] = useState(targetCache.error)
    const [pickerOpen, setPickerOpen] = useState(false)

    const targetSessionId = draft !== null && draft.target !== null && draft.target !== undefined && draft.target.kind === 'session'
      ? draft.target.sessionId
      : undefined
    const modelName = useSessionModelName(targetSessionId)

    useEffect(() => {
      let cancelled = false
      requestJson(API + '/get?id=' + encodeURIComponent(messageId), { method: 'GET' }).then((value) => {
        if (cancelled) return
        const loaded = value?.message === undefined ? null : value.message
        setRecord(loaded)
        setDraft(loaded === null ? null : draftOf(loaded, zone))
      }, (error) => {
        if (cancelled) return
        setFailure(error)
      })
      return () => {
        cancelled = true
      }
    }, [messageId, zone])

    useEffect(() => {
      let cancelled = false
      loadTargets().then((value) => {
        if (!cancelled) setTargets(value)
      }, (error) => {
        if (!cancelled) setTargetsFailure(error)
      })
      return () => {
        cancelled = true
      }
    }, [])

    useEffect(() => {
      const node = panelRef.current
      if (node !== null && node !== undefined && typeof node.focus === 'function') node.focus()
      return () => {
        if (opener !== null && opener !== undefined && typeof opener.focus === 'function') opener.focus()
      }
    }, [opener])

    const textValue = draft === null ? '' : draft.text
    useEffect(() => {
      const node = textRef.current
      if (node === null || node === undefined) return
      node.style.height = 'auto'
      const limit = typeof window === 'undefined' ? 320 : Math.round(window.innerHeight * 0.5)
      node.style.height = String(Math.min(node.scrollHeight, limit)) + 'px'
    }, [textValue, draft === null])

    const update = (patch) => setDraft(current => (current === null ? current : { ...current, ...patch }))

    const merged = record !== null && draft !== null
      ? pendingAttachments(record, draft)
      : { images: [], files: [], addedImages: [], addedFiles: [], total: 0 }
    const uploading = uploads.some(item => item.state === 'uploading')
    const changes = record !== null && draft !== null ? buildUpdate(record, draftPayload(draft, zone)) : null
    const dirty = changes !== null || uploads.length > 0
    dirtyRef.current = dirty
    const contentEmpty = draft !== null && draft.text.trim().length === 0 && merged.total === 0
    const busy = saving || deleting
    const resolved = draft === null ? { ok: false } : resolveSelection(draft.selection, zone)
    const dueInstant = resolved.ok === true ? resolved.instantMs : Number.NaN
    const tooSoon = !Number.isFinite(dueInstant) || dueInstant < Date.now() + core.MIN_LEAD_MS
    // A record already past its instant (a failed one, say) stays editable; only
    // a time the user changed has to be at least 30 seconds ahead.
    const dueChanged = record !== null && resolved.ok === true && resolved.iso !== record.dueAt
    const timeBlocked = dueChanged && tooSoon
    const summaryInstant = Number.isFinite(dueInstant) ? dueInstant : Date.parse(record === null ? '' : record.dueAt)
    const peak = core.deepSeekPeakNotice({
      instantMs: Number.isFinite(summaryInstant) ? summaryInstant : null,
      modelName,
      timeZone: zone,
    })
    // An editor that is still loading its record has no instant yet. Formatting
    // one would throw inside the render and blank the whole tab, so the summary
    // line stays empty until a real instant exists.
    const summaryTime = Number.isFinite(summaryInstant) ? summaryInstant : null
    const summary = timeBlocked
      ? t('dialog.pastWarning')
      : summaryTime === null
        ? ''
        : t('dialog.summary', {
          time: core.describeDue(summaryTime, locale, zone),
          zone: core.describeZone(summaryTime, locale, zone),
        })
    const quickPicks = listQuickPicks(t, zone, Date.now())
    const destination = destinationOf(
      { target: draft === null ? null : draft.target, targetLabel: record === null ? undefined : record.targetLabel, sessionId: targetSessionId },
      sessionIndexOf(targets),
    )
    // An edit can move both the destination and the time, so the warning follows
    // the draft. It never blocks saving: a second message simply queues.
    const conflicts = core.sameConversationConflict(
      {
        id: record === null ? undefined : record.id,
        target: draft === null ? null : draft.target,
        dueAt: Number.isFinite(dueInstant)
          ? new Date(dueInstant).toISOString()
          : record === null ? null : record.dueAt,
      },
      others,
    )

    const requestClose = () => {
      if (busy) return
      if (dirtyRef.current) {
        setConfirmDiscard(true)
        return
      }
      onClose()
    }

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (confirmDiscard) {
          setConfirmDiscard(false)
          return
        }
        requestClose()
        return
      }
      if (event.key !== 'Tab') return
      const node = panelRef.current
      if (node === null || node === undefined) return
      const focusable = [...node.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    const startUpload = (file) => {
      const localId = nextLocalId()
      setUploads(current => [...current, {
        localId,
        name: typeof file?.name === 'string' ? file.name : '',
        bytes: Number.isFinite(file?.size) ? file.size : 0,
        progress: 0,
        state: 'uploading',
        file,
      }])
      return uploadFile(file, (fraction) => {
        setUploads(current => current.map(item => item.localId === localId ? { ...item, progress: fraction } : item))
      }).then((value) => {
        setUploads(current => current.filter(item => item.localId !== localId))
        if (typeof value?.fileId === 'string' && value.fileId.length > 0) {
          setDraft(current => current === null ? current : {
            ...current,
            addedFiles: [...current.addedFiles, {
              fileId: value.fileId,
              name: typeof value.name === 'string' ? value.name : '',
              bytes: Number.isFinite(value.bytes) ? value.bytes : 0,
            }],
          })
        }
      }, () => {
        setUploads(current => current.map(item => item.localId === localId ? { ...item, state: 'failed' } : item))
      })
    }

    const acceptFiles = async (fileList) => {
      const files = [...(fileList ?? [])]
      let images = merged.images.length + merged.addedImages.length
      for (const file of files) {
        if (file === null || file === undefined) continue
        const isImage = typeof file.type === 'string' && file.type.startsWith('image/')
        if (!isImage) {
          void startUpload(file)
          continue
        }
        if (images >= core.MAX_IMAGES) {
          setImageLimitHit(true)
          continue
        }
        let dataUrl = null
        try {
          dataUrl = await readAsDataUrl(file)
        } catch {
          dataUrl = null
        }
        if (typeof dataUrl !== 'string') continue
        const comma = dataUrl.indexOf(',')
        if (comma < 0) continue
        images += 1
        setDraft(current => current === null ? current : {
          ...current,
          addedImages: [...current.addedImages, {
            localId: nextLocalId(),
            mediaType: typeof file.type === 'string' && file.type.length > 0 ? file.type : 'image/png',
            data: dataUrl.slice(comma + 1),
            preview: dataUrl,
            name: typeof file.name === 'string' ? file.name : '',
            bytes: Number.isFinite(file.size) ? file.size : 0,
          }],
        })
      }
    }

    const save = () => {
      if (record === null || draft === null || saving || deleting) return
      const payload = buildUpdate(record, draftPayload(draft, zone))
      if (payload === null) {
        onClose()
        return
      }
      setSaving(true)
      setFailure(null)
      postJson(API + '/update', payload).then(() => {
        onNotice(t('editor.saved'))
        onClose()
      }, (error) => {
        if (error?.code === 'conflict') {
          requestJson(API + '/get?id=' + encodeURIComponent(record.id), { method: 'GET' }).then((value) => {
            if (value?.message !== undefined && value.message !== null) setRecord(value.message)
            setConflict(true)
            setSaving(false)
          }, () => {
            setConflict(true)
            setSaving(false)
          })
          return
        }
        if (error?.code === 'not-pending') {
          onNotice(t('editor.notPending'))
          onClose()
          return
        }
        setSaving(false)
        setFailure(error)
      })
    }

    const remove = () => {
      if (record === null || deleting) return
      setDeleting(true)
      postJson(API + '/cancel', { id: record.id }).then(() => {
        clearToast()
        onNotice(t('panel.noticeDeleted'))
        onClose()
      }, (error) => {
        setDeleting(false)
        setFailure(error)
      })
    }

    const removeExisting = (attachmentId) => update({ removeIds: [...(draft === null ? [] : draft.removeIds), attachmentId] })
    const removeAddedImage = (localId) => setDraft(current => current === null ? current : {
      ...current,
      addedImages: current.addedImages.filter(image => image.localId !== localId),
    })
    const removeAddedFile = (fileId) => setDraft(current => current === null ? current : {
      ...current,
      addedFiles: current.addedFiles.filter(file => file.fileId !== fileId),
    })
    const dropUpload = (localId) => setUploads(current => current.filter(item => item.localId !== localId))

    const chipCount = merged.images.length + merged.files.length + merged.addedImages.length + merged.addedFiles.length + uploads.length

    return ReactDOM.createPortal(
      h('div', {
        className: 'dsm-backdrop dsm-sheet-backdrop',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) requestClose()
        },
      },
        h('div', {
          className: 'dsm-sheet' + (dropping ? ' dsm-sheet-drop' : ''),
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          tabIndex: -1,
          ref: panelRef,
          onKeyDown,
          onDragOver: (event) => {
            event.preventDefault()
            setDropping(true)
          },
          onDragLeave: () => setDropping(false),
          onDrop: (event) => {
            event.preventDefault()
            setDropping(false)
            const files = [...(event.dataTransfer?.files ?? [])]
            if (files.length > 0) void acceptFiles(files)
          },
          onPaste: (event) => {
            const files = [...(event.clipboardData?.files ?? [])]
            if (files.length > 0) {
              event.preventDefault()
              void acceptFiles(files)
            }
          },
        },
          h('header', { className: 'dsm-sheet-head' },
            h('h2', { id: titleId, className: 'dsm-sheet-title' }, t('editor.title')),
            h('button', { type: 'button', className: 'dsm-icon-btn', 'aria-label': t('dialog.close'), onClick: requestClose }, h(CloseIcon))),
          failure !== null ? h('p', { className: 'dsm-error', role: 'alert' }, errorText(t, failure)) : null,
          conflict ? h('p', { className: 'dsm-conflict', role: 'alert' }, t('editor.conflict')) : null,
          record === null && failure === null
            ? h('div', { className: 'dsm-loading' },
              h('span', { className: 'dsm-spinner dsm-spinner-dark', 'aria-hidden': 'true' }),
              h('span', null, t('editor.loading')))
            : null,
          record !== null && draft !== null
            ? h(React.Fragment, null,
              h('section', { className: 'dsm-editor-section' },
                h('h3', { className: 'dsm-editor-label' }, t('editor.when')),
                h('div', { className: 'dsm-quick' }, quickPicks.map(pick => h('button', {
                  key: pick.id,
                  type: 'button',
                  className: 'dsm-chip',
                  disabled: busy,
                  onClick: () => update({ selection: pick.selection }),
                }, t(pick.label)))),
                h('div', { className: 'dsm-fields' },
                  h('label', { className: 'dsm-field dsm-field-date' },
                    h('span', { className: 'dsm-label' }, t('dialog.date')),
                    h('input', {
                      className: 'dsm-input',
                      type: 'date',
                      value: draft.selection.date,
                      min: core.localParts(Date.now(), zone).date,
                      disabled: busy,
                      onChange: (event) => {
                        const value = event.target.value
                        if (typeof value === 'string' && value.length === 10) {
                          update({ selection: { ...draft.selection, date: value } })
                        }
                      },
                    })),
                  h('label', { className: 'dsm-field' },
                    h('span', { className: 'dsm-label' }, t('dialog.hour')),
                    h('select', {
                      className: 'dsm-select',
                      value: String(draft.selection.hour12),
                      disabled: busy,
                      onChange: (event) => update({ selection: { ...draft.selection, hour12: Number(event.target.value) } }),
                    }, HOURS.map(hour => h('option', { key: hour, value: String(hour) }, String(hour))))),
                  h('label', { className: 'dsm-field' },
                    h('span', { className: 'dsm-label' }, t('dialog.minute')),
                    h('select', {
                      className: 'dsm-select',
                      value: String(draft.selection.minute),
                      disabled: busy,
                      onChange: (event) => update({ selection: { ...draft.selection, minute: Number(event.target.value) } }),
                    }, MINUTE_STEPS.map(minute => h('option', { key: minute, value: String(minute) }, core.pad2(minute))))),
                  h('div', { className: 'dsm-field dsm-field-meridiem', role: 'group', 'aria-label': t('dialog.meridiem') },
                    ['AM', 'PM'].map(meridiem => h('button', {
                      key: meridiem,
                      type: 'button',
                      className: 'dsm-seg' + (draft.selection.meridiem === meridiem ? ' dsm-seg-on' : ''),
                      'aria-pressed': draft.selection.meridiem === meridiem,
                      disabled: busy,
                      onClick: () => update({ selection: { ...draft.selection, meridiem } }),
                    }, meridiem)))),
                summary.length === 0
                  ? null
                  : h('p', { className: 'dsm-summary' + (timeBlocked ? ' dsm-summary-bad' : ''), role: 'status' }, summary),
                peak === null
                  ? null
                  : h('p', { className: 'dsm-peak' }, h(PeakIcon), h('span', null, t('dialog.peakHint', { windows: peak.windows })))),
              h('section', { className: 'dsm-editor-section' },
                h('h3', { className: 'dsm-editor-label' }, t('editor.message')),
                h('textarea', {
                  ref: textRef,
                  className: 'dsm-textarea',
                  value: draft.text,
                  placeholder: t('editor.messagePlaceholder'),
                  'aria-label': t('editor.message'),
                  disabled: busy,
                  onChange: (event) => update({ text: event.target.value }),
                })),
              h('section', { className: 'dsm-editor-section' },
                h('h3', { className: 'dsm-editor-label' }, t('editor.autoContinue')),
                h(AutoContinueControl, {
                  t,
                  value: draft.autoMax,
                  disabled: busy,
                  onChange: (value) => update({ autoMax: value }),
                })),
              h('section', { className: 'dsm-editor-section' },
                h('h3', { className: 'dsm-editor-label' }, t('editor.attachments')),
                chipCount > 0
                  ? h('div', { className: 'dsm-attach-list' },
                    merged.images.map(ref => h(AttachmentChip, {
                      key: 'image-' + String(ref.attachmentId),
                      t,
                      name: typeof ref.name === 'string' && ref.name.length > 0 ? ref.name : t('attachments.image', { count: 1 }),
                      bytes: ref.bytes,
                      image: true,
                      src: thumbUrl(record.id, ref.attachmentId),
                      onRemove: () => removeExisting(ref.attachmentId),
                    })),
                    merged.files.map(ref => h(AttachmentChip, {
                      key: 'file-' + String(ref.attachmentId),
                      t,
                      name: ref.name,
                      bytes: ref.bytes,
                      image: false,
                      onRemove: () => removeExisting(ref.attachmentId),
                    })),
                    merged.addedImages.map(image => h(AttachmentChip, {
                      key: image.localId,
                      t,
                      name: image.name,
                      bytes: image.bytes,
                      image: true,
                      src: image.preview,
                      onRemove: () => removeAddedImage(image.localId),
                    })),
                    merged.addedFiles.map(file => h(AttachmentChip, {
                      key: 'added-' + String(file.fileId),
                      t,
                      name: file.name,
                      bytes: file.bytes,
                      image: false,
                      onRemove: () => removeAddedFile(file.fileId),
                    })),
                    uploads.map(item => h(UploadChip, {
                      key: item.localId,
                      t,
                      item,
                      onRemove: () => dropUpload(item.localId),
                      onRetry: () => {
                        dropUpload(item.localId)
                        void startUpload(item.file)
                      },
                    })))
                  : null,
                h('div', { className: 'dsm-attach-bar' },
                  h('label', { className: 'dsm-btn-ghost dsm-add-files' },
                    h(PaperclipGlyph),
                    h('span', null, t('editor.addFiles')),
                    h('input', {
                      type: 'file',
                      multiple: true,
                      className: 'dsm-file-input',
                      disabled: busy,
                      onChange: (event) => {
                        const files = [...(event.target.files ?? [])]
                        event.target.value = ''
                        if (files.length > 0) void acceptFiles(files)
                      },
                    })),
                  h('span', { className: 'dsm-hint' }, t('editor.dropHint'))),
                imageLimitHit ? h('p', { className: 'dsm-hint dsm-hint-warn' }, t('editor.imageLimit')) : null),
              h('section', { className: 'dsm-editor-section' },
                h('h3', { className: 'dsm-editor-label' }, t('editor.sendTo')),
                h('button', {
                  type: 'button',
                  className: 'dsm-target-btn',
                  disabled: busy,
                  'aria-haspopup': 'dialog',
                  'aria-expanded': pickerOpen,
                  onClick: () => {
                    const next = !pickerOpen
                    setPickerOpen(next)
                    if (next) {
                      loadTargets().then((value) => setTargets(value), (error) => setTargetsFailure(error))
                    }
                  },
                },
                  h('span', { className: 'dsm-target-text' }, destinationText(t, destination)),
                  h(ChevronGlyph)),
                pickerOpen
                  ? h(TargetPicker, {
                    t,
                    targets,
                    error: targetsFailure,
                    current: draft.target,
                    onPick: (target) => {
                      update({ target })
                      setPickerOpen(false)
                    },
                    onClose: () => setPickerOpen(false),
                  })
                  : null,
                conflicts.length === 0
                  ? null
                  : h('p', { className: 'dsm-hint dsm-hint-warn', role: 'note' }, t('editor.conflictHint'))),
              confirmDelete
                ? h(ConfirmDialog, {
                  t,
                  title: t('editor.deleteTitle'),
                  body: t('editor.deleteBody'),
                  confirmLabel: t('panel.deleteYes'),
                  cancelLabel: t('panel.deleteKeep'),
                  busy,
                  onConfirm: remove,
                  onCancel: () => setConfirmDelete(false),
                })
                : null,
              confirmDiscard
                ? h(ConfirmDialog, {
                  t,
                  title: t('editor.discard'),
                  body: t('editor.discardBody'),
                  confirmLabel: t('editor.discardYes'),
                  cancelLabel: t('editor.discardNo'),
                  busy: false,
                  onConfirm: onClose,
                  onCancel: () => setConfirmDiscard(false),
                })
                : null,
              h('footer', { className: 'dsm-sheet-foot' },
                h('button', { type: 'button', className: 'dsm-link dsm-link-danger', disabled: busy, onClick: () => setConfirmDelete(true) }, t('editor.delete')),
                h('span', { className: 'dsm-page-spacer' }),
                h('button', { type: 'button', className: 'dsm-btn-ghost', disabled: busy, onClick: requestClose }, t('editor.cancel')),
                h('button', {
                  type: 'button',
                  className: 'dsm-btn dsm-btn-primary dsm-save',
                  disabled: busy || uploading || contentEmpty || timeBlocked,
                  onClick: save,
                },
                  saving ? h('span', { className: 'dsm-spinner', 'aria-hidden': 'true' }) : null,
                  saving ? t('editor.saving') : t('editor.save'))))
            : null)),
      document.body)
  }

  // ---------------------------------------------------------------- follow-up card

  /**
   * One follow-up row in the Scheduled tab: source → destination route,
   * two-line preview, attachment count, status line and only the actions the
   * Host-defined state permits.
   */
  function FollowupCard(props) {
    const {
      t, row, busy, confirming, canNavigate,
      onOpenSource, onEdit, onAskCancel, onKeepWaiting, onCancel, onRetry, onReview, onDismiss, onOpenSession,
    } = props
    const view = followupView(row)
    const statusText = followupStatusText(t, row)
    const title = followupSourceTitle(t, row)
    const destination = followupDestinationTitle(t, row)
    const preview = followupPreview(t, row)
    const attachmentCount = followupAttachmentCount(row)
    const sourceAction = view.actions.openSource && row?.status !== 'cancelled' && typeof onOpenSource === 'function'
    const sourceNode = sourceAction
      ? h('button', {
        type: 'button',
        className: 'dsm-fu-source-btn',
        disabled: busy,
        title: canNavigate === true ? t('followups.openSource') : t('followups.copySessionId'),
        'aria-label': canNavigate === true
          ? t('followups.openSourceAria', { title })
          : t('followups.openSourceCopyAria', { title }),
        onClick: () => onOpenSource(row),
      }, title)
      : h('span', { className: 'dsm-fu-source-name' }, title)

    const actionNodes = []
    if (row?.status === 'failed') {
      if (view.actions.retry) {
        actionNodes.push(h('button', {
          key: 'retry',
          type: 'button',
          className: 'dsm-fu-action',
          disabled: busy,
          onClick: () => onRetry(row),
        }, t('followups.retry')))
      }
      if (view.actions.review) {
        actionNodes.push(h('button', {
          key: 'review',
          type: 'button',
          className: 'dsm-fu-action',
          disabled: busy,
          onClick: () => onReview(row),
        }, t('followups.review')))
      }
      if (view.actions.dismiss) {
        actionNodes.push(h('button', {
          key: 'dismiss',
          type: 'button',
          className: 'dsm-fu-action',
          disabled: busy,
          onClick: () => onDismiss(row),
        }, t('followups.dismiss')))
      }
    } else if (row?.status === 'waiting') {
      if (confirming === true) {
        actionNodes.push(h('div', {
          key: 'cancel-confirm',
          className: 'dsm-fu-inline-confirm',
          role: 'group',
          'aria-label': t('followups.cancelConfirm'),
        },
          h('span', { className: 'dsm-fu-confirm-text' }, t('followups.cancelConfirm')),
          h('button', {
            type: 'button',
            className: 'dsm-fu-action',
            disabled: busy,
            onClick: onKeepWaiting,
          }, t('followups.keepWaiting')),
          h('button', {
            type: 'button',
            className: 'dsm-fu-action dsm-fu-action-danger',
            disabled: busy,
            onClick: () => onCancel(row),
          }, t('followups.cancelFollowup'))))
      } else {
        actionNodes.push(h('button', {
          key: 'edit',
          type: 'button',
          className: 'dsm-fu-action',
          disabled: busy,
          onClick: () => onEdit(row),
        }, t('followups.edit')))
        actionNodes.push(h('button', {
          key: 'cancel',
          type: 'button',
          className: 'dsm-fu-action',
          disabled: busy,
          onClick: () => onAskCancel(row),
        }, t('followups.cancel')))
      }
    } else if (row?.status === 'started' && view.actions.open) {
      actionNodes.push(h('button', {
        key: 'open',
        type: 'button',
        className: 'dsm-fu-action dsm-fu-action-open',
        disabled: busy,
        onClick: () => onOpenSession(row),
      }, canNavigate === true ? t('followups.open') : t('followups.copySessionId')))
    }

    return h('article', {
      className: 'dsm-fu-card dsm-fu-card-' + String(row?.status ?? 'unknown')
        + (view.kind === 'recent' ? ' dsm-fu-card-recent' : '')
        + (view.tone === 'error' ? ' dsm-fu-card-failed' : ''),
      'data-followup-id': typeof row?.id === 'string' ? row.id : undefined,
    },
      h('p', { className: 'dsm-fu-route' },
        h('span', null, t('followups.afterPrefix')),
        sourceNode,
        h('span', null, t('followups.afterSuffix')),
        h('span', { className: 'dsm-fu-dest' }, destination)),
      h('p', { className: 'dsm-fu-preview' }, preview),
      attachmentCount > 0
        ? h('p', { className: 'dsm-fu-meta' },
          h('span', { className: 'dsm-fu-attach-count' },
            h(PaperclipGlyph),
            h('span', null, attachmentCountText(t, attachmentCount))))
        : null,
      h('div', { className: 'dsm-fu-foot' },
        h('p', { className: 'dsm-fu-status dsm-fu-status-' + view.tone }, statusText),
        actionNodes.length > 0
          ? h('div', { className: 'dsm-fu-actions' }, ...actionNodes)
          : null),
      canNavigate !== true && row?.status === 'started' && view.actions.open
        ? h('code', { className: 'dsm-fu-sessionid' }, row.newSessionId)
        : null)
  }

  // ---------------------------------------------------------------- follow-up dialog

  /**
   * Queue a new session after one source session finishes.
   *
   * The dialog owns its full draft: source selection (preselected only through a
   * validated current nonblank root, otherwise an unselected picker), message
   * and staged attachments, destination workspace override, timing hint and
   * draft UUID. Draft state survives source/destination changes and failed
   * saves; retries of an unchanged draft reuse the same UUID.
   */
  function FollowupDialog(props) {
    const { t, zone, locale, onClose, onCreated, editRow, onUpdated, onEditConflict } = props
    const editMode = editRow !== null && editRow !== undefined && typeof editRow.id === 'string'
    const titleId = useId()
    const pickerId = useId()
    const optionBaseId = useId()
    const messageId = useId()
    const destSelectId = useId()
    const idInputId = useId()
    const tabLatestId = useId()
    const tabIdId = useId()
    const tabPanelId = useId()

    const panelRef = useRef(null)
    const pickerRef = useRef(null)
    const listboxRef = useRef(null)
    const textRef = useRef(null)
    const fileInputRef = useRef(null)
    const idInputRef = useRef(null)
    const changeButtonRef = useRef(null)
    const chooseButtonRef = useRef(null)
    const restoreRef = useRef(null)
    const aliveRef = useRef(true)
    const submittingRef = useRef(false)
    const dirtyRef = useRef(false)
    const draftIdRef = useRef(null)
    const selectedIdRef = useRef(null)
    const initialCandidateRef = useRef(undefined)
    const editSourceRef = useRef(null)
    if (editMode && editSourceRef.current === null) {
      const sourceId = typeof editRow.sourceSessionId === 'string' ? editRow.sourceSessionId : ''
      editSourceRef.current = {
        id: sourceId,
        title: typeof editRow.sourceTitle === 'string' ? editRow.sourceTitle : '',
        shortId: typeof editRow.sourceShortId === 'string' && editRow.sourceShortId.length > 0
          ? editRow.sourceShortId
          : sourceId.slice(0, 8),
        workspaceId: typeof editRow.sourceWorkspaceId === 'string' ? editRow.sourceWorkspaceId : undefined,
        workspaceTitle: typeof editRow.sourceWorkspaceTitle === 'string' ? editRow.sourceWorkspaceTitle : undefined,
        updatedAt: editRow.createdAt,
        blank: false,
      }
    }
    if (!editMode && initialCandidateRef.current === undefined) {
      let byId = null
      try {
        byId = services.sessions?.list?.getSnapshot?.()?.byId ?? null
      } catch {
        byId = null
      }
      initialCandidateRef.current = pickPreselectedSession(byId)
    }
    const initialCandidate = editMode ? null : initialCandidateRef.current

    const listSeqRef = useRef(0)
    const listAbortRef = useRef(null)
    const lookupSeqRef = useRef(0)
    const lookupAbortRef = useRef(null)
    const timingSeqRef = useRef(0)
    const cancelledUploadsRef = useRef(new Set())
    const focusDoneRef = useRef(false)
    const pickerFocusPendingRef = useRef(initialCandidate === null)
    const wantMessageFocusRef = useRef(false)
    const returnFocusToChangeRef = useRef(false)

    const [initializing, setInitializing] = useState(editMode ? false : initialCandidate !== null)
    const [selected, setSelected] = useState(() => (editMode ? editSourceRef.current : null))
    const [selectedTiming, setSelectedTiming] = useState('unknown')
    const [pickerOpen, setPickerOpen] = useState(editMode ? false : initialCandidate === null)
    const [pickerMode, setPickerMode] = useState('latest')
    const [filterQuery, setFilterQuery] = useState('')
    const [activeIndex, setActiveIndex] = useState(0)
    const [idQuery, setIdQuery] = useState('')
    const [idLookup, setIdLookup] = useState({ status: 'idle', query: '', row: null, timing: 'unknown', errorKey: null })
    const [sourceData, setSourceData] = useState({
      loaded: false,
      loading: true,
      error: null,
      items: [],
      workspaces: [],
      now: Date.now(),
      totalEligible: 0,
    })
    const [destOverride, setDestOverride] = useState(() => (editMode ? editRow.targetWorkspaceId ?? null : null))
    const [text, setText] = useState(() => (editMode && typeof editRow.text === 'string' ? editRow.text : ''))
    const [images, setImages] = useState([])
    const [files, setFiles] = useState([])
    const [uploads, setUploads] = useState([])
    const [removedAttachmentIds, setRemovedAttachmentIds] = useState([])
    const [baselineVersion, setBaselineVersion] = useState(() => (editMode ? editRow.updatedAt : null))
    const [editConflict, setEditConflict] = useState(false)
    const [imageLimitHit, setImageLimitHit] = useState(false)
    const [dropping, setDropping] = useState(false)
    const [submitting, setSubmitting] = useState(false)
    const [failure, setFailure] = useState(null)
    const [confirmDiscard, setConfirmDiscard] = useState(false)

    selectedIdRef.current = selected !== null && typeof selected.id === 'string' ? selected.id : null
    dirtyRef.current = editMode
      ? followupEditDirty(editRow, { text, targetWorkspaceId: destOverride, images, files, uploads, removedAttachmentIds })
      : text.length > 0 || images.length > 0 || files.length > 0 || uploads.length > 0

    const invalidateDraftId = () => {
      draftIdRef.current = null
    }

    const abortList = () => {
      listSeqRef.current += 1
      try {
        listAbortRef.current?.abort?.()
      } catch {
        // already finished
      }
      listAbortRef.current = null
    }

    const abortLookup = () => {
      lookupSeqRef.current += 1
      try {
        lookupAbortRef.current?.abort?.()
      } catch {
        // already finished
      }
      lookupAbortRef.current = null
    }

    const refreshSources = () => {
      abortList()
      const seq = listSeqRef.current
      let signal
      try {
        if (typeof AbortController === 'function') {
          const controller = new AbortController()
          listAbortRef.current = controller
          signal = controller.signal
        }
      } catch {
        signal = undefined
      }
      setSourceData(current => ({ ...current, loading: true, error: null }))
      requestJson(followupSourcesUrl(), { method: 'GET', ...(signal === undefined ? {} : { signal }) }).then((value) => {
        if (!aliveRef.current || seq !== listSeqRef.current) return
        if (value?.available === false) {
          setSourceData(current => ({
            ...current,
            loaded: true,
            loading: false,
            error: Object.assign(new Error(typeof value.reason === 'string' ? value.reason : 'unavailable'), { code: 'followups-unavailable' }),
          }))
          return
        }
        const items = Array.isArray(value?.items)
          ? value.items.filter(row => row !== null && row !== undefined && typeof row === 'object' && typeof row.id === 'string' && row.id.length > 0)
          : []
        const workspaces = Array.isArray(value?.workspaces)
          ? value.workspaces.filter(ws => ws !== null && ws !== undefined && typeof ws.id === 'string' && ws.id.length > 0)
          : []
        setSourceData({
          loaded: true,
          loading: false,
          error: null,
          items,
          workspaces,
          now: Number.isFinite(value?.now) ? value.now : Date.now(),
          totalEligible: Number.isFinite(value?.totalEligible) ? value.totalEligible : items.length,
        })
      }, (error) => {
        if (!aliveRef.current || seq !== listSeqRef.current) return
        if (error?.name === 'AbortError' || error?.code === 'aborted') return
        setSourceData(current => ({ ...current, loaded: true, loading: false, error }))
      })
    }

    const runIdLookup = (rawValue) => {
      const trimmed = String(rawValue ?? '').trim()
      abortLookup()
      const seq = lookupSeqRef.current
      if (trimmed.length === 0) {
        setIdLookup({ status: 'idle', query: '', row: null, timing: 'unknown', errorKey: null })
        return
      }
      setIdLookup({ status: 'loading', query: trimmed, row: null, timing: 'unknown', errorKey: null })
      let signal
      try {
        if (typeof AbortController === 'function') {
          const controller = new AbortController()
          lookupAbortRef.current = controller
          signal = controller.signal
        }
      } catch {
        signal = undefined
      }
      requestJson(followupSourcesUrl(trimmed), { method: 'GET', ...(signal === undefined ? {} : { signal }) }).then((value) => {
        if (!aliveRef.current || seq !== lookupSeqRef.current) return
        adoptLookupContext(value)
        const row = normalizeSourceRow(value?.selected)
        if (row === null) {
          setIdLookup({
            status: 'invalid',
            query: trimmed,
            row: null,
            timing: 'unknown',
            errorKey: sourceLookupErrorKey('invalid-session'),
          })
          return
        }
        setIdLookup({
          status: 'valid',
          query: trimmed,
          row,
          timing: normalizeTiming(value?.timing),
          errorKey: null,
        })
      }, (error) => {
        if (!aliveRef.current || seq !== lookupSeqRef.current) return
        if (error?.name === 'AbortError' || error?.code === 'aborted') return
        const code = typeof error?.code === 'string' ? error.code : ''
        if (Object.prototype.hasOwnProperty.call(FOLLOWUP_SOURCE_ERROR_KEYS, code)) {
          setIdLookup({
            status: 'invalid',
            query: trimmed,
            row: null,
            timing: 'unknown',
            errorKey: sourceLookupErrorKey(code),
          })
        } else if (code === 'followups-unavailable') {
          setIdLookup({
            status: 'error',
            query: trimmed,
            row: null,
            timing: 'unknown',
            errorKey: 'followups.error.unavailable',
          })
        } else {
          setIdLookup({
            status: 'error',
            query: trimmed,
            row: null,
            timing: 'unknown',
            errorKey: 'followups.sourceError.generic',
          })
        }
      })
    }

    const refreshSelectedTiming = (id) => {
      timingSeqRef.current += 1
      const seq = timingSeqRef.current
      requestJson(followupSourcesUrl(id), { method: 'GET' }).then((value) => {
        if (!aliveRef.current || seq !== timingSeqRef.current) return
        if (selectedIdRef.current !== id) return
        adoptLookupContext(value)
        setSelectedTiming(normalizeTiming(value?.timing))
      }, () => {
        if (!aliveRef.current || seq !== timingSeqRef.current) return
        if (selectedIdRef.current !== id) return
        setSelectedTiming('unknown')
      })
    }

    /**
     * A source lookup returns the same envelope as the list. If the list request
     * failed (or has not answered yet), borrow its workspaces — and rows when
     * there were none — so an independent ID lookup stays fully usable.
     */
    const adoptLookupContext = (value) => {
      const workspaces = Array.isArray(value?.workspaces)
        ? value.workspaces.filter(workspace => workspace !== null && workspace !== undefined
          && typeof workspace.id === 'string' && workspace.id.length > 0)
        : []
      const items = Array.isArray(value?.items)
        ? value.items.filter(row => row !== null && row !== undefined && typeof row === 'object'
          && typeof row.id === 'string' && row.id.length > 0)
        : []
      setSourceData((current) => {
        let next = current
        if (workspaces.length > 0 && current.workspaces.length === 0) {
          next = { ...next, workspaces }
        }
        if (items.length > 0 && current.items.length === 0 && (current.error !== null || !current.loaded)) {
          next = {
            ...next,
            items,
            loaded: true,
            loading: false,
            error: null,
            now: Number.isFinite(value?.now) ? value.now : next.now,
            totalEligible: Number.isFinite(value?.totalEligible) ? value.totalEligible : items.length,
          }
        }
        return next === current ? current : next
      })
    }

    const selectSource = (row, timing, fromLatest) => {
      const normalized = normalizeSourceRow(row)
      if (normalized === null) return
      abortLookup()
      timingSeqRef.current += 1
      if (selectedIdRef.current !== normalized.id) invalidateDraftId()
      setFailure(null)
      selectedIdRef.current = normalized.id
      setSelected(normalized)
      setSelectedTiming(normalizeTiming(timing))
      setPickerOpen(false)
      setInitializing(false)
      setPickerMode('latest')
      setFilterQuery('')
      setActiveIndex(0)
      setIdQuery('')
      setIdLookup({ status: 'idle', query: '', row: null, timing: 'unknown', errorKey: null })
      wantMessageFocusRef.current = true
      if (fromLatest === true) refreshSelectedTiming(normalized.id)
    }

    const openPicker = () => {
      abortLookup()
      setPickerMode('latest')
      setFilterQuery('')
      setActiveIndex(0)
      setIdLookup({ status: 'idle', query: '', row: null, timing: 'unknown', errorKey: null })
      pickerFocusPendingRef.current = true
      setPickerOpen(true)
    }

    const cancelChange = () => {
      abortLookup()
      timingSeqRef.current += 1
      setPickerMode('latest')
      setFilterQuery('')
      setActiveIndex(0)
      setIdQuery('')
      setIdLookup({ status: 'idle', query: '', row: null, timing: 'unknown', errorKey: null })
      returnFocusToChangeRef.current = true
      setPickerOpen(false)
    }

    const requestClose = () => {
      if (submittingRef.current) return
      if (dirtyRef.current) {
        setConfirmDiscard(true)
        return
      }
      if (typeof onClose === 'function') onClose()
    }

    useEffect(() => {
      aliveRef.current = true
      restoreRef.current = typeof document === 'undefined' ? null : document.activeElement
      const initialPanel = panelRef.current
      if (initialPanel !== null && initialPanel !== undefined && typeof initialPanel.focus === 'function') {
        try {
          initialPanel.focus()
        } catch {
          // focus is best effort
        }
      }
      const candidate = initialCandidate
      if (candidate !== null) {
        abortLookup()
        const seq = lookupSeqRef.current
        let signal
        try {
          if (typeof AbortController === 'function') {
            const controller = new AbortController()
            lookupAbortRef.current = controller
            signal = controller.signal
          }
        } catch {
          signal = undefined
        }
        requestJson(followupSourcesUrl(candidate), { method: 'GET', ...(signal === undefined ? {} : { signal }) }).then((value) => {
          if (!aliveRef.current || seq !== lookupSeqRef.current) return
          adoptLookupContext(value)
          const row = normalizeSourceRow(value?.selected)
          if (row !== null && row.blank !== true) {
            selectedIdRef.current = row.id
            setSelected(row)
            setSelectedTiming(normalizeTiming(value?.timing))
            setPickerOpen(false)
            wantMessageFocusRef.current = true
          } else {
            setSelected(null)
            setSelectedTiming('unknown')
            pickerFocusPendingRef.current = true
            setPickerOpen(true)
          }
          setInitializing(false)
        }, (error) => {
          if (!aliveRef.current || seq !== lookupSeqRef.current) return
          if (error?.name === 'AbortError' || error?.code === 'aborted') return
          setSelected(null)
          setSelectedTiming('unknown')
          pickerFocusPendingRef.current = true
          setPickerOpen(true)
          setInitializing(false)
        })
      }
      refreshSources()
      return () => {
        aliveRef.current = false
        abortList()
        abortLookup()
        timingSeqRef.current += 1
        const opener = restoreRef.current
        if (opener !== null && opener !== undefined && opener.isConnected !== false && typeof opener.focus === 'function') {
          try {
            opener.focus()
          } catch {
            // the opener left the document
          }
        }
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
      if (initializing) return
      if (pickerOpen) {
        if (pickerFocusPendingRef.current) {
          pickerFocusPendingRef.current = false
          const node = pickerRef.current
          if (node !== null && node !== undefined && typeof node.focus === 'function') {
            try {
              node.focus()
            } catch {
              // focus is best effort
            }
          }
        }
        return
      }
      if (returnFocusToChangeRef.current) {
        returnFocusToChangeRef.current = false
        const target = selected !== null ? changeButtonRef.current : chooseButtonRef.current
        if (target !== null && target !== undefined && typeof target.focus === 'function') {
          try {
            target.focus()
          } catch {
            // focus is best effort
          }
        }
        return
      }
      if (wantMessageFocusRef.current) {
        wantMessageFocusRef.current = false
        focusDoneRef.current = true
        const node = selected !== null ? textRef.current : null
        if (node !== null && node !== undefined && typeof node.focus === 'function') {
          try {
            node.focus()
          } catch {
            // focus is best effort
          }
        }
      } else if (!focusDoneRef.current) {
        focusDoneRef.current = true
        const node = selected !== null ? textRef.current : panelRef.current
        if (node !== null && node !== undefined && typeof node.focus === 'function') {
          try {
            node.focus()
          } catch {
            // focus is best effort
          }
        }
      }
    }, [initializing, pickerOpen, selected !== null])

    useEffect(() => {
      const node = textRef.current
      if (node === null || node === undefined || node.style === undefined || node.style === null) return
      node.style.height = 'auto'
      const raw = Number(node.scrollHeight)
      if (!Number.isFinite(raw)) return
      const limit = typeof window !== 'undefined' && Number.isFinite(window.innerHeight)
        ? Math.max(96, Math.min(200, Math.round(window.innerHeight * 0.35)))
        : 180
      node.style.height = String(Math.min(Math.max(raw, 80), limit)) + 'px'
    }, [text])

    const startUpload = (file) => {
      if (!aliveRef.current || submittingRef.current) return
      const localId = nextLocalId()
      const name = typeof file?.name === 'string' && file.name.length > 0 ? file.name : 'file'
      const bytes = Number.isFinite(file?.size) ? file.size : 0
      setUploads(current => [...current, { localId, name, bytes, progress: 0, state: 'uploading', file }])
      uploadFile(file, (fraction) => {
        if (!aliveRef.current) return
        setUploads(current => current.map(item => (item.localId === localId ? { ...item, progress: fraction } : item)))
      }).then((value) => {
        if (!aliveRef.current || cancelledUploadsRef.current.has(localId)) return
        if (typeof value?.fileId !== 'string' || value.fileId.length === 0) {
          setUploads(current => current.map(item => (item.localId === localId ? { ...item, state: 'failed' } : item)))
          return
        }
        const uploaded = {
          fileId: value.fileId,
          name: typeof value.name === 'string' && value.name.length > 0 ? value.name : name,
          bytes: Number.isFinite(value.bytes) ? value.bytes : bytes,
        }
        setUploads(current => current.filter(item => item.localId !== localId))
        setFiles(current => (current.some(existing => existing.fileId === uploaded.fileId) ? current : [...current, uploaded]))
        invalidateDraftId()
        setFailure(null)
      }, () => {
        if (!aliveRef.current || cancelledUploadsRef.current.has(localId)) return
        setUploads(current => current.map(item => (item.localId === localId ? { ...item, state: 'failed' } : item)))
      })
    }

    const acceptFiles = async (fileList) => {
      const list = [...(fileList ?? [])]
      const maxImages = Number.isFinite(core.MAX_IMAGES) ? core.MAX_IMAGES : 10
      const existingImageCount = editMode
        ? (Array.isArray(editRow.images) ? editRow.images : [])
          .filter(ref => ref !== null && ref !== undefined && !removedAttachmentIds.includes(ref.attachmentId)).length
        : 0
      let count = images.length + existingImageCount
      let hitLimit = false
      for (const file of list) {
        if (file === null || file === undefined) continue
        const isImage = typeof file.type === 'string' && file.type.startsWith('image/')
        if (!isImage) {
          startUpload(file)
          continue
        }
        if (count >= maxImages) {
          hitLimit = true
          continue
        }
        let dataUrl = null
        try {
          dataUrl = await readAsDataUrl(file)
        } catch {
          dataUrl = null
        }
        if (!aliveRef.current) return
        if (typeof dataUrl !== 'string') continue
        const comma = dataUrl.indexOf(',')
        if (comma < 0) continue
        count += 1
        const image = {
          localId: nextLocalId(),
          mediaType: typeof file.type === 'string' && file.type.length > 0 ? file.type : 'image/png',
          data: dataUrl.slice(comma + 1),
          preview: dataUrl,
          name: typeof file.name === 'string' ? file.name : '',
          bytes: Number.isFinite(file.size) ? file.size : 0,
        }
        setImages(current => [...current, image])
        invalidateDraftId()
        setFailure(null)
      }
      if (hitLimit) setImageLimitHit(true)
    }

    const removeImage = (localId) => {
      setImages(current => current.filter(image => image.localId !== localId))
      invalidateDraftId()
      setFailure(null)
    }

    const removeFile = (fileId) => {
      setFiles(current => current.filter(file => file.fileId !== fileId))
      invalidateDraftId()
      setFailure(null)
    }

    const removeExistingAttachment = (attachmentId) => {
      if (typeof attachmentId !== 'string' || attachmentId.length === 0) return
      setRemovedAttachmentIds(current => (current.includes(attachmentId) ? current : [...current, attachmentId]))
      setFailure(null)
    }

    const removeUpload = (localId) => {
      cancelledUploadsRef.current.add(localId)
      setUploads(current => current.filter(item => item.localId !== localId))
      invalidateDraftId()
      setFailure(null)
    }

    const retryUpload = (item) => {
      removeUpload(item.localId)
      if (item?.file !== undefined && item?.file !== null) startUpload(item.file)
    }

    const submitState = editMode
      ? null
      : followupSubmitState({
        initializing,
        pickerOpen,
        selected,
        workspaces: sourceData.workspaces,
        destOverride,
        text,
        images,
        files,
        uploads,
      })
    const editState = editMode
      ? followupEditState({
        row: editRow,
        version: baselineVersion,
        targetWorkspaceId: destOverride,
        text,
        images,
        files,
        uploads,
        removedAttachmentIds,
        workspaces: sourceData.workspaces,
        workspacesLoading: sourceData.loading && sourceData.workspaces.length === 0,
        busy: submitting,
      })
      : null
    const destWorkspace = editMode
      ? editState.destWorkspace
      : (submitState.destWorkspaceId === null
        ? null
        : findWorkspaceById(sourceData.workspaces, submitState.destWorkspaceId))
    const canSubmit = editMode
      ? editState.canSubmit && submitting !== true
      : submitState.canSubmit && submitting !== true
    const sourceProblem = editMode ? null : submitState.sourceProblem
    const destProblem = editMode ? editState.destProblem : submitState.destProblem
    const uploadProblem = editMode ? editState.uploadProblem : submitState.uploadProblem
    const contentProblem = editMode ? editState.contentProblem : submitState.contentProblem
    const selectedDestId = editMode ? editState.destWorkspaceId : submitState.destWorkspaceId

    const submit = () => {
      if (submittingRef.current) return
      if (editMode) {
        if (editState === null || !editState.canSubmit || editState.payload === null) return
        submittingRef.current = true
        setSubmitting(true)
        setFailure(null)
        setEditConflict(false)
        postJson(API + '/followups/update', editState.payload).then((value) => {
          if (!aliveRef.current) return
          submittingRef.current = false
          setSubmitting(false)
          if (typeof onUpdated === 'function') onUpdated(value?.followup)
        }, (error) => {
          if (!aliveRef.current) return
          submittingRef.current = false
          setSubmitting(false)
          const current = error?.current
          if (error?.code === 'conflict' && current !== null && current !== undefined && typeof current === 'object') {
            if (typeof onEditConflict === 'function') onEditConflict(current)
            if (current.status === 'waiting' && typeof current.updatedAt === 'string' && current.updatedAt.length > 0) {
              setBaselineVersion(current.updatedAt)
              setEditConflict(true)
            }
            return
          }
          if (error?.code === 'not-waiting') {
            if (typeof onEditConflict === 'function') onEditConflict(current ?? null)
            return
          }
          if (error?.code === 'unknown-file' || error?.code === 'unknown-receipt') {
            setFiles(current => current.map(file => ({ ...file, expired: true })))
          }
          setFailure(error)
        })
        return
      }
      if (!submitState.canSubmit || selected === null || typeof selected.id !== 'string') return
      const targetWorkspaceId = submitState.destWorkspaceId
      if (typeof targetWorkspaceId !== 'string' || targetWorkspaceId.length === 0) return
      let draftId = draftIdRef.current
      if (draftId === null) {
        draftId = mintDraftId()
        draftIdRef.current = draftId
      }
      submittingRef.current = true
      setSubmitting(true)
      setFailure(null)
      const payload = followupCreatePayload({
        id: draftId,
        sourceSessionId: selected.id,
        targetWorkspaceId,
        text,
        images,
        files,
        timeZone: zone,
      })
      postJson(API + '/followups/create', payload).then((value) => {
        if (!aliveRef.current) return
        submittingRef.current = false
        setSubmitting(false)
        const workspace = destWorkspace
        const info = workspace === null
          ? { workspaceId: targetWorkspaceId, workspaceTitle: '', workspacePath: '' }
          : {
            workspaceId: workspace.id,
            workspaceTitle: workspaceDisplayOf(workspace).title,
            workspacePath: typeof workspace.path === 'string' ? workspace.path : '',
          }
        if (typeof onCreated === 'function') onCreated(value?.followup, info)
      }, (error) => {
        if (!aliveRef.current) return
        submittingRef.current = false
        setSubmitting(false)
        if (error?.code === 'unknown-file' || error?.code === 'unknown-receipt') {
          setFiles(current => current.map(file => ({ ...file, expired: true })))
        }
        setFailure(error)
      })
    }

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (confirmDiscard) {
          setConfirmDiscard(false)
          return
        }
        if (submittingRef.current) return
        if (pickerOpen) {
          cancelChange()
          return
        }
        requestClose()
        return
      }
      if (event.key !== 'Tab') return
      const node = panelRef.current
      if (node === null || node === undefined || typeof node.querySelectorAll !== 'function') return
      const focusable = [...node.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter(element => element !== null && element !== undefined && !String(element.className ?? '').includes('dsm-file-input'))
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = typeof document === 'undefined' ? null : document.activeElement
      if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    const eventHasFiles = (event) => {
      const transfer = event?.dataTransfer ?? event?.clipboardData
      if (transfer === null || transfer === undefined) return false
      if (transfer.files !== undefined && transfer.files !== null && transfer.files.length > 0) return true
      const types = transfer.types
      if (types === undefined || types === null) return false
      if (typeof types.includes === 'function') return types.includes('Files')
      try {
        return Array.from(types).includes('Files')
      } catch {
        return false
      }
    }

    const model = sourceListModel(sourceData.items, filterQuery)
    const listRows = model.rows
    const activeRow = listRows.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), listRows.length - 1)
    const optionIdOf = index => optionBaseId + '-option-' + String(index)
    const duplicateCounts = sourceDuplicateTitles(sortSourceRows(sourceData.items))
    const nowMs = Date.now()
    const idTrimmed = idQuery.trim()
    const currentLookup = idTrimmed.length === 0
      ? { status: 'idle', query: '', row: null, timing: 'unknown', errorKey: null }
      : (idLookup.query === idTrimmed
        ? idLookup
        : { status: 'loading', query: idTrimmed, row: null, timing: 'unknown', errorKey: null })

    const selectLatest = (row) => {
      selectSource(row, 'unknown', true)
    }

    const selectPreview = (lookup) => {
      if (lookup === null || lookup === undefined || lookup.status !== 'valid') return
      if (lookup.query !== idTrimmed) return
      selectSource(lookup.row, lookup.timing, false)
    }

    const onPickerKeyDown = (event) => {
      if (pickerMode !== 'latest') return
      const target = event.target
      const tag = typeof target?.tagName === 'string' ? target.tagName.toUpperCase() : ''
      if (event.key === 'ArrowDown') {
        if (tag === 'INPUT') {
          event.preventDefault()
          const node = listboxRef.current
          if (node !== null && node !== undefined && typeof node.focus === 'function') node.focus()
          if (listRows.length > 0 && activeRow < 0) setActiveIndex(0)
          return
        }
        if (listRows.length === 0) return
        event.preventDefault()
        setActiveIndex((activeRow + 1) % listRows.length)
        return
      }
      if (event.key === 'ArrowUp') {
        if (tag === 'INPUT') return
        if (listRows.length === 0) return
        event.preventDefault()
        setActiveIndex((activeRow - 1 + listRows.length) % listRows.length)
        return
      }
      if (event.key === 'Home' && tag !== 'INPUT') {
        if (listRows.length === 0) return
        event.preventDefault()
        setActiveIndex(0)
        return
      }
      if (event.key === 'End' && tag !== 'INPUT') {
        if (listRows.length === 0) return
        event.preventDefault()
        setActiveIndex(listRows.length - 1)
        return
      }
      if (event.key === 'Enter') {
        if (tag === 'BUTTON' || tag === 'A') return
        if (listRows.length === 0) return
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          event.preventDefault()
          selectLatest(listRows[activeRow >= 0 ? activeRow : 0])
          return
        }
        // The listbox or focused picker container handles Enter directly.
        if (tag === '' || tag === 'DIV') {
          event.preventDefault()
          selectLatest(listRows[activeRow >= 0 ? activeRow : 0])
        }
      }
    }

    const changeMode = (mode) => {
      if (mode === pickerMode) return
      abortLookup()
      setPickerMode(mode)
      setActiveIndex(0)
      if (mode === 'id') {
        setIdLookup({ status: 'idle', query: '', row: null, timing: 'unknown', errorKey: null })
        if (idQuery.trim().length > 0) runIdLookup(idQuery)
      } else {
        setIdLookup({ status: 'idle', query: '', row: null, timing: 'unknown', errorKey: null })
      }
    }

    const renderLatest = () => {
      if ((!sourceData.loaded || (sourceData.loading && sourceData.items.length === 0)) && sourceData.error === null) {
        return h('div', { className: 'dsm-fu-state' },
          h('span', { className: 'dsm-spinner dsm-spinner-dark', 'aria-hidden': 'true' }),
          h('span', null, t('followups.sessionsLoading')))
      }
      const parts = []
      if (sourceData.error !== null) {
        const loadErrorText = sourceData.error?.code === 'followups-unavailable'
          ? followupErrorText(t, sourceData.error)
          : t('followups.sessionsError')
        parts.push(h('div', { key: 'load-error', className: 'dsm-fu-state dsm-fu-state-error', role: 'alert' },
          h('span', null, loadErrorText),
          h('span', { 'aria-hidden': 'true' }, ' · '),
          h('button', {
            type: 'button',
            className: 'dsm-link',
            disabled: submitting,
            onClick: refreshSources,
          }, t('followups.retryLoad'))))
      }
      // The filter stays mounted while its query has no matches so the user
      // can revise or clear it; only a successful answer can show no-match.
      if (model.needsFilter && sourceData.loaded && !(sourceData.error !== null && sourceData.items.length === 0)) {
        parts.push(h('input', {
          key: 'filter',
          className: 'dsm-input dsm-fu-filter',
          type: 'search',
          value: filterQuery,
          'aria-label': t('followups.filterLabel'),
          placeholder: t('followups.filterPlaceholder'),
          autoComplete: 'off',
          spellCheck: false,
          disabled: submitting,
          onChange: (event) => {
            setFilterQuery(event.target.value)
            setActiveIndex(0)
          },
        }))
      }
      // A failed load is never reported as an empty list.
      if (sourceData.error === null && listRows.length === 0) {
        if (model.totalNonblank === 0) {
          parts.push(h('p', { key: 'empty', className: 'dsm-fu-state' }, t('followups.noSessions')))
        } else {
          parts.push(h('p', { key: 'nomatch', className: 'dsm-fu-state' }, t('followups.noMatches')))
        }
        return h(React.Fragment, null, ...parts)
      }
      if (listRows.length > 0) {
        parts.push(h('div', {
          key: 'list',
          ref: listboxRef,
          className: 'dsm-fu-listbox',
          role: 'listbox',
          tabIndex: 0,
          'aria-label': t('followups.pickerLabel'),
          'aria-activedescendant': activeRow >= 0 ? optionIdOf(activeRow) : undefined,
        }, listRows.map((row, index) => {
          const optionTitle = sourceTitleOf(t, row)
          const metaParts = [sourceWorkspaceLine(t, row, sourceData.workspaces), relativeTimeText(t, row.updatedAt, nowMs, locale)]
          if (sourceNeedsShortId(row, duplicateCounts)) metaParts.push(typeof row.shortId === 'string' && row.shortId.length > 0 ? row.shortId : String(row.id).slice(0, 8))
          const meta = metaParts.filter(part => typeof part === 'string' && part.length > 0).join(' · ')
          const selectedOption = selected !== null && selected.id === row.id
          return h('div', {
            key: row.id,
            id: optionIdOf(index),
            role: 'option',
            'aria-selected': selectedOption ? 'true' : 'false',
            className: 'dsm-fu-option'
              + (index === activeRow ? ' dsm-fu-option-active' : '')
              + (selectedOption ? ' dsm-fu-option-selected' : ''),
            onMouseEnter: () => setActiveIndex(index),
            onMouseDown: (event) => event.preventDefault(),
            onClick: () => selectLatest(row),
          },
            h('span', { className: 'dsm-fu-option-main' },
              h('span', { className: 'dsm-fu-option-title' }, optionTitle),
              meta.length > 0 ? h('span', { className: 'dsm-fu-option-meta' }, meta) : null),
            selectedOption ? h('span', { className: 'dsm-fu-option-check', 'aria-hidden': 'true' }, '✓') : null)
        })))
      }
      return h(React.Fragment, null, ...parts)
    }

    const renderIdLookup = () => {
      const lookup = currentLookup
      const nodes = [
        h('label', { key: 'label', htmlFor: idInputId, className: 'dsm-label' }, t('followups.idLabel')),
        h('input', {
          key: 'input',
          id: idInputId,
          ref: idInputRef,
          className: 'dsm-input dsm-fu-input',
          type: 'text',
          value: idQuery,
          placeholder: t('followups.idPlaceholder'),
          autoComplete: 'off',
          spellCheck: false,
          disabled: submitting,
          onChange: (event) => {
            const value = event.target.value
            setIdQuery(value)
            runIdLookup(value)
          },
          onKeyDown: (event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            const trimmed = idQuery.trim()
            if (lookup.status === 'valid') selectPreview(lookup)
            else if (lookup.status === 'error' || lookup.status === 'invalid') runIdLookup(trimmed)
          },
        }),
      ]
      if (lookup.status === 'idle') {
        nodes.push(h('p', { key: 'hint', className: 'dsm-fu-hint' }, t('followups.idEmptyHint')))
      } else if (lookup.status === 'loading') {
        nodes.push(h('div', { key: 'loading', className: 'dsm-fu-state' },
          h('span', { className: 'dsm-spinner dsm-spinner-dark', 'aria-hidden': 'true' }),
          h('span', null, t('followups.idLoading'))))
      } else if (lookup.status === 'invalid' || lookup.status === 'error') {
        nodes.push(h('div', { key: 'error', className: 'dsm-fu-state dsm-fu-state-error', role: 'alert' },
          h('span', null, t(lookup.errorKey ?? 'followups.sourceError.generic')),
          lookup.status === 'error'
            ? h(React.Fragment, null,
              h('span', { 'aria-hidden': 'true' }, ' · '),
              h('button', {
                type: 'button',
                className: 'dsm-link',
                disabled: submitting,
                onClick: () => runIdLookup(idQuery),
              }, t('followups.retryLoad')))
            : null))
      } else if (lookup.status === 'valid' && lookup.row !== null) {
        const row = lookup.row
        const metaParts = [sourceWorkspaceLine(t, row, sourceData.workspaces)]
        const shortId = typeof row.shortId === 'string' && row.shortId.length > 0 ? row.shortId : String(row.id).slice(0, 8)
        metaParts.push(shortId)
        nodes.push(h('div', { key: 'preview', className: 'dsm-fu-preview-card' },
          h('div', { className: 'dsm-fu-preview-main' },
            h('div', { className: 'dsm-fu-option-title' },
              sourceTitleOf(t, row),
              row.blank === true ? h('span', { className: 'dsm-fu-badge' }, t('followups.blankSession')) : null),
            h('div', { className: 'dsm-fu-option-meta' }, metaParts.filter(Boolean).join(' · ')),
            h('p', { className: 'dsm-fu-timing' }, t(timingHintKey(lookup.timing)))),
          h('button', {
            type: 'button',
            className: 'dsm-fu-action dsm-fu-action-use',
            disabled: submitting,
            onClick: () => selectPreview(lookup),
          }, t('followups.idUse'))))
      }
      return h(React.Fragment, null, ...nodes)
    }

    const renderPicker = () => {
      const latestSelected = pickerMode === 'latest'
      return h('div', {
        ref: pickerRef,
        className: 'dsm-fu-picker',
        role: 'group',
        'aria-label': t('followups.pickerLabel'),
        tabIndex: -1,
        onKeyDown: onPickerKeyDown,
      },
        h('div', { className: 'dsm-fu-tabs', role: 'tablist', 'aria-label': t('followups.pickerLabel') },
          h('button', {
            id: tabLatestId,
            type: 'button',
            role: 'tab',
            'aria-selected': latestSelected ? 'true' : 'false',
            'aria-controls': tabPanelId,
            tabIndex: 0,
            className: 'dsm-fu-tab' + (latestSelected ? ' dsm-fu-tab-on' : ''),
            disabled: submitting,
            onClick: () => changeMode('latest'),
          }, t('followups.tabLatest')),
          h('button', {
            id: tabIdId,
            type: 'button',
            role: 'tab',
            'aria-selected': latestSelected ? 'false' : 'true',
            'aria-controls': tabPanelId,
            tabIndex: 0,
            className: 'dsm-fu-tab' + (!latestSelected ? ' dsm-fu-tab-on' : ''),
            disabled: submitting,
            onClick: () => changeMode('id'),
          }, t('followups.tabId'))),
        h('div', {
          id: tabPanelId,
          role: 'tabpanel',
          'aria-labelledby': latestSelected ? tabLatestId : tabIdId,
          className: latestSelected ? 'dsm-fu-tabpanel' : 'dsm-fu-tabpanel dsm-fu-idpanel',
        }, latestSelected ? renderLatest() : renderIdLookup()))
    }

    const renderSourceArea = () => {
      if (editMode) {
        const wsInfo = workspaceInfoForRow(selected, sourceData.workspaces)
        const workspaceLine = wsInfo.title.length > 0 ? wsInfo.title : t('followups.ungrouped')
        return h('div', { className: 'dsm-fu-sourcecard' },
          h('div', { className: 'dsm-fu-sourcecard-main' },
            h('div', { className: 'dsm-fu-source-title' }, sourceTitleOf(t, selected)),
            h('div', { className: 'dsm-fu-source-ws' },
              h('span', null, workspaceLine),
              wsInfo.path.length > 0 && wsInfo.path !== wsInfo.title
                ? h('span', { className: 'dsm-fu-source-path', title: wsInfo.path }, ' · ' + wsInfo.path)
                : null)))
      }
      if (initializing) {
        return h('div', { className: 'dsm-fu-sourcecard dsm-fu-sourcecard-loading', role: 'status' },
          h('span', { className: 'dsm-spinner dsm-spinner-dark', 'aria-hidden': 'true' }),
          h('span', null, t('followups.checkingCurrent')))
      }
      if (pickerOpen) return renderPicker()
      if (selected === null) {
        return h('div', { className: 'dsm-fu-sourcecard' },
          h('div', { className: 'dsm-fu-sourcecard-main' },
            h('div', { className: 'dsm-fu-source-title' }, t('followups.needSource'))),
          h('button', {
            type: 'button',
            ref: chooseButtonRef,
            className: 'dsm-link dsm-fu-change',
            disabled: submitting,
            onClick: openPicker,
          }, t('followups.chooseSession')))
      }
      const wsInfo = workspaceInfoForRow(selected, sourceData.workspaces)
      const workspaceLine = wsInfo.title.length > 0 ? wsInfo.title : t('followups.ungrouped')
      return h('div', { className: 'dsm-fu-sourcecard' },
        h('div', { className: 'dsm-fu-sourcecard-main' },
          h('div', { className: 'dsm-fu-source-title' },
            sourceTitleOf(t, selected),
            selected.blank === true ? h('span', { className: 'dsm-fu-badge' }, t('followups.blankSession')) : null),
          h('div', { className: 'dsm-fu-source-ws' },
            h('span', null, workspaceLine),
            wsInfo.path.length > 0 && wsInfo.path !== wsInfo.title
              ? h('span', { className: 'dsm-fu-source-path', title: wsInfo.path }, ' · ' + wsInfo.path)
              : null)),
        h('button', {
          type: 'button',
          ref: changeButtonRef,
          className: 'dsm-link dsm-fu-change',
          disabled: submitting,
          onClick: openPicker,
        }, t('followups.change')))
    }

    const chips = []
    if (editMode) {
      const existingImages = Array.isArray(editRow.images) ? editRow.images : []
      for (const ref of existingImages) {
        if (ref === null || ref === undefined || typeof ref.attachmentId !== 'string') continue
        if (removedAttachmentIds.includes(ref.attachmentId)) continue
        chips.push(h(AttachmentChip, {
          key: 'existing-image-' + ref.attachmentId,
          t,
          name: typeof ref.name === 'string' && ref.name.length > 0
            ? ref.name
            : t('attachments.image', { count: 1 }),
          bytes: ref.bytes,
          image: true,
          src: followupThumbUrl(editRow.id, ref.attachmentId),
          onRemove: () => removeExistingAttachment(ref.attachmentId),
        }))
      }
      const existingFiles = Array.isArray(editRow.files) ? editRow.files : []
      for (const ref of existingFiles) {
        if (ref === null || ref === undefined || typeof ref.attachmentId !== 'string') continue
        if (removedAttachmentIds.includes(ref.attachmentId)) continue
        chips.push(h(AttachmentChip, {
          key: 'existing-file-' + ref.attachmentId,
          t,
          name: typeof ref.name === 'string' && ref.name.length > 0
            ? ref.name
            : t('attachments.file', { count: 1 }),
          bytes: ref.bytes,
          image: false,
          onRemove: () => removeExistingAttachment(ref.attachmentId),
        }))
      }
    }
    for (const image of images) {
      chips.push(h(AttachmentChip, {
        key: 'image-' + image.localId,
        t,
        name: image.name,
        bytes: image.bytes,
        image: true,
        src: image.preview,
        onRemove: () => removeImage(image.localId),
      }))
    }
    for (const file of files) {
      chips.push(h(AttachmentChip, {
        key: 'file-' + file.fileId,
        t,
        name: file.name,
        bytes: file.bytes,
        image: false,
        warning: file.expired === true ? t('followups.attachmentExpiredChip') : undefined,
        onRemove: () => removeFile(file.fileId),
      }))
    }
    for (const item of uploads) {
      chips.push(h(UploadChip, {
        key: item.localId,
        t,
        item,
        onRemove: () => removeUpload(item.localId),
        onRetry: () => retryUpload(item),
      }))
    }

    const destPath = destWorkspace === null
      ? ''
      : (typeof destWorkspace.path === 'string' ? destWorkspace.path.trim() : '')
    const timingLine = editMode || selected === null ? null : t(timingHintKey(selectedTiming))

    return ReactDOM.createPortal(
      h('div', {
        className: 'dsm-backdrop',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) requestClose()
        },
      },
        h('div', {
          className: 'dsm-dialog dsm-fu-dialog' + (dropping ? ' dsm-fu-drop' : ''),
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          tabIndex: -1,
          ref: panelRef,
          onKeyDown,
          onDragOver: (event) => {
            if (submittingRef.current || !eventHasFiles(event)) return
            event.preventDefault()
            if (event.dataTransfer) {
              try {
                event.dataTransfer.dropEffect = 'copy'
              } catch {
                // read-only in some browsers
              }
            }
            if (!dropping) setDropping(true)
          },
          onDragLeave: () => {
            if (dropping) setDropping(false)
          },
          onDrop: (event) => {
            if (!eventHasFiles(event)) return
            event.preventDefault()
            setDropping(false)
            if (submittingRef.current) return
            const dropped = [...(event.dataTransfer?.files ?? [])]
            if (dropped.length > 0) void acceptFiles(dropped)
          },
          onPaste: (event) => {
            const pasted = [...(event.clipboardData?.files ?? [])]
            if (pasted.length === 0 || submittingRef.current) return
            event.preventDefault()
            void acceptFiles(pasted)
          },
        },
          h('header', { className: 'dsm-dialog-head' },
            h('h2', { id: titleId, className: 'dsm-dialog-title' }, t(editMode ? 'followups.editTitle' : 'followups.dialogTitle')),
            h('button', {
              type: 'button',
              className: 'dsm-icon-btn',
              'aria-label': t('dialog.close'),
              title: t('dialog.close'),
              disabled: submitting,
              onClick: requestClose,
            }, h(CloseIcon))),
          h('div', { className: 'dsm-fu-body' },
            h('div', { className: 'dsm-fu-field' },
              h('div', { className: 'dsm-fu-labelrow' },
                h('span', { className: 'dsm-label' }, t('followups.sourceLabel'))),
              renderSourceArea(),
              editMode
                ? h('p', { className: 'dsm-fu-hint' }, t('followups.editSourceFixed'))
                : null,
              sourceProblem !== null && !initializing
                ? h('p', { className: 'dsm-fu-hint dsm-fu-hint-warn' }, t(sourceProblem))
                : null),
            h('div', { className: 'dsm-fu-field' },
              h('div', { className: 'dsm-fu-labelrow' },
                h('label', { htmlFor: messageId, className: 'dsm-label' }, t('followups.messageLabel')),
                h('button', {
                  type: 'button',
                  className: 'dsm-btn-ghost dsm-fu-attach-btn',
                  disabled: submitting,
                  onClick: () => {
                    const node = fileInputRef.current
                    if (node !== null && node !== undefined && typeof node.click === 'function') node.click()
                  },
                }, h(PaperclipGlyph), h('span', null, t('followups.attach'))),
                h('input', {
                  ref: fileInputRef,
                  type: 'file',
                  multiple: true,
                  className: 'dsm-file-input',
                  tabIndex: -1,
                  'aria-hidden': 'true',
                  disabled: submitting,
                  onChange: (event) => {
                    const input = event.target
                    const picked = [...(input.files ?? [])]
                    try {
                      input.value = ''
                    } catch {
                      // some test doubles are read-only
                    }
                    if (picked.length > 0) void acceptFiles(picked)
                  },
                })),
              h('textarea', {
                id: messageId,
                ref: textRef,
                rows: 3,
                className: 'dsm-textarea dsm-fu-textarea',
                value: text,
                placeholder: t('followups.messagePlaceholder'),
                disabled: submitting,
                onChange: (event) => {
                  setText(event.target.value)
                  invalidateDraftId()
                  setFailure(null)
                },
              }),
              chips.length > 0
                ? h('div', { className: 'dsm-attach-list dsm-fu-chips' }, ...chips)
                : null,
              imageLimitHit
                ? h('p', { className: 'dsm-fu-hint dsm-fu-hint-warn' }, t('editor.imageLimit'))
                : null,
              uploadProblem !== null
                ? h('p', { className: 'dsm-fu-hint dsm-fu-hint-warn' }, t(uploadProblem))
                : null,
              contentProblem !== null
                ? h('p', { className: 'dsm-fu-hint' }, t(contentProblem))
                : null,
              h('p', { className: 'dsm-fu-hint' }, t('followups.historyNotCopied'))),
            h('div', { className: 'dsm-fu-field' },
              h('label', { htmlFor: destSelectId, className: 'dsm-label' }, t('followups.destLabel')),
              h('select', {
                id: destSelectId,
                className: 'dsm-input dsm-select dsm-fu-select',
                value: selectedDestId ?? '',
                disabled: submitting,
                onChange: (event) => {
                  const value = event.target.value
                  setDestOverride(value.length === 0 ? null : value)
                  invalidateDraftId()
                  setFailure(null)
                },
              },
                h('option', { value: '' }, t('followups.destPlaceholder')),
                ...sourceData.workspaces.map(workspace => h('option', {
                  key: workspace.id,
                  value: workspace.id,
                }, workspaceOptionLabel(workspace, sourceData.workspaces)))),
              destPath.length > 0
                ? h('p', { className: 'dsm-fu-dest-path', title: destPath }, destPath)
                : null,
              destProblem !== null
                ? h('p', { className: 'dsm-fu-hint dsm-fu-hint-warn' }, t(destProblem))
                : null),
            timingLine === null
              ? null
              : h('p', { className: 'dsm-fu-timing', role: 'status' }, timingLine),
            failure !== null
              ? h('p', { className: 'dsm-error dsm-fu-error', role: 'alert' }, followupErrorText(t, failure))
              : null),
            editConflict
              ? h('p', { className: 'dsm-conflict dsm-fu-error', role: 'alert' }, t('followups.editConflict'))
              : null,
          h('footer', { className: 'dsm-fu-foot' },
            h('button', {
              type: 'button',
              className: 'dsm-btn-ghost',
              disabled: submitting,
              onClick: requestClose,
            }, t('dialog.cancel')),
            h('button', {
              type: 'button',
              className: 'dsm-btn dsm-btn-primary dsm-fu-submit',
              disabled: !canSubmit,
              'aria-busy': submitting ? 'true' : 'false',
              onClick: submit,
            },
              submitting ? h('span', { className: 'dsm-spinner', 'aria-hidden': 'true' }) : null,
              submitting
                ? t(editMode ? 'followups.savingChanges' : 'followups.queuing')
                : t(editMode ? 'followups.saveChanges' : 'followups.submit'))),
          confirmDiscard
            ? h(ConfirmDialog, {
              t,
              title: t('followups.discardTitle'),
              body: t(editMode ? 'followups.editDiscardBody' : 'followups.discardBody'),
              confirmLabel: t('followups.discardYes'),
              cancelLabel: t('followups.discardNo'),
              busy: false,
              onConfirm: () => {
                setConfirmDiscard(false)
                if (typeof onClose === 'function') onClose()
              },
              onCancel: () => setConfirmDiscard(false),
            })
            : null)),
      document.body)
  }

  // ---------------------------------------------------------------- styles

  function stylesheet() {
    if (typeof document === 'undefined') return () => undefined
    const existing = document.getElementById(STYLE_ID)
    if (existing !== null) return () => undefined
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = CSS
    document.head.appendChild(style)
    return () => style.remove()
  }

  const CSS = `
:root{
  --dsm-accent-bg:${ORANGE};
  --dsm-accent-bg-hover:${ORANGE_HOVER};
  --dsm-accent-fg:#FFFFFF;
  --dsm-accent-text:#B93E0A;
  --dsm-accent-soft:rgba(194,65,12,.10);
  --dsm-accent-border:rgba(194,65,12,.38);
}
@media (prefers-color-scheme:dark){
  :root{
    --dsm-accent-text:#FDBA74;
    --dsm-accent-soft:rgba(251,146,60,.16);
    --dsm-accent-border:rgba(253,186,116,.42);
  }
}
.dsm-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border:none;border-radius:999px;
  font:inherit;font-size:12px;font-weight:600;line-height:1;cursor:pointer;white-space:nowrap;
  background:var(--dsm-accent-bg,${ORANGE});color:var(--dsm-accent-fg,#fff);transition:background .15s ease,opacity .15s ease}
.dsm-btn:hover:not([disabled]){background:var(--dsm-accent-bg-hover,${ORANGE_HOVER})}
.dsm-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
.dsm-btn[disabled]{opacity:.45;cursor:not-allowed}
.dsm-btn-short{display:none}
@media (max-width:380px){.dsm-btn-wide{display:none}.dsm-btn-short{display:inline}}
.dsm-btn-ghost{height:32px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,#d4d4d8);
  background:transparent;color:var(--dsw-alias-label-primary,#18181b);font:inherit;font-size:13px;cursor:pointer}
.dsm-btn-ghost:hover:not([disabled]){background:var(--dsw-alias-bg-layer-2,#f4f4f5)}
.dsm-btn-primary{height:32px;padding:0 14px;font-size:13px;border-radius:8px}
.dsm-btn-danger{background:var(--dsw-alias-state-error-primary,#dc2626)}
.dsm-btn-danger:hover:not([disabled]){background:var(--dsw-alias-state-error-primary,#dc2626);filter:brightness(.9)}
.dsm-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:none;border-radius:6px;
  background:transparent;color:var(--dsw-alias-label-secondary,#52525b);cursor:pointer}
.dsm-icon-btn:hover{background:var(--dsw-alias-bg-layer-2,#f4f4f5)}

.dsm-backdrop{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;
  background:rgba(9,9,11,.45);padding:16px}
.dsm-dialog{width:min(420px,100%);max-height:calc(100vh - 32px);overflow:auto;display:flex;flex-direction:column;gap:12px;
  padding:16px;border-radius:16px;border:1px solid var(--dsw-alias-border-l1,#e4e4e7);
  background:var(--dsw-alias-bg-overlay,#fff);color:var(--dsw-alias-label-primary,#18181b);
  box-shadow:0 24px 64px rgba(9,9,11,.28);font-size:13px}
.dsm-dialog-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dsm-dialog-title{margin:0;font-size:15px;font-weight:650}
.dsm-preview{display:flex;flex-direction:column;gap:4px;padding:10px;border-radius:10px;
  background:var(--dsw-alias-bg-layer-1,#fafafa);border:1px solid var(--dsw-alias-border-l1,#f0f0f1)}
.dsm-preview-text{margin:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-primary,#18181b);
  white-space:pre-wrap;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.dsm-preview-meta{margin:0;font-size:11px;color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-quick{display:flex;flex-wrap:wrap;gap:6px}
.dsm-chip{height:26px;padding:0 10px;border-radius:999px;cursor:pointer;font:inherit;font-size:11.5px;
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-layer-2,#f4f4f5);
  color:var(--dsw-alias-label-primary,#18181b)}
.dsm-chip:hover:not([disabled]){border-color:var(--dsm-accent-border,#C2410C);color:var(--dsm-accent-text,#B93E0A)}
.dsm-fields{display:grid;grid-template-columns:1.6fr .8fr .8fr auto;gap:8px;align-items:end}
.dsm-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.dsm-field-meridiem{flex-direction:row;align-items:center;gap:4px}
.dsm-label{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-input,.dsm-select{height:34px;min-width:0;padding:0 8px;border-radius:8px;font:inherit;font-size:13px;
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-base,#fff);
  color:var(--dsw-alias-label-primary,#18181b)}
.dsm-input:focus-visible,.dsm-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:1px}
.dsm-seg{height:34px;min-width:38px;padding:0 8px;border-radius:8px;font:inherit;font-size:12px;font-weight:600;cursor:pointer;
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-base,#fff);
  color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-seg-on{border-color:var(--dsm-accent-bg,${ORANGE});color:var(--dsm-accent-fg,#fff);background:var(--dsm-accent-bg,${ORANGE})}
.dsm-seg-row{display:flex;gap:4px}
.dsm-seg-wide{flex:1 1 0}
.dsm-dest{display:flex;flex-direction:column;gap:4px;padding-top:4px;
  border-top:1px solid var(--dsw-alias-border-l1,#f0f0f1)}
.dsm-summary{margin:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary,#52525b)}
.dsm-summary-bad{color:var(--dsw-alias-state-error-primary,#dc2626)}
.dsm-peak{display:flex;align-items:flex-start;gap:6px;margin:0;padding:7px 9px;border-radius:8px;
  font-size:12px;line-height:1.45;color:#C2410C;background:rgba(249,115,22,.10);
  border:1px solid rgba(249,115,22,.32)}
.dsm-peak svg{flex:none;margin-top:1px}
@media (prefers-color-scheme:dark){
.dsm-peak{color:#FDBA74;background:rgba(249,115,22,.16);border-color:rgba(253,186,116,.34)}
}
.dsm-repeat{display:flex;flex-direction:column;gap:8px;padding-top:4px;border-top:1px solid var(--dsw-alias-border-l1,#f0f0f1)}
.dsm-auto-control{font-weight:400}
.dsm-editor-section .dsm-auto-control{border-top:none;padding-top:0}
.dsm-auto-prompt{margin:0;padding:7px 9px;border-radius:8px;font-size:11.5px;line-height:1.5;
  color:var(--dsw-alias-label-secondary,#52525b);background:var(--dsw-alias-bg-layer-1,#fafafa);
  border:1px dashed var(--dsw-alias-border-l1,#e4e4e7);white-space:pre-wrap;overflow-wrap:anywhere}
.dsm-auto-tag{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:600;
  line-height:1.55;white-space:nowrap;color:var(--dsw-alias-label-secondary,#52525b);
  background:var(--dsw-alias-bg-layer-2,#f4f4f5);border:1px solid var(--dsw-alias-border-l1,#e4e4e7)}
.dsm-auto-tag-active{color:var(--dsw-alias-brand-primary,#2563eb);background:rgba(37,99,235,.08);border-color:rgba(37,99,235,.26)}
.dsm-auto-tag-warn{color:var(--dsw-alias-state-warn-primary,#b45309);background:rgba(245,158,11,.10);border-color:rgba(245,158,11,.32)}
.dsm-auto-tag-done{color:#15803d;background:rgba(22,163,74,.08);border-color:rgba(22,163,74,.26)}
@media (prefers-color-scheme:dark){
  .dsm-auto-tag-active{color:#93C5FD;border-color:rgba(147,197,253,.32)}
  .dsm-auto-tag-warn{color:#FCD34D;border-color:rgba(252,211,77,.34)}
  .dsm-auto-tag-done{color:#86EFAC;border-color:rgba(134,239,172,.32)}
}
.dsm-check{display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer;min-height:32px}
.dsm-check-off{opacity:.55;cursor:not-allowed}
.dsm-repeat-body{display:flex;flex-direction:column;gap:6px}
.dsm-hint{margin:0;font-size:11.5px;line-height:1.45;color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-hint-warn{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dsm-dest-msg{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsm-dest-checking{color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-error{margin:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-state-error-primary,#dc2626)}
.dsm-foot{display:flex;justify-content:flex-end;gap:8px;padding-top:4px}
.dsm-spinner{width:12px;height:12px;margin-right:6px;border-radius:50%;border:2px solid rgba(255,255,255,.45);
  border-top-color:#fff;animation:dsm-spin .7s linear infinite}
@keyframes dsm-spin{to{transform:rotate(360deg)}}

.dsm-dock{display:flex;flex-direction:column;gap:4px;margin:0 0 6px;font-size:12px}
.dsm-toast{margin:0 0 2px;padding:6px 10px;border-radius:8px;font-size:12px;
  background:var(--dsw-alias-bg-layer-2,#f4f4f5);color:var(--dsw-alias-label-primary,#18181b);
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7)}
.dsm-dock-head{display:inline-flex;align-items:center;gap:6px;min-height:26px;padding:2px 8px;border-radius:8px;
  border:1px dashed var(--dsw-alias-border-l1,#e4e4e7);background:transparent;cursor:pointer;
  color:var(--dsw-alias-label-secondary,#52525b);font:inherit;font-size:11.5px;text-align:left}
.dsm-dock-head:hover{background:var(--dsw-alias-bg-layer-1,#fafafa)}
.dsm-dock-caret{margin-left:auto;opacity:.7}
.dsm-dock-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.dsm-dock-row{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:5px 8px;border-radius:8px;
  background:var(--dsw-alias-bg-layer-1,#fafafa);border:1px solid var(--dsw-alias-border-l1,#f0f0f1)}
.dsm-dock-row-failed{border-color:var(--dsw-alias-state-error-primary,#dc2626)}
.dsm-dock-row-sent{opacity:.6}
.dsm-dock-row-sent.dsm-dock-row-auto{opacity:1;border-color:rgba(37,99,235,.26)}
.dsm-dock-row-sent.dsm-dock-row-attention{opacity:1;border-color:var(--dsw-alias-state-warn-primary,#b45309);background:var(--dsw-alias-bg-layer-1,#fafafa)}
.dsm-dock-text{flex:1 1 120px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  color:var(--dsw-alias-label-primary,#18181b)}
.dsm-dock-time{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,#71717a);font-size:11px}
.dsm-dock-meta{font-size:11px;color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-dock-error-text{flex:1 1 100%;margin:0;font-size:11px;color:var(--dsw-alias-state-error-primary,#dc2626)}
.dsm-dock-actions{display:flex;gap:6px;margin-left:auto}
.dsm-dock-error{margin:2px 0 0}
.dsm-link{height:22px;padding:0 4px;border:none;background:transparent;cursor:pointer;font:inherit;font-size:11.5px;
  color:var(--dsw-alias-brand-primary,#2563eb);border-radius:4px}
.dsm-link:hover:not([disabled]){text-decoration:underline}
.dsm-link-danger{color:var(--dsw-alias-state-error-primary,#dc2626)}
.dsm-link[disabled]{opacity:.5;cursor:not-allowed}

@media (max-width:640px){
  .dsm-backdrop{align-items:flex-end;padding:0}
  .dsm-dialog{width:100%;max-height:88vh;border-radius:18px 18px 0 0;border-bottom:none;
    padding:16px 16px max(16px,env(safe-area-inset-bottom)) 16px;
    animation:dsm-rise .18s ease-out}
  .dsm-fields{grid-template-columns:1fr 1fr;gap:10px}
  .dsm-field-date{grid-column:1 / -1}
  .dsm-field-meridiem{grid-column:1 / -1;justify-content:flex-start}
  .dsm-btn,.dsm-btn-ghost,.dsm-btn-primary,.dsm-chip,.dsm-link{min-height:44px}
  .dsm-input,.dsm-select,.dsm-seg{height:44px;font-size:16px}
  .dsm-dialog{gap:14px}
  .dsm-confirm-backdrop{padding:0 12px}
  .dsm-confirm-dialog{width:100%;padding:18px}
  .dsm-confirm-actions .dsm-btn,.dsm-confirm-actions .dsm-btn-ghost{flex:1 1 auto;justify-content:center}
}
@keyframes dsm-rise{from{transform:translateY(12px);opacity:.6}to{transform:none;opacity:1}}
@media (prefers-reduced-motion:reduce){
  .dsm-dialog{animation:none}
  .dsm-btn{transition:none}
  .dsm-spinner{animation-duration:2s}
}

/* ---------------------------------------------------------------- scheduled tab */
.dsm-page{box-sizing:border-box;height:100%;min-height:100%;overflow-y:auto;
  padding-top:var(--dsh-frame-top-clearance,0px);padding-left:var(--dsh-frame-leading-clearance,0px);
  background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#18181b)}
.dsm-page-inner{max-width:720px;margin:0 auto;padding:20px 24px 48px;display:flex;flex-direction:column;gap:18px}
@media (max-width:640px){.dsm-page-inner{padding:16px 16px 40px}}
.dsm-page-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.dsm-page-title{margin:0;font-size:20px;font-weight:600;line-height:1.2}
.dsm-page-count{margin:0;font-size:13px;color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-page-tools{display:flex;align-items:center;align-self:center;gap:10px;margin-left:auto}
.dsm-page-tools .dsm-scope{margin-left:0}
.dsm-page-clear{height:30px;padding:0 12px;border-radius:8px;cursor:pointer;font:inherit;
  font-size:12px;font-weight:600;border:1px solid var(--dsw-alias-border-l1,#d4d4d8);background:transparent;
  color:var(--dsw-alias-label-primary,#18181b);
  transition:background .15s ease,opacity .15s ease}
.dsm-page-clear:hover:not([disabled]){background:var(--dsw-alias-bg-layer-2,#f4f4f5)}
.dsm-page-clear:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
.dsm-page-clear:disabled{opacity:.55;cursor:default}
.dsm-page-spacer{flex:1 1 auto}
.dsm-page-notice{margin:0;font-size:12.5px;color:var(--dsw-alias-label-secondary,#52525b);
  background:var(--dsw-alias-bg-layer-2,#f4f4f5);border:1px solid var(--dsw-alias-border-l1,#e4e4e7);
  border-radius:8px;padding:5px 10px}
.dsm-group{display:flex;flex-direction:column;gap:8px}
.dsm-group-head{margin:0;font-size:11.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;
  color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-group-toggle{display:inline-flex;align-items:center;gap:6px;padding:2px 0;border:none;background:transparent;
  cursor:pointer;font:inherit;font-size:11.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;
  color:var(--dsw-alias-label-secondary,#71717a);text-align:left}
.dsm-group-caret{font-size:10px}
.dsm-group-headrow{display:flex;align-items:center;gap:8px}
.dsm-group-headrow .dsm-link{margin-left:auto;font-size:11px}
.dsm-scope{display:inline-flex;gap:2px;margin-left:auto;padding:2px;border-radius:999px;
  background:var(--dsw-alias-bg-layer-2,#f4f4f5);border:1px solid var(--dsw-alias-border-l1,#e4e4e7)}
.dsm-scope-btn{height:24px;padding:0 10px;border:none;border-radius:999px;background:transparent;cursor:pointer;
  font:inherit;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-scope-btn:hover{color:var(--dsw-alias-label-primary,#18181b)}
.dsm-scope-on{background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#18181b)}
.dsm-repeating-list{display:flex;flex-direction:column;gap:6px}
.dsm-repeating-row{display:flex;flex-direction:column;gap:2px;padding:8px 12px;border-radius:10px;opacity:.72;
  border:1px dashed var(--dsw-alias-border-l1,#e4e4e7)}
.dsm-repeating-title{font-size:12.5px;color:var(--dsw-alias-label-primary,#18181b);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsm-repeating-rule{font-size:11px;color:var(--dsw-alias-label-secondary,#71717a);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media (pointer:coarse){.dsm-scope-btn{min-height:32px;padding:0 12px}.dsm-page-clear{min-height:32px}}
.dsm-cards{display:flex;flex-direction:column;gap:8px}
.dsm-card{position:relative;display:flex;gap:14px;align-items:flex-start;padding:12px 14px;border-radius:12px;
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-layer-1,#fafafa);
  cursor:pointer;transition:background .12s ease}
.dsm-card:hover{background:var(--dsw-alias-bg-layer-2,#f4f4f5)}
.dsm-card:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
.dsm-card-failed{border-left:3px solid var(--dsw-alias-state-error-primary,#dc2626);padding-left:12px}
.dsm-card-sent{opacity:.62;cursor:default;background:transparent;border-color:var(--dsw-alias-border-l1,#f0f0f1)}
.dsm-card-sent:hover{background:transparent}
.dsm-card-sent.dsm-card-auto{opacity:1;border-color:rgba(37,99,235,.26);background:var(--dsw-alias-bg-layer-1,#fafafa)}
.dsm-card-sent.dsm-card-attention,.dsm-card-sent.dsm-card-attention:hover{opacity:1;background:var(--dsw-alias-bg-layer-1,#fafafa);
  border-color:var(--dsw-alias-border-l1,#e4e4e7);border-left:3px solid var(--dsw-alias-state-warn-primary,#b45309);padding-left:12px}
.dsm-card-attention .dsm-card-actions{opacity:1}
.dsm-card-attention .dsm-action-text{display:inline}
.dsm-card-auto-reason{margin:0;font-size:11.5px;line-height:1.4;color:var(--dsw-alias-state-warn-primary,#b45309);overflow-wrap:anywhere}
.dsm-card-attention .dsm-auto-action{font-weight:600;color:var(--dsm-accent-text,#B93E0A);background:rgba(249,115,22,.12)}
.dsm-card-attention .dsm-auto-action:hover:not([disabled]){background:rgba(249,115,22,.20);color:var(--dsm-accent-text,#B93E0A)}
.dsm-auto-off{color:var(--dsw-alias-label-secondary,#52525b)}
.dsm-card-time{flex:none;font-size:13px;font-weight:600;font-variant-numeric:tabular-nums;padding-top:1px;
  color:var(--dsw-alias-label-primary,#18181b);white-space:nowrap}
.dsm-card-body{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1 1 auto}
.dsm-card-text{margin:0;font-size:13.5px;line-height:1.4;color:var(--dsw-alias-label-primary,#18181b);
  overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}
.dsm-card-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin:0;font-size:11.5px;
  color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-card-target{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.dsm-card-attach{display:inline-flex;align-items:center;gap:4px}
.dsm-card-reason{margin:0;font-size:11.5px;line-height:1.4;color:var(--dsw-alias-state-error-primary,#dc2626)}
.dsm-card-late{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dsm-card-actions{display:flex;gap:2px;align-items:center;flex:none;opacity:0;transition:opacity .12s ease}
.dsm-card:hover .dsm-card-actions,.dsm-card:focus .dsm-card-actions,.dsm-card:focus-within .dsm-card-actions{opacity:1}
.dsm-action{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:28px;min-width:28px;
  padding:0 6px;border:none;border-radius:6px;background:transparent;
  color:var(--dsw-alias-label-secondary,#52525b);cursor:pointer;font:inherit;font-size:11.5px}
.dsm-action:hover:not([disabled]){background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#18181b)}
.dsm-action-danger{color:var(--dsw-alias-state-error-primary,#dc2626)}
.dsm-action-question{color:var(--dsw-alias-label-secondary,#52525b);cursor:default}
.dsm-action[disabled]{opacity:.45;cursor:not-allowed}
.dsm-action-text{display:none}
@media (hover:none){.dsm-card-actions{opacity:1}.dsm-action-text{display:inline}}
@media (pointer:coarse){.dsm-action{min-width:44px;height:44px}}
.dsm-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:56px 16px;text-align:center}
.dsm-empty-icon{color:var(--dsw-alias-label-tertiary,#a1a1aa)}
.dsm-empty-title{margin:0;font-size:14px;font-weight:600}
.dsm-empty-hint{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary,#71717a);max-width:340px;line-height:1.5}
.dsm-loading{display:flex;align-items:center;justify-content:center;gap:8px;padding:40px 0;font-size:12.5px;
  color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-spinner-dark{width:14px;height:14px;margin:0;border-color:var(--dsw-alias-border-l1,#e4e4e7);
  border-top-color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-page-error{margin:0}

.dsm-panel-icon{position:relative;display:inline-flex;align-items:center;justify-content:center;line-height:0}
.dsm-panel-badge{position:absolute;top:-5px;right:-7px;min-width:14px;height:14px;padding:0 3px;border-radius:999px;
  font-size:9.5px;font-weight:700;line-height:14px;text-align:center;
  background:var(--dsw-alias-brand-primary,#3b82f6);color:var(--dsw-alias-label-inverse,#fff)}
.dsm-dock-bar{display:flex;align-items:center;gap:8px}
.dsm-dock-all{margin-left:auto;font-size:11px}

/* ---------------------------------------------------------------- editor sheet */
.dsm-sheet-backdrop{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;
  background:rgba(9,9,11,.42);padding:16px}
.dsm-sheet{display:flex;flex-direction:column;gap:14px;width:min(560px,100%);max-height:calc(100vh - 32px);
  overflow:auto;padding:18px;border-radius:16px;border:1px solid var(--dsw-alias-border-l1,#e4e4e7);
  background:var(--dsw-alias-bg-overlay,#fff);color:var(--dsw-alias-label-primary,#18181b);font-size:13px}
.dsm-sheet-drop{border-color:var(--dsw-alias-brand-primary,#3b82f6);border-style:dashed}
@media (min-width:900px){
  .dsm-sheet-backdrop{background:transparent;justify-content:flex-end;align-items:stretch;padding:0}
  .dsm-sheet{width:420px;max-height:none;height:100%;border-radius:0;border:none;
    border-left:1px solid var(--dsw-alias-border-l1,#e4e4e7);
    padding-bottom:max(18px,env(safe-area-inset-bottom))}
}
@media (max-width:639px){
  .dsm-sheet-backdrop{align-items:flex-end;padding:0}
  .dsm-sheet{width:100%;max-height:92vh;border-radius:18px 18px 0 0;border-bottom:none;
    padding:16px 16px max(16px,env(safe-area-inset-bottom)) 16px;animation:dsm-rise .18s ease-out}
}
.dsm-sheet-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dsm-sheet-title{margin:0;font-size:15px;font-weight:650}
.dsm-editor-section{display:flex;flex-direction:column;gap:8px}
.dsm-editor-label{margin:0;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;
  color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-textarea{width:100%;box-sizing:border-box;min-height:96px;max-height:50vh;padding:10px;border-radius:10px;
  resize:none;font:inherit;font-size:13px;line-height:1.45;overflow-y:auto;
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-base,#fff);
  color:var(--dsw-alias-label-primary,#18181b)}
.dsm-textarea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:1px}
.dsm-attach-list{display:flex;flex-wrap:wrap;gap:8px}
.dsm-attach{display:inline-flex;align-items:center;gap:8px;max-width:100%;padding:6px 8px;border-radius:10px;
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-layer-1,#fafafa)}
.dsm-attach-failed{border-color:var(--dsw-alias-state-error-primary,#dc2626)}
.dsm-attach-thumb{width:40px;height:40px;border-radius:6px;object-fit:cover;background:var(--dsw-alias-bg-layer-2,#f4f4f5)}
.dsm-attach-icon{display:inline-flex;width:40px;height:40px;align-items:center;justify-content:center;
  border-radius:6px;background:var(--dsw-alias-bg-layer-2,#f4f4f5);color:var(--dsw-alias-label-secondary,#52525b)}
.dsm-attach-body{display:flex;flex-direction:column;gap:1px;min-width:0}
.dsm-attach-name{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:180px}
.dsm-attach-size{font-size:11px;color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-attach-remove{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;
  border:none;border-radius:50%;background:transparent;color:var(--dsw-alias-label-secondary,#71717a);cursor:pointer}
.dsm-attach-remove:hover{background:var(--dsw-alias-bg-layer-2,#f4f4f5)}
.dsm-ring{width:18px;height:18px;border-radius:50%;flex:none;
  background:conic-gradient(var(--dsw-alias-brand-primary,#3b82f6) calc(var(--dsm-progress,0) * 1%),
  var(--dsw-alias-bg-layer-2,#e4e4e7) 0)}
.dsm-ring::after{content:'';display:block;width:8px;height:8px;margin:5px;border-radius:50%;
  background:var(--dsw-alias-bg-layer-1,#fafafa)}
.dsm-attach-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.dsm-file-input{display:none}
.dsm-add-files{display:inline-flex;align-items:center;gap:6px;cursor:pointer}
.dsm-target-btn{display:flex;align-items:center;gap:8px;width:100%;min-height:36px;padding:0 10px;border-radius:10px;
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-base,#fff);cursor:pointer;
  font:inherit;font-size:12.5px;color:var(--dsw-alias-label-primary,#18181b);text-align:left}
.dsm-target-btn:hover:not([disabled]){background:var(--dsw-alias-bg-layer-2,#f4f4f5)}
.dsm-target-text{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsm-target-pop{display:flex;flex-direction:column;gap:6px;max-height:320px;overflow:auto;padding:10px;
  border-radius:12px;border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-layer-1,#fafafa)}
.dsm-target-search{height:30px;font-size:12.5px}
.dsm-target-group{display:flex;flex-direction:column;gap:2px;padding-top:6px;
  border-top:1px solid var(--dsw-alias-border-l1,#f0f0f1)}
.dsm-target-ws{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dsm-target-ws-title{font-size:11.5px;font-weight:650;color:var(--dsw-alias-label-secondary,#52525b);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsm-target-row{display:flex;align-items:center;gap:8px;min-height:30px;padding:2px 6px;border:none;border-radius:6px;
  background:transparent;cursor:pointer;font:inherit;font-size:12.5px;color:var(--dsw-alias-label-primary,#18181b);text-align:left}
.dsm-target-row:hover{background:var(--dsw-alias-bg-layer-2,#f4f4f5)}
.dsm-target-on{background:var(--dsw-alias-bg-layer-2,#f4f4f5);font-weight:600}
.dsm-target-row-label{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsm-target-row-meta{font-size:11px;color:var(--dsw-alias-label-secondary,#71717a)}
.dsm-sheet-foot{display:flex;align-items:center;gap:8px;padding-top:6px;
  border-top:1px solid var(--dsw-alias-border-l1,#f0f0f1)}
.dsm-save{min-width:80px;justify-content:center}
.dsm-confirm-backdrop{position:fixed;inset:0;z-index:2147483002;display:flex;align-items:center;justify-content:center;
  background:rgba(9,9,11,.55);padding:16px;animation:dsm-fade .12s ease-out}
.dsm-confirm-dialog{display:flex;flex-direction:column;align-items:flex-start;gap:8px;width:min(360px,100%);
  box-sizing:border-box;padding:20px;border-radius:16px;border:1px solid var(--dsw-alias-border-l1,#e4e4e7);
  background:var(--dsw-alias-bg-overlay,#fff);color:var(--dsw-alias-label-primary,#18181b);
  box-shadow:0 28px 72px rgba(9,9,11,.34);font-size:13px;animation:dsm-pop .14s ease-out}
.dsm-confirm-mark{display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:50%;
  background:rgba(220,38,38,.1);color:var(--dsw-alias-state-error-primary,#dc2626);
  box-shadow:inset 0 0 0 1px rgba(220,38,38,.22)}
.dsm-confirm-title{margin:4px 0 0;font-size:16px;font-weight:650;line-height:1.3}
.dsm-confirm-body{margin:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-secondary,#52525b)}
.dsm-confirm-actions{display:flex;justify-content:flex-end;align-items:center;gap:8px;width:100%;margin-top:12px}
.dsm-confirm-actions .dsm-btn{min-width:88px;justify-content:center}
@keyframes dsm-fade{from{opacity:0}to{opacity:1}}
@keyframes dsm-pop{from{transform:translateY(6px) scale(.98);opacity:0}to{transform:none;opacity:1}}
.dsm-conflict{margin:0;padding:8px 10px;border-radius:10px;font-size:12px;line-height:1.45;
  color:var(--dsw-alias-state-warn-primary,#b45309);background:var(--dsw-alias-bg-layer-2,#f4f4f5);
  border:1px solid var(--dsw-alias-state-warn-primary,#b45309)}
@media (pointer:coarse){
  .dsm-textarea,.dsm-input,.dsm-select,.dsm-target-btn{font-size:16px}
  .dsm-target-btn{min-height:44px}
  .dsm-attach-remove,.dsm-sheet-head .dsm-icon-btn{min-width:44px;height:44px}
  .dsm-sheet-foot .dsm-btn,.dsm-sheet-foot .dsm-btn-ghost,.dsm-add-files{min-height:44px}
}
@media (prefers-reduced-motion:reduce){
  .dsm-card{transition:none}
  .dsm-sheet{animation:none}
  .dsm-confirm-dialog,.dsm-confirm-backdrop{animation:none}
  .dsm-action{transition:none}
}

/* ---------------------------------------------------------------- follow-up sessions */
.dsm-page-head{display:flex;flex-direction:column;align-items:stretch;gap:10px}
.dsm-page-head-row{display:flex;align-items:center;justify-content:space-between;gap:10px 12px;flex-wrap:wrap;min-width:0}
.dsm-page-heading{display:flex;align-items:baseline;gap:8px 10px;flex-wrap:wrap;min-width:0}
.dsm-page-tools{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;min-width:0;margin-left:auto}
.dsm-page-tools .dsm-fu-new{height:32px;padding:0 14px;border-radius:8px;font-size:12.5px;flex:none}
.dsm-page-tools .dsm-page-clear{flex:none}
.dsm-fu-list-error{margin:0}
.dsm-fu-hidden-notice{display:flex;align-items:center;gap:2px;flex-wrap:wrap}
.dsm-fu-hidden-notice .dsm-link{font-size:12.5px;height:auto;min-height:24px;padding:0 4px}
.dsm-fu-ready{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;padding:8px 10px;border-radius:10px;
  border:1px solid var(--dsm-accent-border,#C2410C);background:var(--dsm-accent-soft,rgba(194,65,12,.10));
  color:var(--dsw-alias-label-primary,#18181b);font-size:12.5px;line-height:1.4}
.dsm-fu-ready-open{font-size:12.5px;font-weight:650;min-height:26px;padding:0 6px}
.dsm-fu-ready-dismiss{margin-left:auto;flex:none}
.dsm-fu-sessionid{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:1.4;
  color:var(--dsw-alias-label-secondary,#52525b);overflow-wrap:anywhere;user-select:all}
.dsm-fu-section{gap:8px}
.dsm-fu-card{display:flex;flex-direction:column;gap:7px;padding:12px 14px;border-radius:12px;
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-layer-1,#fafafa);
  color:var(--dsw-alias-label-primary,#18181b);min-width:0}
.dsm-fu-card-failed{border-left:3px solid var(--dsw-alias-state-error-primary,#dc2626);padding-left:12px}
.dsm-fu-card-recent{background:var(--dsw-alias-bg-base,#fff)}
.dsm-fu-route{margin:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-secondary,#52525b);
  min-width:0;overflow-wrap:anywhere}
.dsm-fu-source-btn{display:inline;padding:1px 2px;margin:0 -2px;border:none;border-radius:4px;background:transparent;
  font:inherit;font-weight:650;color:var(--dsm-accent-text,#B93E0A);cursor:pointer;text-align:left;
  text-decoration:underline;text-decoration-style:dotted;text-underline-offset:2px;overflow-wrap:anywhere;line-height:inherit}
.dsm-fu-source-btn:hover:not([disabled]){text-decoration-style:solid}
.dsm-fu-source-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
.dsm-fu-source-btn[disabled]{opacity:.55;cursor:default}
.dsm-fu-source-name{font-weight:650;color:var(--dsw-alias-label-primary,#18181b);overflow-wrap:anywhere}
.dsm-fu-dest{font-weight:650;color:var(--dsw-alias-label-primary,#18181b);overflow-wrap:anywhere}
.dsm-fu-preview{margin:0;font-size:13.5px;line-height:1.45;color:var(--dsw-alias-label-primary,#18181b);
  white-space:pre-wrap;overflow-wrap:anywhere;overflow:hidden;display:-webkit-box;
  -webkit-line-clamp:2;-webkit-box-orient:vertical}
.dsm-fu-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin:0;font-size:11.5px;
  color:var(--dsw-alias-label-secondary,#52525b)}
.dsm-fu-attach-count{display:inline-flex;align-items:center;gap:4px;min-width:0}
.dsm-fu-foot{display:flex;align-items:flex-start;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;min-width:0}
.dsm-fu-status{margin:0;flex:1 1 170px;min-width:0;font-size:12px;line-height:1.45;
  color:var(--dsw-alias-label-secondary,#52525b);overflow-wrap:anywhere}
.dsm-fu-status-attention{color:var(--dsw-alias-state-warn-primary,#b45309);font-weight:600}
.dsm-fu-status-warn{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dsm-fu-status-error{color:var(--dsw-alias-state-error-primary,#dc2626);font-weight:600}
.dsm-fu-status-done{color:#15803d;font-weight:600}
.dsm-fu-status-muted{color:var(--dsw-alias-label-secondary,#52525b)}
.dsm-fu-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:6px;flex:0 1 auto;min-width:0}
.dsm-fu-action{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:28px;padding:3px 10px;
  border-radius:7px;border:1px solid var(--dsw-alias-border-l1,#d4d4d8);background:var(--dsw-alias-bg-base,#fff);
  color:var(--dsw-alias-label-primary,#18181b);font:inherit;font-size:12px;font-weight:550;line-height:1.25;
  cursor:pointer;white-space:normal;text-align:center}
.dsm-fu-action:hover:not([disabled]){background:var(--dsw-alias-bg-layer-2,#f4f4f5)}
.dsm-fu-action:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
.dsm-fu-action[disabled]{opacity:.5;cursor:not-allowed}
.dsm-fu-action-danger{color:var(--dsw-alias-state-error-primary,#dc2626);border-color:rgba(220,38,38,.35)}
.dsm-fu-action-open{border-color:var(--dsm-accent-border,#C2410C);color:var(--dsm-accent-text,#B93E0A);font-weight:650}
.dsm-fu-inline-confirm{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:6px}
.dsm-fu-confirm-text{font-size:12px;line-height:1.4;color:var(--dsw-alias-label-secondary,#52525b)}
.dsm-fu-recent-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dsm-fu-open-latest{font-size:12px;font-weight:600;min-height:26px;padding:0 6px}
.dsm-link:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}

.dsm-fu-dialog{width:min(460px,100%);gap:12px;padding:16px;max-height:min(92vh,calc(100dvh - 32px));overflow:hidden}
.dsm-fu-dialog .dsm-dialog-head{flex:none}
.dsm-fu-body{display:flex;flex-direction:column;gap:12px;min-height:0;overflow-y:auto;overscroll-behavior:contain;
  padding:2px;margin:-2px}
.dsm-fu-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.dsm-fu-labelrow{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;flex-wrap:wrap}
.dsm-fu-labelrow .dsm-label{font-size:12px}
.dsm-fu-sourcecard{display:flex;align-items:center;gap:10px;min-width:0;padding:10px;border-radius:10px;
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-layer-1,#fafafa)}
.dsm-fu-sourcecard-loading{justify-content:flex-start;color:var(--dsw-alias-label-secondary,#52525b);font-size:12.5px}
.dsm-fu-sourcecard-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px}
.dsm-fu-source-title{font-size:13px;font-weight:650;line-height:1.4;color:var(--dsw-alias-label-primary,#18181b);
  overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dsm-fu-source-ws{display:flex;flex-wrap:wrap;gap:0;font-size:11.5px;line-height:1.4;
  color:var(--dsw-alias-label-secondary,#52525b);min-width:0}
.dsm-fu-source-path{overflow-wrap:anywhere;min-width:0}
.dsm-fu-badge{display:inline-block;margin-left:6px;padding:0 6px;border-radius:999px;font-size:10.5px;font-weight:600;
  line-height:1.6;color:var(--dsw-alias-label-secondary,#52525b);
  background:var(--dsw-alias-bg-layer-2,#f4f4f5);border:1px solid var(--dsw-alias-border-l1,#e4e4e7);white-space:nowrap}
.dsm-fu-change{flex:none;font-size:12px;font-weight:600;min-height:28px;padding:0 6px;color:var(--dsm-accent-text,#B93E0A)}
.dsm-fu-choose{flex:none;font-size:12px;font-weight:600;min-height:28px;padding:0 8px;
  border:1px solid var(--dsm-accent-border,#C2410C);border-radius:7px;background:transparent;
  color:var(--dsm-accent-text,#B93E0A);cursor:pointer;font-family:inherit}
.dsm-fu-choose:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
.dsm-fu-picker{display:flex;flex-direction:column;gap:8px;min-width:0;padding:10px;border-radius:10px;
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-layer-1,#fafafa)}
.dsm-fu-picker:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
.dsm-fu-tabs{display:flex;gap:3px;padding:2px;border-radius:9px;background:var(--dsw-alias-bg-layer-2,#f4f4f5);
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7)}
.dsm-fu-tab{flex:1 1 0;min-width:0;min-height:30px;padding:4px 8px;border:none;border-radius:7px;background:transparent;
  color:var(--dsw-alias-label-secondary,#52525b);font:inherit;font-size:12px;font-weight:600;line-height:1.25;
  cursor:pointer;white-space:normal}
.dsm-fu-tab:hover:not([disabled]){color:var(--dsw-alias-label-primary,#18181b)}
.dsm-fu-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
.dsm-fu-tab-on{background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#18181b);
  box-shadow:0 1px 2px rgba(9,9,11,.12)}
.dsm-fu-tab[disabled]{opacity:.55;cursor:not-allowed}
.dsm-fu-tabpanel{display:flex;flex-direction:column;gap:6px;min-width:0}
.dsm-fu-filter{height:32px;font-size:12.5px}
.dsm-fu-listbox{display:flex;flex-direction:column;gap:2px;max-height:240px;overflow-y:auto;overscroll-behavior:contain;
  border-radius:8px;outline:none}
.dsm-fu-listbox:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
.dsm-fu-option{display:flex;align-items:flex-start;gap:8px;min-height:40px;padding:7px 8px;border-radius:8px;
  border:1px solid transparent;border-left:2px solid transparent;cursor:pointer;min-width:0;text-align:left}
.dsm-fu-option:hover{background:var(--dsw-alias-bg-layer-2,#f4f4f5)}
.dsm-fu-option-active{background:var(--dsw-alias-bg-layer-2,#f4f4f5);
  border-left-color:var(--dsm-accent-text,#B93E0A)}
.dsm-fu-option-selected{border-color:var(--dsm-accent-border,#C2410C)}
.dsm-fu-option-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
.dsm-fu-option-title{font-size:12.5px;font-weight:600;line-height:1.35;color:var(--dsw-alias-label-primary,#18181b);
  overflow-wrap:anywhere;min-width:0}
.dsm-fu-option-meta{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-secondary,#52525b);overflow-wrap:anywhere}
.dsm-fu-option-check{flex:none;font-size:12px;font-weight:700;color:var(--dsm-accent-text,#B93E0A);line-height:1.4}
.dsm-fu-state{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin:0;padding:8px 2px;font-size:12px;
  line-height:1.45;color:var(--dsw-alias-label-secondary,#52525b)}
.dsm-fu-state-error{color:var(--dsw-alias-state-error-primary,#dc2626)}
.dsm-fu-preview-card{display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:10px;
  border:1px solid var(--dsw-alias-border-l1,#e4e4e7);background:var(--dsw-alias-bg-base,#fff);min-width:0}
.dsm-fu-preview-main{display:flex;flex-direction:column;gap:3px;min-width:0}
.dsm-fu-action-use{align-self:flex-start}
.dsm-fu-attach-btn{display:inline-flex;align-items:center;gap:5px;height:28px;min-height:28px;padding:0 9px;
  font-size:11.5px;font-weight:600;flex:none}
.dsm-fu-textarea{min-height:80px;max-height:200px;resize:none;overflow-y:auto;line-height:1.45;padding:10px;font-size:13px}
.dsm-fu-chips{margin-top:0}
.dsm-fu-hint{margin:0;font-size:11.5px;line-height:1.45;color:var(--dsw-alias-label-secondary,#52525b);overflow-wrap:anywhere}
.dsm-fu-hint-warn{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dsm-fu-dest-path{margin:0;font-size:11px;line-height:1.4;color:var(--dsw-alias-label-secondary,#52525b);
  overflow-wrap:anywhere}
.dsm-fu-timing{margin:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary,#52525b);
  overflow-wrap:anywhere}
.dsm-fu-error{margin:0}
.dsm-fu-drop{outline:2px dashed var(--dsm-accent-text,#B93E0A);outline-offset:-6px}
.dsm-fu-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding-top:10px;flex:none;
  border-top:1px solid var(--dsw-alias-border-l1,#f0f0f1)}
.dsm-fu-foot .dsm-btn,.dsm-fu-foot .dsm-btn-ghost{white-space:normal;text-align:center}
.dsm-fu-submit{min-width:132px;justify-content:center}
@media (prefers-color-scheme:dark){
  .dsm-fu-status-done{color:#86EFAC}
}
@media (pointer:coarse){
  .dsm-fu-action,.dsm-fu-change,.dsm-fu-choose,.dsm-fu-open-latest,.dsm-fu-viewall,.dsm-fu-ready-open{min-height:44px}
  .dsm-fu-tab{min-height:44px}
  .dsm-fu-option{min-height:48px}
  .dsm-fu-attach-btn{min-height:44px;padding:0 12px}
}
@media (max-width:640px){
  .dsm-page-tools{width:100%;margin-left:0}
  .dsm-page-tools .dsm-fu-new{flex:1 1 100%;min-height:44px;justify-content:center;font-size:14px}
  .dsm-page-clear,.dsm-scope-btn,.dsm-fu-action,.dsm-fu-change,.dsm-fu-choose,.dsm-fu-open-latest{min-height:44px}
  .dsm-fu-foot{flex-direction:column;align-items:stretch}
  .dsm-fu-status{flex:1 1 100%}
  .dsm-fu-actions{width:100%;justify-content:flex-start}
  .dsm-fu-ready-open,.dsm-fu-hidden-notice .dsm-link{min-height:44px;font-size:13px}
  .dsm-fu-source-btn{display:inline-flex;align-items:center;min-height:44px;margin:-8px -2px;padding:8px 2px}
  .dsm-fu-dialog{width:100%;max-height:92vh;max-height:92dvh;height:auto;padding:0;gap:0;border-radius:18px 18px 0 0;border-bottom:none}
  .dsm-fu-dialog .dsm-dialog-head{padding:16px 16px 0}
  .dsm-fu-dialog .dsm-dialog-title{font-size:16px}
  .dsm-fu-dialog .dsm-icon-btn{min-width:44px;height:44px}
  .dsm-fu-body{padding:12px 16px 16px;margin:0;overflow-y:auto;flex:1 1 auto;min-height:0}
  .dsm-fu-dialog .dsm-fu-foot{padding:12px 16px max(12px,env(safe-area-inset-bottom));flex-direction:row;
    flex-wrap:wrap;margin:0}
  .dsm-fu-dialog .dsm-fu-foot .dsm-btn-ghost,.dsm-fu-dialog .dsm-fu-foot .dsm-btn{flex:1 1 120px;min-height:44px;justify-content:center}
  .dsm-fu-dialog .dsm-input,.dsm-fu-dialog .dsm-select,.dsm-fu-dialog .dsm-textarea,.dsm-fu-dialog .dsm-fu-filter{font-size:16px}
  .dsm-fu-dialog .dsm-input,.dsm-fu-dialog .dsm-select{height:44px;min-height:44px}
  .dsm-fu-textarea{min-height:88px}
  .dsm-fu-tab{min-height:44px;font-size:13px}
  .dsm-fu-option{min-height:48px;padding:8px}
  .dsm-fu-attach-btn{min-height:44px;padding:0 12px}
  .dsm-fu-dialog .dsm-attach-remove{min-width:44px;height:44px}
  .dsm-fu-sourcecard{padding:8px 10px}
  .dsm-fu-picker{padding:8px}
}
@media (prefers-reduced-motion:reduce){
  .dsm-fu-action,.dsm-fu-option,.dsm-fu-tab,.dsm-page-clear,.dsm-fu-source-btn{transition:none}
}
`

  // ---------------------------------------------------------------- apply

  /**
   * Register the button, the strip, the shortcut and both dictionaries.
   * @param ctx - browser plugin context.
   */
  function apply(ctx) {
    ctx.effect(() => ctx.locale.register(NS, { en: EN, zh: ZH }), 'dsh-scheduled-message: dictionaries')
    const t = ctx.locale.bind(NS)
    // Pages and the sidebar entry are mounted by the platform, not by a
    // localized seat, so they fall back to this translator when props carry none.
    translate = t
    ctx.effect(() => stylesheet(), 'dsh-scheduled-message: styles')

    ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
      name: 'conversation.input.right',
      id: 'dsm-schedule',
      order: 900,
      locale: NS,
      inject: sessionId => ({ dsmSessionId: sessionId }),
    }, ScheduleButton))

    ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
      name: 'conversation.input.dock',
      id: 'dsm-scheduled',
      order: 30,
      locale: NS,
      inject: sessionId => ({ dsmSessionId: sessionId }),
    }, ScheduleDock))

    // A sidebar tab is two registrations sharing one id: the keyed page and the
    // panel-list entry, exactly like DSH's own Automation tasks page.
    ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: PANEL_ID,
      locale: NS,
    }, ScheduledPage))

    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: 11,
      locale: NS,
      label: () => t('panel.label'),
    }, ScheduledIcon))

    // Optional services: each scope runs only when the profile provides it.
    ctx.inject(['sessions'], (scope) => {
      services.sessions = scope.sessions
      return () => {
        services.sessions = undefined
      }
    })

    ctx.inject(['layout'], (scope) => {
      services.layout = scope.layout
      bumpServices()
      return () => {
        services.layout = undefined
        bumpServices()
      }
    })

    // Optional workspace navigation: manual Open and guarded auto-open use it
    // when present; otherwise the UI offers Copy session ID instead.
    ctx.inject(['uiWorkspace'], (scope) => {
      services.uiWorkspace = scope.uiWorkspace
      bumpServices()
      return () => {
        services.uiWorkspace = undefined
        bumpServices()
      }
    })

    // The composer's model seat and the /model popup share one directory; the
    // dialog reads that same selection to know whether the DeepSeek price clock
    // applies. A profile without it simply never shows the notice.
    ctx.inject(['modelDirectories'], (scope) => {
      services.modelDirectories = scope.modelDirectories
      return () => {
        services.modelDirectories = undefined
      }
    })

    ctx.inject(['shortcuts'], (scope) => {
      scope.effect(() => scope.shortcuts.register({
        id: SHORTCUT_ID,
        label: () => t('shortcut.label'),
        aliases: ['schedule', 'later', 'deliver'],
        defaults: Object.fromEntries(SHORTCUT_PROFILES.map(profile => [profile, { code: 'Enter', modifiers: ['alt'] }])),
        regions: ['editable'],
        modals: [],
        resolve(context) {
          if (context.region !== 'editable') return { status: 'pass' }
          const composer = pickComposer()
          if (composer === null) return { status: 'blocked', reason: t('notice.noComposer') }
          if (composer.phase !== 'plain') return { status: 'blocked', reason: t('notice.busy') }
          if (composer.draft.trim().length === 0 && composer.attachments === 0) {
            return { status: 'blocked', reason: t('notice.typeFirst') }
          }
          return {
            status: 'handled',
            run() {
              preferComposer(composer.sessionId)
              composer.open()
            },
          }
        },
      }), 'dsh-scheduled-message: schedule shortcut')
    })
  }

  return {
    name: NS,
    inject: ['slots', 'locale'],
    apply,
    /**
     * Pure decisions and shared constants the hermetic client tests assert on.
     * Not part of the plugin protocol; the platform ignores unknown properties.
     */
    __internals: {
      panelId: PANEL_ID,
      ScheduledPage,
      FollowupDialog,
      FollowupCard,
      // The tab's shared store, so a test can render the page with the rows and
      // finished count a live /list-all answer would have left behind. Test-only.
      allState,
      followupState,
      loadFollowups,
      refreshFollowupsNow,
      setFollowupScope,
      upsertFollowup,
      removeFollowup,
      subscribeFollowups,
      setFollowupWatcher,
      followupListUrl,
      followupSourcesUrl,
      followupActionUrl,
      followupThumbUrl,
      followupErrors: FOLLOWUP_ERROR_KEYS,
      followupFailures: FOLLOWUP_FAILURE_KEYS,
      followupTiming: FOLLOWUP_TIMING_KEYS,
      followupWaiting: FOLLOWUP_WAITING_KEYS,
      followupWaitingPriority: FOLLOWUP_WAITING_PRIORITY,
      normalizeTiming,
      timingHintKey,
      followupErrorText,
      sourceLookupErrorKey,
      safeBoundError,
      normalizeSourceRow,
      sourceTitleOf,
      followupSourceTitle,
      followupDestinationTitle,
      sortSourceRows,
      latestSourceRows,
      searchSourceRows,
      sourceListModel,
      sourceMatchesQuery,
      findWorkspaceById,
      workspaceDisplayOf,
      workspaceTitleIsDuplicate,
      workspaceOptionLabel,
      workspaceInfoForRow,
      sourceWorkspaceLine,
      relativeTimeText,
      sourceDuplicateTitles,
      sourceNeedsShortId,
      attachmentNamesOf,
      followupAttachmentCount,
      followupPreview,
      pickWaitingReason,
      followupView,
      followupStatusText,
      reviewTargetId,
      countFollowupPending,
      countFollowupClearable,
      followupInScope,
      filterFollowupsByScope,
      followupSubmitState,
      followupCreatePayload,
      followupEditPayload,
      followupEditState,
      followupEditDirty,
      mintDraftId,
      pickPreselectedSession,
      autoOpenDecision,
      clearHistoryNotice,
      copyTextToClipboard,
      layoutActivePanelId,
      isEditableElement,
      EditorSheet,
      ScheduleDialog,
      ConfirmDialog,
      AutoContinueControl,
      AutoContinueTag,
      RecordCard,
      DockRow,
      openPanel,
      openTasksPanel,
      panelIcon,
      countText,
      formatBytes,
      clockOf,
      cardModel,
      autoContinueView,
      autoCountLabel,
      groupHeading,
      headingText,
      buildGroups,
      historyTargets: core.historyTargets,
      buildUpdate,
      draftOf,
      draftPayload,
      pendingAttachments,
      createDestination,
      filterTargets,
      sortSessions,
      destinationOf,
      destinationText,
      newConversationTarget,
      destinationChoices,
      destinationUiState,
      targetsCheckState,
      createDestinationMonitor,
      normalizeTargets,
      targetCache,
      loadTargets,
      workspaceForSession,
      settledLabelKey,
      targetKey,
      sameTarget,
      resolveWorkspaceFilter,
      repeatingView,
      listAllUrl,
      clearHistoryUrl,
      rememberOpenSession,
      openSessionId: () => lastOpenSessionId,
      sessionIndexOf,
      errorKeys: ERROR_KEYS,
      setToast,
      clearToast,
      toastFor,
    },
  }
}
