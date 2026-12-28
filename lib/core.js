/**
 * Pure shared logic for dsh-scheduled-message.
 *
 * Everything here is dependency-free and deterministic so the Host half, the
 * browser half and the unit tests agree on one implementation: 12-hour clock
 * conversion, wall-clock to absolute-instant resolution in an explicit IANA
 * zone, validation of a create request, the RRULE text handed to
 * `ctx.schedule.create`, timer chunking and retention pruning.
 *
 * @module dsh-scheduled-message/lib/core
 */

/** Plugin id, locale namespace and browser entry name. */
export const NS = 'dsh-scheduled-message'

/**
 * Durable storage domain name.
 *
 * Storage unit names are narrower than package names: `@deepseek-ai/dsh-storage`
 * matches them against `/^[a-z][a-z0-9_]*$/`, so the package name (which has
 * hyphens) would be refused when the domain is defined.
 */
export const DOMAIN_NAME = 'dsh_scheduled_message'

/** A scheduled instant must be at least this far ahead of the accepted request. */
export const MIN_LEAD_MS = 30_000

/** Longest accepted message text. */
export const MAX_TEXT_CHARS = 200_000

/** Most images accepted in one scheduled message. */
export const MAX_IMAGES = 10

/** Most `pending` records the Host keeps. */
export const MAX_PENDING = 500

/** Longest title accepted by `ctx.schedule.create`. */
export const MAX_TITLE_CHARS = 120

/** `setTimeout` stores its delay in a signed 32-bit integer. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Acceptance later than this after the due instant is reported as accepted late. */
export const LATE_THRESHOLD_MS = 60_000

/** Finished records older than this are pruned. */
export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** Durable record schema the Host writes; v2 adds a delivery target. */
export const DOMAIN_VERSION = 2

/**
 * Earlier record versions this build still opens.
 *
 * A v1 record carries `sessionId` where v2 carries `target`; {@link migrateRecord} and
 * {@link parseRecord} accept that shape, so upgrading the plugin never strands
 * a message that was scheduled before the upgrade.
 */
export const COMPATIBLE_VERSIONS = Object.freeze([1])

/** Every record status, in lifecycle order. */
export const RECORD_STATUSES = Object.freeze(['pending', 'sending', 'sent', 'failed', 'cancelled'])

/** Longest stored diagnostic. */
export const MAX_ERROR_CHARS = 500

/** Fallback per-image cap, used when the caller passes no `imageLimits`. */
export const MAX_IMAGE_BYTES = 5_000_000

/** Fallback cap on every image of one message together, in decoded bytes. */
export const MAX_MESSAGE_IMAGE_BYTES = 20_000_000

/** Settled records a list still shows, in the trailing accepted group. */
export const SENT_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * Two pending messages to one conversation this close together queue behind
 * each other: DSH accepts both, then runs one turn after the other.
 */
export const CONFLICT_WINDOW_MS = 120_000

/** Repeat frequencies the composer offers. */
export const REPEAT_FREQUENCIES = Object.freeze(['daily', 'weekdays', 'weekly', 'monthly'])

/**
 * The prompt an automatic continuation sends. It is product copy, not a
 * localized UI label: changing a locale must never change what the model sees.
 */
export const CONTINUE_PROMPT = 'Continue from where you left off. Review what you have already completed, identify what remains unfinished, and resume the task without repeating completed work. Make sure nothing is missed.'

/** Automatic continuation budgets the compose dialog offers, in order. */
export const AUTO_CONTINUE_CHOICES = Object.freeze([1, 2, 3, 5])

/** Largest budget a record may reach by asking for one more continuation at a time. */
export const AUTO_CONTINUE_MAX_CAP = 10

/** Provider-neutral failure codes treated as a lost or temporarily unavailable connection. */
export const AUTO_CONTINUE_FAILURE_CODES = Object.freeze(['TRANSPORT', 'TIMEOUT', 'STREAM_CLOSED', 'SERVER'])

/**
 * Wait before each automatic continuation, indexed by how many have already
 * been sent. The gap grows so a longer outage is not answered with a tight loop.
 */
export const AUTO_CONTINUE_DELAYS_MS = Object.freeze([15_000, 45_000, 120_000, 300_000, 600_000])

/** Every persisted lifecycle state of an automatic-continuation guard. */
export const AUTO_CONTINUE_STATES = Object.freeze(['armed', 'waiting', 'sending', 'done', 'exhausted', 'stopped'])

const ISO_WEEKDAY_CODES = Object.freeze(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'])

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/

/** Clamp and zero-pad one clock field. */
export function pad2(value) {
  return String(Math.trunc(value)).padStart(2, '0')
}

/**
 * Convert a 24-hour clock hour to the 12-hour face shown in the picker.
 * @param hour24 - hour in 0..23.
 * @returns the 1..12 hour and its meridiem; an out-of-range hour throws.
 */
export function toMeridiem(hour24) {
  if (!Number.isInteger(hour24) || hour24 < 0 || hour24 > 23) throw new RangeError(`hour out of range: ${hour24}`)
  if (hour24 === 0) return { hour12: 12, meridiem: 'AM' }
  if (hour24 < 12) return { hour12: hour24, meridiem: 'AM' }
  if (hour24 === 12) return { hour12: 12, meridiem: 'PM' }
  return { hour12: hour24 - 12, meridiem: 'PM' }
}

/**
 * Convert the picker's 12-hour face back to a 24-hour clock hour.
 * @param hour12 - hour in 1..12.
 * @param meridiem - 'AM' or 'PM'.
 * @returns the 0..23 hour; a malformed input throws.
 */
export function to24Hour(hour12, meridiem) {
  if (!Number.isInteger(hour12) || hour12 < 1 || hour12 > 12) throw new RangeError(`hour out of range: ${hour12}`)
  if (meridiem !== 'AM' && meridiem !== 'PM') throw new RangeError(`meridiem out of range: ${String(meridiem)}`)
  const base = hour12 % 12
  return meridiem === 'PM' ? base + 12 : base
}

/**
 * Render the picker's clock face for a copy line.
 * @param hour12 - hour in 1..12.
 * @param minute - minute in 0..59.
 * @param meridiem - 'AM' or 'PM'.
 * @returns text such as `9:00 AM`.
 */
export function formatClock(hour12, minute, meridiem) {
  return `${hour12}:${pad2(minute)} ${meridiem}`
}

/**
 * Read a strict `YYYY-MM-DD` calendar date without consulting a process zone.
 * @param text - candidate date.
 * @returns the three fields, or null when the text is not a real calendar date.
 */
export function parseLocalDate(text) {
  if (typeof text !== 'string') return null
  const match = ISO_DATE.exec(text)
  if (match === null) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null
  return { year, month, day }
}

/**
 * Whether a name is usable as an IANA zone for `Intl`.
 * @param timeZone - candidate zone name.
 * @returns whether `Intl.DateTimeFormat` accepts it; `UTC` is accepted.
 */
export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || timeZone.length === 0 || timeZone.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

const offsetFormatters = new Map()

function offsetFormatter(timeZone) {
  let formatter = offsetFormatters.get(timeZone)
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    offsetFormatters.set(timeZone, formatter)
  }
  return formatter
}

/**
 * Read the wall clock of one instant in one zone.
 * @param instantMs - epoch milliseconds.
 * @param timeZone - explicit IANA zone.
 * @returns local calendar fields, including the ISO weekday 1..7 (Monday first).
 */
export function localParts(instantMs, timeZone) {
  const parts = offsetFormatter(timeZone).formatToParts(new Date(instantMs))
  const field = (type) => Number(parts.find(part => part.type === type)?.value)
  const year = field('year')
  const month = field('month')
  const day = field('day')
  const hour24 = field('hour')
  const minute = field('minute')
  const second = field('second')
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  return {
    year,
    month,
    day,
    date: `${year}-${pad2(month)}-${pad2(day)}`,
    hour24,
    minute,
    second,
    isoWeekday: weekday === 0 ? 7 : weekday,
  }
}

/**
 * Offset of one zone at one instant, in milliseconds (local minus UTC).
 * @param instantMs - epoch milliseconds.
 * @param timeZone - explicit IANA zone.
 * @returns the offset, positive east of Greenwich.
 */
export function zoneOffsetMs(instantMs, timeZone) {
  const local = localParts(instantMs, timeZone)
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour24, local.minute, local.second)
  return asUtc - Math.floor(instantMs / 1000) * 1000
}

/**
 * Resolve a wall-clock selection in an explicit zone to an absolute instant.
 *
 * The selection is the one the picker shows, so it is interpreted in the
 * browser's zone; the Host only ever sees the resulting absolute instant.
 * A wall clock that a daylight-saving gap removed is refused instead of being
 * shifted silently.
 * @param selection - `date` (`YYYY-MM-DD`), `hour24` (0..23) and `minute` (0..59).
 * @param timeZone - explicit IANA zone.
 * @returns the resolved instant, or a rejection naming the reason.
 */
export function wallClockToInstant(selection, timeZone) {
  if (!isValidTimeZone(timeZone)) return { ok: false, reason: 'invalid-time-zone' }
  const date = parseLocalDate(selection?.date)
  const hour24 = selection?.hour24
  const minute = selection?.minute
  if (date === null) return { ok: false, reason: 'invalid-date' }
  if (!Number.isInteger(hour24) || hour24 < 0 || hour24 > 23) return { ok: false, reason: 'invalid-time' }
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return { ok: false, reason: 'invalid-time' }
  const target = Date.UTC(date.year, date.month - 1, date.day, hour24, minute, 0, 0)
  // Two passes settle zones whose offset at UTC midnight differs from the
  // offset at the resolved instant; a third pass changes nothing.
  let instantMs = target - zoneOffsetMs(target, timeZone)
  instantMs = target - zoneOffsetMs(instantMs, timeZone)
  const check = localParts(instantMs, timeZone)
  if (check.date !== `${date.year}-${pad2(date.month)}-${pad2(date.day)}`
    || check.hour24 !== hour24 || check.minute !== minute) {
    return { ok: false, reason: 'nonexistent-local-time' }
  }
  return { ok: true, instantMs, iso: new Date(instantMs).toISOString() }
}

/**
 * Build the two-line `DTSTART` + `RRULE` text `ctx.schedule.create` accepts.
 *
 * `DTSTART` carries the zone, so the wall clock the user chose is kept across
 * daylight-saving changes and Host zone changes; `BYDAY`/`BYMONTHDAY` project
 * that same wall clock onto the requested cadence.
 * @param options - repeat frequency, first occurrence instant and explicit zone.
 * @returns normalized recurrence text; an unsupported frequency throws.
 */
export function buildRrule({ repeat, instantMs, timeZone }) {
  if (!REPEAT_FREQUENCIES.includes(repeat)) throw new RangeError(`unsupported repeat: ${String(repeat)}`)
  if (!isValidTimeZone(timeZone)) throw new RangeError(`invalid time zone: ${String(timeZone)}`)
  const parts = localParts(instantMs, timeZone)
  const stamp = `${parts.date.replaceAll('-', '')}T${pad2(parts.hour24)}${pad2(parts.minute)}00`
  const start = `DTSTART;TZID=${timeZone}:${stamp}`
  const day = ISO_WEEKDAY_CODES[parts.isoWeekday - 1]
  switch (repeat) {
    case 'daily':
      return `${start}\nRRULE:FREQ=DAILY`
    case 'weekdays':
      return `${start}\nRRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;WKST=MO`
    case 'weekly':
      return `${start}\nRRULE:FREQ=WEEKLY;BYDAY=${day};WKST=MO`
    default:
      return `${start}\nRRULE:FREQ=MONTHLY;BYMONTHDAY=${parts.day}`
  }
}

/**
 * Whether a monthly rule on this day of month skips shorter months.
 * @param dayOfMonth - day 1..31.
 * @returns whether the rule cannot fire in every month.
 */
export function skipsShortMonths(dayOfMonth) {
  return Number.isInteger(dayOfMonth) && dayOfMonth >= 29 && dayOfMonth <= 31
}

/**
 * Compress a message into the one-line title `ctx.schedule.create` requires.
 * @param text - message text.
 * @param max - longest accepted title; 120 by default.
 * @returns a trimmed single line no longer than `max` characters.
 */
export function summariseTitle(text, max = MAX_TITLE_CHARS) {
  const collapsed = String(text ?? '').replace(/\s+/gu, ' ').trim()
  if (collapsed.length === 0) return ''
  if (collapsed.length <= max) return collapsed
  if (max <= 1) return collapsed.slice(0, Math.max(max, 0))
  return `${collapsed.slice(0, max - 1).trimEnd()}…`
}

/**
 * Validate one create request before any durable work happens.
 *
 * Pure: the caller supplies the clock, so the same request validates
 * identically in the browser and in the Host.
 * The body names exactly one destination: the v1 `sessionId`, or a v2
 * `target` that may also open a new conversation at send time. Both or neither
 * is refused instead of being resolved by a fallback, so an old client keeps
 * sending the one shape it always sent.
 * @param payload - untrusted request body.
 * @param nowMs - the accepting clock.
 * @returns normalized content, or a stable rejection code and message.
 */
export function validateCreateRequest(payload, nowMs) {
  const fail = (code, message) => ({ ok: false, code, message })
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return fail('invalid-request', 'The request body must be an object.')
  }
  const { sessionId, dueAt, timeZone } = payload
  const hasSessionId = typeof sessionId === 'string' && sessionId.length > 0
  const hasTarget = payload.target !== undefined && payload.target !== null
  if (hasSessionId && hasTarget) {
    return fail('invalid-request', 'Send either sessionId or target, not both.')
  }
  if (!hasSessionId && !hasTarget) return fail('invalid-session', 'A session id is required.')
  if (typeof dueAt !== 'string' || !ISO_INSTANT.test(dueAt)) {
    return fail('invalid-due-at', 'dueAt must be an absolute ISO instant with an offset or Z.')
  }
  const dueMs = Date.parse(dueAt)
  if (!Number.isFinite(dueMs)) return fail('invalid-due-at', 'dueAt is not a real instant.')
  if (dueMs < nowMs + MIN_LEAD_MS) {
    return fail('too-soon', `Choose a time at least ${Math.round(MIN_LEAD_MS / 1000)} seconds from now.`)
  }
  if (!isValidTimeZone(timeZone)) return fail('invalid-time-zone', 'timeZone must be an IANA zone name or UTC.')

  const target = hasTarget
    ? validateTarget(payload.target)
    : { ok: true, value: { kind: 'session', sessionId } }
  if (target.ok !== true) return fail(target.code, target.message)

  const text = typeof payload.text === 'string' ? payload.text : ''
  if (text.length > MAX_TEXT_CHARS) return fail('text-too-long', `A message may carry at most ${MAX_TEXT_CHARS} characters.`)
  const images = Array.isArray(payload.images) ? payload.images : payload.images === undefined ? [] : null
  if (images === null) return fail('invalid-images', 'images must be an array.')
  if (images.length > MAX_IMAGES) return fail('too-many-images', `A message may carry at most ${MAX_IMAGES} images.`)
  for (const image of images) {
    if (image === null || typeof image !== 'object'
      || typeof image.mediaType !== 'string' || image.mediaType.length === 0
      || typeof image.data !== 'string' || image.data.length === 0) {
      return fail('invalid-images', 'Every image needs a mediaType and base64 data.')
    }
  }
  const rawReceipts = payload.fileReceipts ?? []
  if (!Array.isArray(rawReceipts) || rawReceipts.some(id => typeof id !== 'string' || id.length === 0)) {
    return fail('invalid-files', 'fileReceipts must be a list of receipt ids.')
  }
  const fileReceipts = [...new Set(rawReceipts)]

  const trimmed = text.trim()
  if (trimmed.length === 0 && images.length === 0 && fileReceipts.length === 0) {
    return fail('empty', 'Type a message or attach something first.')
  }

  const repeat = payload.repeat ?? null
  if (repeat !== null && !REPEAT_FREQUENCIES.includes(repeat)) {
    return fail('invalid-repeat', 'repeat must be daily, weekdays, weekly or monthly.')
  }
  if (repeat !== null && (images.length > 0 || fileReceipts.length > 0)) {
    return fail('repeat-with-attachments', "Repeating messages can't include images or files.")
  }
  if (repeat !== null && trimmed.length === 0) {
    return fail('empty', 'A repeating message needs text.')
  }
  // A repeating task is created against one conversation in the Automation
  // service, so it cannot be addressed to one that does not exist yet.
  if (repeat !== null && target.value.kind !== 'session') {
    return fail('repeat-with-new-conversation', 'A repeating message needs an existing conversation.')
  }

  const autoContinue = payload.autoContinue ?? null
  if (autoContinue !== null && (!Number.isInteger(autoContinue) || !AUTO_CONTINUE_CHOICES.includes(autoContinue))) {
    return fail('invalid-auto-continue', 'autoContinue must be one of 1, 2, 3 or 5.')
  }
  if (autoContinue !== null && repeat !== null) {
    return fail('auto-continue-with-repeat', 'Auto-continue is not available for repeating messages.')
  }

  // A staged file receipt is memory-only and belongs to the conversation that
  // uploaded it. A session target is that conversation, so its receipts resolve
  // against its own agent. A new-conversation target opens a different
  // conversation at delivery, so it must name the uploader explicitly; the
  // Host resolves the receipt now and stores only the durable attachment ref.
  const hasSourceSessionId = payload.sourceSessionId !== undefined
  if (hasSourceSessionId && target.value.kind !== 'new') {
    return fail('invalid-request', 'sourceSessionId is only for a new-conversation target.')
  }
  if (hasSourceSessionId && (typeof payload.sourceSessionId !== 'string' || payload.sourceSessionId.length === 0)) {
    return fail('invalid-request', 'sourceSessionId must be a non-empty conversation id.')
  }
  if (target.value.kind === 'new' && fileReceipts.length > 0 && !hasSourceSessionId) {
    return fail('invalid-request', 'A new conversation with attached files needs the conversation that uploaded them.')
  }

  return {
    ok: true,
    value: {
      target: target.value,
      ...(target.value.kind === 'session' ? { sessionId: target.value.sessionId } : {}),
      ...(target.value.kind === 'new' && hasSourceSessionId ? { sourceSessionId: payload.sourceSessionId } : {}),
      dueAt: new Date(dueMs).toISOString(),
      dueMs,
      timeZone,
      text: trimmed,
      images: images.map(image => ({
        mediaType: image.mediaType,
        data: image.data,
        ...(typeof image.name === 'string' && image.name.length > 0 ? { name: image.name } : {}),
      })),
      fileReceipts,
      repeat,
      ...(autoContinue === null ? {} : { autoContinue }),
    },
  }
}

// ---------------------------------------------------------------- record schema v2

const STATUS_SET = new Set(RECORD_STATUSES)

const DRIVE_PATH = /^[A-Za-z]:[\\/]/

const UNC_PATH = /^\\\\/

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalText(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function copyRef(ref) {
  return isPlainObject(ref) ? { ...ref } : ref
}

function migratedRefs(value) {
  if (value === undefined) return []
  return Array.isArray(value) ? value.map(copyRef) : value
}

/** Whether a path looks absolute on POSIX or Windows, so a new conversation can open it. */
function isAbsolutePath(text) {
  if (typeof text !== 'string' || text.length === 0) return false
  return text.startsWith('/') || DRIVE_PATH.test(text) || UNC_PATH.test(text)
}

/** The target a stored record implies: a v2 target as it is, or a v1 session id. */
function migratedTarget(raw) {
  const target = raw.target
  if (isPlainObject(target)) {
    if (target.kind === 'session' && typeof target.sessionId === 'string') {
      return { kind: 'session', sessionId: target.sessionId }
    }
    if (target.kind === 'new') {
      const migrated = { kind: 'new', cwd: typeof target.cwd === 'string' ? target.cwd : '' }
      const workspaceId = optionalText(target.workspaceId)
      if (workspaceId !== undefined) migrated.workspaceId = workspaceId
      const title = optionalText(target.title)
      if (title !== undefined) migrated.title = title
      return migrated
    }
    // A malformed v2 target is kept so parseRecord can reject it loudly instead
    // of the migration inventing a destination.
    return copyRef(target)
  }
  const sessionId = optionalText(raw.sessionId)
  return sessionId === undefined ? undefined : { kind: 'session', sessionId }
}

/**
 * Normalize one persisted automatic-continuation guard.
 *
 * The guard is optional on every record, so version 1 and earlier version 2
 * records without one keep opening unchanged. A stored guard is validated
 * strictly: a budget below the number already used, an unknown state, or a
 * waiting state without a real retry instant would make delivery ambiguous.
 * @param raw - stored autoContinue value.
 * @param maxDetailChars - longest kept diagnostic.
 * @returns the normalized guard, or undefined for an absent/null value.
 */
function normalizeAutoContinue(raw, maxDetailChars) {
  if (raw === undefined || raw === null) return undefined
  if (!isPlainObject(raw)) throw new Error('autoContinue must be an object')
  const { max, attempts, state } = raw
  if (!Number.isInteger(max) || max < 1 || max > AUTO_CONTINUE_MAX_CAP) {
    throw new Error('autoContinue.max must be an integer between 1 and ' + AUTO_CONTINUE_MAX_CAP)
  }
  if (!Number.isInteger(attempts) || attempts < 0 || attempts > max) {
    throw new Error('autoContinue.attempts must be an integer between 0 and autoContinue.max')
  }
  if (!AUTO_CONTINUE_STATES.includes(state)) throw new Error('unknown autoContinue state ' + String(state))
  const guard = { max, attempts, state }
  if (state === 'waiting') {
    if (typeof raw.nextAttemptAt !== 'string' || !Number.isFinite(Date.parse(raw.nextAttemptAt))) {
      throw new Error('a waiting auto-continue needs an absolute nextAttemptAt')
    }
    guard.nextAttemptAt = raw.nextAttemptAt
  }
  if (typeof raw.failureCode === 'string' && raw.failureCode.length > 0) {
    guard.failureCode = raw.failureCode.slice(0, 64)
  }
  if (typeof raw.detail === 'string' && raw.detail.length > 0) {
    guard.detail = raw.detail.slice(0, maxDetailChars)
  }
  return guard
}

/**
 * Bring one stored record up to the v2 shape.
 *
 * v1 stored `sessionId`; v2 stores `target`. The migration derives a session target
 * from a v1 record, keeps an already-v2 target as it is, and fills absent
 * fields with defaults instead of throwing, so a lenient read can never lose a
 * message. `sessionId` always mirrors a `kind: 'session'` target, so a moved record
 * cannot leave a stale id behind; for a `kind: 'new'` target it holds the id of
 * the conversation that was created.
 * @param raw - one stored record, v1 or v2.
 * @returns the v2-shaped record, or null when `raw` is not an object.
 */
export function migrateRecord(raw) {
  if (!isPlainObject(raw)) return null
  const migrated = {
    id: typeof raw.id === 'string' ? raw.id : '',
    dueAt: typeof raw.dueAt === 'string' ? raw.dueAt : '',
    timeZone: optionalText(raw.timeZone) ?? 'UTC',
    text: typeof raw.text === 'string' ? raw.text : '',
    images: migratedRefs(raw.images),
    files: migratedRefs(raw.files),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    status: typeof raw.status === 'string' ? raw.status : 'pending',
  }
  const target = migratedTarget(raw)
  if (target !== undefined) migrated.target = target
  const sessionId = target !== undefined && target.kind === 'session'
    ? target.sessionId
    : optionalText(raw.sessionId)
  if (typeof sessionId === 'string' && sessionId.length > 0) migrated.sessionId = sessionId
  if (typeof raw.sentAt === 'string') migrated.sentAt = raw.sentAt
  if (raw.late !== undefined) migrated.late = Boolean(raw.late)
  if (typeof raw.error === 'string' && raw.error.length > 0) migrated.error = raw.error
  if (raw.autoContinue !== undefined) migrated.autoContinue = raw.autoContinue
  return migrated
}

function requireInstant(record, key) {
  const value = record[key]
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new Error(key + ' must be an absolute instant')
  }
  return value
}

function normalizedRefs(refs, key) {
  if (!Array.isArray(refs)) throw new Error(key + ' must be an array')
  return refs.map((ref) => {
    if (!isPlainObject(ref)) throw new Error(key + ' entries must be objects')
    if (typeof ref.attachmentId !== 'string' || ref.attachmentId.length === 0) {
      throw new Error(key + ' entries need an attachmentId')
    }
    return copyRef(ref)
  })
}

/**
 * Validate and normalize one stored record, accepting both schema shapes.
 *
 * This is the record table's `parse`: the storage layer only ever calls it, so
 * nothing the Host did not write reaches the rest of the plugin. A session
 * target owns the resolved id. An absent `timeZone` and an unknown one both
 * fall back to `UTC`, because a zone tzdata dropped must not make the whole
 * domain unreadable.
 * @param raw - untrusted stored record, v1 or v2.
 * @param options - `maxErrorChars`, the longest kept diagnostic; 500 by default.
 * @returns the normalized v2 record.
 * @throws Error when the record is structurally invalid.
 */
export function parseRecord(raw, options) {
  const maxErrorChars = Number.isInteger(options?.maxErrorChars) && options.maxErrorChars >= 0
    ? options.maxErrorChars
    : MAX_ERROR_CHARS
  const migrated = migrateRecord(raw)
  if (migrated === null) throw new Error('a scheduled message must be an object')
  if (migrated.id.length === 0) throw new Error('id must be a non-empty string')
  if (!STATUS_SET.has(migrated.status)) throw new Error('unknown status ' + migrated.status)
  if (migrated.target === undefined) throw new Error('target is required: a session id or a new-conversation cwd')
  const target = validateTarget(migrated.target)
  if (!target.ok) throw new Error(target.message)
  requireInstant(migrated, 'dueAt')
  requireInstant(migrated, 'createdAt')
  requireInstant(migrated, 'updatedAt')
  const record = {
    id: migrated.id,
    target: target.value,
    dueAt: migrated.dueAt,
    timeZone: isValidTimeZone(migrated.timeZone) ? migrated.timeZone : 'UTC',
    text: migrated.text,
    images: normalizedRefs(migrated.images, 'images'),
    files: normalizedRefs(migrated.files, 'files'),
    createdAt: migrated.createdAt,
    updatedAt: migrated.updatedAt,
    status: migrated.status,
  }
  if (target.value.kind === 'session') record.sessionId = target.value.sessionId
  else if (migrated.sessionId !== undefined) record.sessionId = migrated.sessionId
  if (migrated.sentAt !== undefined) record.sentAt = requireInstant(migrated, 'sentAt')
  if (migrated.late !== undefined) record.late = Boolean(migrated.late)
  if (migrated.error !== undefined) record.error = String(migrated.error).slice(0, maxErrorChars)
  if (migrated.autoContinue !== undefined) {
    const autoContinue = normalizeAutoContinue(migrated.autoContinue, maxErrorChars)
    if (autoContinue !== undefined) record.autoContinue = autoContinue
  }
  return record
}

/**
 * Advance a record's optimistic-concurrency token.
 *
 * The new instant is strictly greater than the previous one, so two writes in
 * the same millisecond cannot compare equal. The caller passes the clock: this
 * is deterministic and never reads `Date` itself.
 * @param previousIso - the record's current `updatedAt`, if any.
 * @param nowMs - the writing clock.
 * @returns an ISO instant strictly later than `previousIso` when that parses.
 */
export function nextUpdatedAt(previousIso, nowMs) {
  const previousMs = Date.parse(previousIso)
  const clockMs = Number.isFinite(nowMs) ? Math.trunc(nowMs) : Number.NaN
  const floorMs = Number.isFinite(previousMs) ? previousMs + 1 : clockMs
  const nextMs = Number.isFinite(clockMs) ? Math.max(clockMs, floorMs) : floorMs
  return new Date(Number.isFinite(nextMs) ? nextMs : 0).toISOString()
}

/**
 * The session a record belongs to today.
 *
 * `sessionId` wins when a `kind: 'new'` record has already created its
 * conversation; otherwise a session target names it. A `kind: 'new'` record
 * that has not fired yet belongs to no session.
 * @param record - a stored record, v1 or v2.
 * @returns the session id, or undefined when there is none yet.
 */
export function resolveSessionId(record) {
  if (!isPlainObject(record)) return undefined
  const sessionId = optionalText(record.sessionId)
  if (sessionId !== undefined) return sessionId
  const target = record.target
  if (isPlainObject(target) && target.kind === 'session') return optionalText(target.sessionId)
  return undefined
}

/**
 * Validate one delivery target shared by create and update.
 *
 * `kind: 'session'` needs an existing conversation; `kind: 'new'` needs an absolute
 * cwd to open the conversation in at send time, plus optional workspace and
 * title hints. Unknown fields are dropped so one target shape reaches storage.
 * @param target - untrusted target.
 * @returns the normalized target, or the stable code `invalid-target`.
 */
export function validateTarget(target) {
  const reject = (message) => ({ ok: false, code: 'invalid-target', message })
  if (!isPlainObject(target)) return reject('target must be an object')
  if (target.kind === 'session') {
    if (typeof target.sessionId !== 'string' || target.sessionId.length === 0) {
      return reject('A session target needs a session id.')
    }
    return { ok: true, value: { kind: 'session', sessionId: target.sessionId } }
  }
  if (target.kind === 'new') {
    if (!isAbsolutePath(target.cwd)) {
      return reject('A new-conversation target needs an absolute cwd.')
    }
    const value = { kind: 'new', cwd: target.cwd }
    for (const key of ['workspaceId', 'title']) {
      if (target[key] === undefined) continue
      if (typeof target[key] !== 'string' || target[key].length === 0) {
        return reject('target.' + key + ' must be a non-empty string')
      }
      value[key] = target[key]
    }
    return { ok: true, value }
  }
  return reject("target.kind must be 'session' or 'new'")
}

/**
 * Estimate the decoded size of base64 data without decoding it.
 * @param data - base64 text, whitespace tolerated.
 * @returns the byte count the encoded payload stands for; 0 for anything else.
 */
export function estimateBase64Bytes(data) {
  if (typeof data !== 'string' || data.length === 0) return 0
  const clean = data.replace(/\s+/gu, '')
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding)
}

function cappedValue(value, fallback) {
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback
}

/**
 * Check message content against the limits one message must respect.
 *
 * Codes, in the order they are reported: `invalid-text`, `text-too-long`,
 * `invalid-images`, `too-many-images`, `image-too-large` (one image over
 * `maxImageBytes`), `images-too-large` (all images over
 * `maxMessageImageBytes`), `invalid-files` (an entry without an `attachmentId`
 * or with negative bytes) and `files-too-large` (over the optional `maxFilesBytes`).
 * @param input - `text`, `images`, `files` and the caller's `limits`.
 * @returns normalized content and its sizes, or a rejection code and message.
 */
export function checkMessageContent(input) {
  return checkContent(isPlainObject(input) ? input : {}, isPlainObject(input) && isPlainObject(input.limits) ? input.limits : {})
}

function checkContent(payload, limits, acceptRefs) {
  const fail = (code, message) => ({ ok: false, code, message })
  const maxTextChars = cappedValue(limits.maxTextChars, MAX_TEXT_CHARS)
  const maxImages = Math.min(
    MAX_IMAGES,
    cappedValue(limits.maxImages, MAX_IMAGES),
    cappedValue(limits.maxImagesPerMessage, MAX_IMAGES),
  )
  const maxImageBytes = cappedValue(limits.maxImageBytes, MAX_IMAGE_BYTES)
  const maxMessageImageBytes = cappedValue(limits.maxMessageImageBytes, MAX_MESSAGE_IMAGE_BYTES)
  const maxFilesBytes = cappedValue(limits.maxFilesBytes, Number.POSITIVE_INFINITY)

  const text = payload.text === undefined ? '' : payload.text
  if (typeof text !== 'string') return fail('invalid-text', 'text must be a string.')
  if (text.length > maxTextChars) {
    return fail('text-too-long', 'A message may carry at most ' + maxTextChars + ' characters.')
  }

  const rawImages = payload.images === undefined ? [] : payload.images
  if (!Array.isArray(rawImages)) return fail('invalid-images', 'images must be an array.')
  if (rawImages.length > maxImages) {
    return fail('too-many-images', 'A message may carry at most ' + maxImages + ' images.')
  }
  const images = []
  let imageBytes = 0
  for (const image of rawImages) {
    const hasData = isPlainObject(image)
      && typeof image.mediaType === 'string' && image.mediaType.length > 0
      && typeof image.data === 'string' && image.data.length > 0
    // A stored record holds attachment refs, not bytes; the merged check may
    // accept one because the bytes live in the attachment store.
    const isStoredRef = acceptRefs && isPlainObject(image)
      && typeof image.attachmentId === 'string' && image.attachmentId.length > 0
    if (!hasData && !isStoredRef) {
      return fail('invalid-images', 'Every image needs a mediaType and base64 data.')
    }
    if (!hasData) {
      images.push({ ...image })
      continue
    }
    const bytes = estimateBase64Bytes(image.data)
    if (bytes > maxImageBytes) {
      return fail('image-too-large', 'An image may hold at most ' + maxImageBytes + ' bytes.')
    }
    imageBytes += bytes
    images.push({
      mediaType: image.mediaType,
      data: image.data,
      ...(optionalText(image.name) === undefined ? {} : { name: image.name }),
    })
  }
  if (imageBytes > maxMessageImageBytes) {
    return fail('images-too-large', 'The images of one message may hold at most ' + maxMessageImageBytes + ' bytes.')
  }

  const rawFiles = payload.files === undefined ? [] : payload.files
  if (!Array.isArray(rawFiles)) return fail('invalid-files', 'files must be an array.')
  const files = []
  let fileBytes = 0
  for (const file of rawFiles) {
    if (!isPlainObject(file) || typeof file.attachmentId !== 'string' || file.attachmentId.length === 0) {
      return fail('invalid-files', 'Every file needs an attachmentId.')
    }
    if (file.bytes !== undefined && (!Number.isFinite(file.bytes) || file.bytes < 0)) {
      return fail('invalid-files', 'file bytes must be a non-negative number.')
    }
    fileBytes += file.bytes === undefined ? 0 : file.bytes
    files.push({ ...file })
  }
  if (fileBytes > maxFilesBytes) {
    return fail('files-too-large', 'A message may carry at most ' + maxFilesBytes + ' bytes of files.')
  }

  return { ok: true, value: { text, images, files, textChars: text.length, imageBytes, fileBytes } }
}

/**
 * Validate everything a create or update may put in one message.
 *
 * One implementation for both paths, so the composer and the editor can never
 * disagree. Limits default to {@link MAX_TEXT_CHARS}, {@link MAX_IMAGES},
 * {@link MAX_IMAGE_BYTES} and {@link MAX_MESSAGE_IMAGE_BYTES}; the caller may
 * narrow any of them, typically from `ctx.attachments.imageLimits`.
 * @param input - `text`, `images`, `files` and `limits`, all optional.
 * @returns normalized content, or code `empty` when nothing would be sent, or
 *   one of the codes {@link checkMessageContent} documents.
 */
function validateContent(payload, limits, acceptRefs) {
  const checked = checkContent(payload, limits, acceptRefs)
  if (!checked.ok) return checked
  const { text, images, files } = checked.value
  if (text.trim().length === 0 && images.length === 0 && files.length === 0) {
    return { ok: false, code: 'empty', message: 'Type a message or attach something first.' }
  }
  return checked
}

export function validateMessageContent(input) {
  const payload = isPlainObject(input) ? input : {}
  const limits = isPlainObject(payload.limits) ? payload.limits : {}
  return validateContent(payload, limits, false)
}

/**
 * Re-check a record after an update was merged into it.
 *
 * An update that only removes attachments and blanks the text is legal on its
 * own, but leaves a message with nothing to send; only the merged record can
 * answer that question. Stored images are attachment refs rather than base64
 * data, so a ref counts as an attachment here; the update path still refuses a
 * new image without bytes.
 * @param record - the record as it would be stored after the update.
 * @param limits - optional tightened content limits.
 * @returns the same result shape as {@link validateMessageContent}.
 */
export function validateMerged(record, limits) {
  const merged = isPlainObject(record) ? record : {}
  return validateContent({
    text: merged.text,
    images: merged.images,
    files: merged.files,
  }, isPlainObject(limits) ? limits : {}, true)
}

function dedupedIds(value) {
  if (!Array.isArray(value)) return null
  if (value.some((id) => typeof id !== 'string' || id.length === 0)) return null
  return [...new Set(value)]
}

/**
 * Validate one `/update` request before the record is touched.
 *
 * Every change field is optional, but at least one must be present and the
 * request must name the record version it was built from, so a stale tab is
 * refused instead of overwriting a newer edit. An empty `text` is accepted
 * here on purpose: only the merged record can say whether the message became
 * empty, and {@link validateMerged} answers that.
 * @param payload - untrusted request body.
 * @param nowMs - the accepting clock.
 * @returns the normalized changes, or a stable rejection code and message:
 *   `invalid-request`, `invalid-id`, `invalid-expected-updated-at`,
 *   `invalid-due-at`, `too-soon`, `invalid-text`, `text-too-long`,
 *   `invalid-target`, the image codes, `invalid-files`,
 *   `invalid-attachment-ids` and `nothing-to-update`.
 */
export function validateUpdateRequest(payload, nowMs) {
  const fail = (code, message) => ({ ok: false, code, message })
  if (!isPlainObject(payload)) return fail('invalid-request', 'The request body must be an object.')
  if (typeof payload.id !== 'string' || payload.id.length === 0) {
    return fail('invalid-id', 'id must be a non-empty string.')
  }
  if (typeof payload.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(payload.expectedUpdatedAt))) {
    return fail('invalid-expected-updated-at', 'expectedUpdatedAt must be the record version you loaded.')
  }
  const value = { id: payload.id, expectedUpdatedAt: payload.expectedUpdatedAt }
  let changes = 0

  if (payload.dueAt !== undefined) {
    if (typeof payload.dueAt !== 'string'
      || !ISO_INSTANT.test(payload.dueAt)
      || !Number.isFinite(Date.parse(payload.dueAt))) {
      return fail('invalid-due-at', 'dueAt must be an absolute ISO instant with an offset or Z.')
    }
    const dueMs = Date.parse(payload.dueAt)
    if (dueMs < nowMs + MIN_LEAD_MS) {
      return fail('too-soon', 'Choose a time at least ' + Math.round(MIN_LEAD_MS / 1000) + ' seconds from now.')
    }
    value.dueAt = new Date(dueMs).toISOString()
    value.dueMs = dueMs
    changes += 1
  }

  if (payload.text !== undefined) {
    if (typeof payload.text !== 'string') return fail('invalid-text', 'text must be a string.')
    if (payload.text.length > MAX_TEXT_CHARS) {
      return fail('text-too-long', 'A message may carry at most ' + MAX_TEXT_CHARS + ' characters.')
    }
    value.text = payload.text.trim()
    changes += 1
  }

  if (payload.target !== undefined) {
    const target = validateTarget(payload.target)
    if (!target.ok) return fail(target.code, target.message)
    value.target = target.value
    changes += 1
  }

  if (payload.addImages !== undefined) {
    const images = checkContent({ images: payload.addImages }, {})
    if (!images.ok) return images
    if (images.value.images.length > 0) {
      value.addImages = images.value.images
      changes += 1
    }
  }

  if (payload.addFileIds !== undefined) {
    const ids = dedupedIds(payload.addFileIds)
    if (ids === null) return fail('invalid-files', 'addFileIds must be a list of attachment ids.')
    if (ids.length > 0) {
      value.addFileIds = ids
      changes += 1
    }
  }

  if (payload.removeAttachmentIds !== undefined) {
    const ids = dedupedIds(payload.removeAttachmentIds)
    if (ids === null) return fail('invalid-attachment-ids', 'removeAttachmentIds must be a list of attachment ids.')
    if (ids.length > 0) {
      value.removeAttachmentIds = ids
      changes += 1
    }
  }

  if (payload.autoContinue !== undefined) {
    const max = payload.autoContinue
    if (max !== null && (!Number.isInteger(max) || !AUTO_CONTINUE_CHOICES.includes(max))) {
      return fail('invalid-auto-continue', 'autoContinue must be null, 1, 2, 3 or 5.')
    }
    value.autoContinue = max
    changes += 1
  }

  if (changes === 0) return fail('nothing-to-update', 'Change the time, the message or the destination first.')
  return { ok: true, value }
}

/**
 * Whether one failed model turn is the kind automatic continuation answers.
 * @param code - provider-neutral failure code from the turn's durable ending.
 * @returns true for transport loss, idle timeout, a closed stream or a server outage.
 */
export function isAutoContinueFailure(code) {
  return typeof code === 'string' && AUTO_CONTINUE_FAILURE_CODES.includes(code)
}

/**
 * Backoff before the next automatic continuation.
 * @param attemptsSent - automatic continuations already sent for this record.
 * @returns a delay in milliseconds; later attempts wait longer.
 */
export function autoContinueRetryDelayMs(attemptsSent) {
  const index = Number.isInteger(attemptsSent) && attemptsSent >= 0 ? attemptsSent : 0
  return AUTO_CONTINUE_DELAYS_MS[Math.min(index, AUTO_CONTINUE_DELAYS_MS.length - 1)]
}

/**
 * Whether a delivered record still has an automatic-continuation obligation.
 *
 * `exhausted` stays here on purpose: the budget is spent, but the task needs
 * the user's decision, so it must remain visible and must not be swept away as
 * finished history. `done` and `stopped` are settled.
 * @param record - one stored record.
 * @returns true while the guard is armed, retrying, sending or awaiting attention.
 */
export function autoContinueUnresolved(record) {
  if (!isPlainObject(record) || record.status !== 'sent') return false
  const state = record.autoContinue?.state
  return state === 'armed' || state === 'waiting' || state === 'sending' || state === 'exhausted'
}

/**
 * The next automatic continuation instant among stored records.
 * @param records - every stored record.
 * @returns the earliest `waiting` guard's record, if any.
 */
export function earliestAutoContinue(records) {
  let best
  let bestMs = Number.POSITIVE_INFINITY
  for (const record of Array.isArray(records) ? records : []) {
    const auto = record?.autoContinue
    if (record?.status !== 'sent' || auto?.state !== 'waiting') continue
    const atMs = Date.parse(auto.nextAttemptAt)
    if (!Number.isFinite(atMs)) continue
    if (atMs < bestMs) {
      best = record
      bestMs = atMs
    }
  }
  return best
}

/**
 * Pick the record that must be delivered first.
 * @param records - every stored record.
 * @returns the earliest `pending` (or crash-left `sending`) record, if any.
 */
export function earliestPending(records) {
  let best
  let bestMs = Number.POSITIVE_INFINITY
  for (const record of records) {
    if (record.status !== 'pending' && record.status !== 'sending') continue
    const dueMs = Date.parse(record.dueAt)
    if (!Number.isFinite(dueMs)) continue
    if (dueMs < bestMs) {
      best = record
      bestMs = dueMs
    }
  }
  return best
}

/**
 * Clamp the wait for one due instant to what `setTimeout` can hold.
 * @param dueMs - target instant.
 * @param nowMs - current instant.
 * @returns a non-negative delay no larger than {@link MAX_TIMER_DELAY_MS}.
 */
export function timerDelay(dueMs, nowMs) {
  const remaining = dueMs - nowMs
  if (!Number.isFinite(remaining)) return MAX_TIMER_DELAY_MS
  return Math.min(Math.max(Math.round(remaining), 0), MAX_TIMER_DELAY_MS)
}

/**
 * Resolve a disposable `timeout(callback, delay)` helper across DSH timer APIs.
 *
 * DSH 0.4.0-rc.1's `@deepseek-ai/cordis-plugin-timer` registers the service as
 * `std:timer`, and Cordis 4.3 refuses undeclared property reads such as
 * `ctx.timer` or `ctx.get('timer')` from a child scope. Prefer the legacy
 * `ctx.timer` where available (older DSH and test harnesses), then the
 * `ctx.timeout` mixin, then a disposable `setTimeout` bound to `ctx.effect`.
 * @param ctx - Host context that owns the timer helpers.
 * @returns an object with a disposable `timeout` method.
 */
export function timerOf(ctx) {
  try {
    const legacy = ctx?.timer
    if (typeof legacy?.timeout === 'function') return legacy
  } catch { /* undeclared service on Cordis 4.3 */ }
  try {
    if (typeof ctx?.timeout === 'function') return { timeout: (callback, delay) => ctx.timeout(callback, delay) }
  } catch { /* no mixin */ }
  const effect = typeof ctx?.effect === 'function' ? (run) => ctx.effect(run) : (run) => run()
  return {
    timeout(callback, delay) {
      let dispose
      let fired = false
      dispose = effect(() => {
        const timer = setTimeout(() => {
          if (fired) return
          fired = true
          if (typeof dispose === 'function') dispose()
          callback()
        }, delay)
        return () => clearTimeout(timer)
      })
      return typeof dispose === 'function' ? dispose : () => { fired = true }
    },
  }
}

/**
 * Whether a delivery happened long enough after its due instant to be reported late.
 * @param dueMs - the instant the message was due.
 * @param deliveredMs - the instant delivery settled.
 * @returns whether the delivery is late by more than {@link LATE_THRESHOLD_MS}.
 */
export function isLate(dueMs, deliveredMs) {
  return Number.isFinite(dueMs) && deliveredMs - dueMs > LATE_THRESHOLD_MS
}

/**
 * Choose the finished records that retention should drop. A delivered record
 * whose auto-continue guard is still unresolved is not finished and is kept.
 * @param records - every stored record.
 * @param nowMs - current instant.
 * @returns ids of finished records older than {@link RETENTION_MS}.
 */
export function pruneTargets(records, nowMs) {
  const ids = []
  for (const record of records) {
    if (record.status !== 'sent' && record.status !== 'cancelled') continue
    if (autoContinueUnresolved(record)) continue
    const settledMs = Date.parse(record.sentAt ?? record.updatedAt ?? record.createdAt)
    if (!Number.isFinite(settledMs)) continue
    if (nowMs - settledMs > RETENTION_MS) ids.push(record.id)
  }
  return ids
}

/**
 * Choose every finished record, whatever its age. Delivered records whose
 * auto-continue guard is armed, waiting, sending or exhausted are unfinished
 * work and are excluded until the guard is done or stopped.
 *
 * This is what the scheduled tab's Clear history button removes: entries that
 * already settled, either delivered (`sent`) or given up (`cancelled`).
 * Waiting work is never in this set — a `pending` record still has to be sent, a
 * crash-left `sending` record is unresolved, and a `failed` record is waiting for
 * Retry — so clearing history can never cancel a message or hide one that still
 * needs attention. Conversations and Automation tasks are not touched: these are
 * list entries in the plugin's own store, not the messages they delivered.
 * @param records - every stored record.
 * @returns ids of the settled records, in store order.
 */
export function historyTargets(records) {
  const ids = []
  if (!Array.isArray(records)) return ids
  for (const record of records) {
    if (!isPlainObject(record)) continue
    if (record.status !== 'sent' && record.status !== 'cancelled') continue
    if (autoContinueUnresolved(record)) continue
    if (typeof record.id !== 'string' || record.id.length === 0) continue
    ids.push(record.id)
  }
  return ids
}

/**
 * Count the records a session's composer strip should show.
 * @param records - records for one session.
 * @param nowMs - current instant.
 * @returns how many are still scheduled and when the next one fires.
 */
export function pendingSummary(records, nowMs) {
  let pending = 0
  let nextMs = Number.POSITIVE_INFINITY
  for (const record of records) {
    if (record.status !== 'pending') continue
    pending += 1
    const dueMs = Date.parse(record.dueAt)
    if (Number.isFinite(dueMs) && dueMs < nextMs) nextMs = dueMs
  }
  return { pending, nextDueMs: Number.isFinite(nextMs) ? nextMs : null, nowMs }
}

// ---------------------------------------------------------------- scheduled tab

function localDayNumber(parts) {
  return Math.round(Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000)
}

/**
 * Name the day one instant falls on, relative to now, in one explicit zone.
 *
 * Days are compared as local calendar dates, never as elapsed time, so a
 * daylight-saving day of 23 or 25 hours still counts as one day. `weekday`
 * covers the six days after today (tomorrow has its own name); anything older
 * or further out is a plain `date`.
 * @param instantMs - the instant to place.
 * @param nowMs - the reference instant.
 * @param timeZone - explicit IANA zone; an unknown zone falls back to UTC.
 * @returns the kind, the local `YYYY-MM-DD` date and the ISO weekday 1..7.
 */
export function dayLabel(instantMs, nowMs, timeZone) {
  if (!Number.isFinite(instantMs) || !Number.isFinite(nowMs)) {
    throw new RangeError('dayLabel needs finite instants')
  }
  const zone = isValidTimeZone(timeZone) ? timeZone : 'UTC'
  const at = localParts(instantMs, zone)
  const now = localParts(nowMs, zone)
  const delta = localDayNumber(at) - localDayNumber(now)
  const kind = delta === 0 ? 'today' : delta === 1 ? 'tomorrow' : delta >= 2 && delta <= 6 ? 'weekday' : 'date'
  return { kind, date: at.date, isoWeekday: at.isoWeekday }
}

function compareInstants(left, right) {
  const leftMs = Date.parse(left)
  const rightMs = Date.parse(right)
  const first = Number.isFinite(leftMs) ? leftMs : Number.POSITIVE_INFINITY
  const second = Number.isFinite(rightMs) ? rightMs : Number.POSITIVE_INFINITY
  if (first === second) return 0
  return first < second ? -1 : 1
}

/**
 * Order records by when they are due: `dueAt`, then `createdAt`, then `id`.
 * The original order breaks any remaining tie, so the sort is stable and never
 * shuffles rows between refreshes. An unparsable instant sorts last.
 * @param records - records to order; anything else yields an empty list.
 * @returns a new array, leaving the input untouched.
 */
export function sortPendingRecords(records) {
  const rows = Array.isArray(records) ? records.map((record, index) => ({ record, index })) : []
  rows.sort((left, right) => {
    const byDue = compareInstants(left.record?.dueAt, right.record?.dueAt)
    if (byDue !== 0) return byDue
    const byCreated = compareInstants(left.record?.createdAt, right.record?.createdAt)
    if (byCreated !== 0) return byCreated
    const leftId = String(left.record?.id ?? '')
    const rightId = String(right.record?.id ?? '')
    if (leftId !== rightId) return leftId < rightId ? -1 : 1
    return left.index - right.index
  })
  return rows.map((row) => row.record)
}

/**
 * The pending records a new message would queue behind.
 *
 * DSH accepts a prompt into one conversation's queue and runs the turns one at
 * a time, so a second message due at the same instant waits for the first one to
 * finish. Two messages further apart than {@link CONFLICT_WINDOW_MS} are not
 * reported: a turn almost always ends inside that window.
 *
 * Only a `kind: 'session'` target conflicts — a `kind: 'new'` record opens its
 * own conversation and queues behind nothing. The record being edited is
 * excluded, so an editor never warns about itself.
 * @param candidate - the `{ id?, target, dueAt }` about to be scheduled.
 * @param records - every record the caller already holds.
 * @param windowMs - how close two due instants must be; {@link CONFLICT_WINDOW_MS} by default.
 * @returns the conflicting records, possibly none.
 */
export function sameConversationConflict(candidate, records, windowMs) {
  const target = isPlainObject(candidate?.target) ? candidate.target : null
  if (target === null || target.kind !== 'session') return []
  const sessionId = optionalText(target.sessionId)
  if (sessionId === undefined) return []
  const dueMs = Date.parse(candidate?.dueAt)
  if (!Number.isFinite(dueMs)) return []
  const window = Number.isFinite(windowMs) && windowMs >= 0 ? windowMs : CONFLICT_WINDOW_MS
  const selfId = optionalText(candidate?.id)
  const found = []
  for (const record of Array.isArray(records) ? records : []) {
    if (!isPlainObject(record) || record.status !== 'pending') continue
    if (selfId !== undefined && record.id === selfId) continue
    const other = record.target
    if (!isPlainObject(other) || other.kind !== 'session' || other.sessionId !== sessionId) continue
    const otherMs = Date.parse(record.dueAt)
    if (!Number.isFinite(otherMs)) continue
    if (Math.abs(otherMs - dueMs) <= window) found.push(record)
  }
  return found
}

function settledMsOf(record) {
  return Date.parse(record.sentAt ?? record.updatedAt ?? record.createdAt)
}

/**
 * Group the records the Scheduled tab lists into day sections.
 *
 * Delivered records with an unresolved auto-continue guard form the leading
 * `autoContinue` group, ordered by original `dueAt`. Pending, sending and
 * failed records become one group per local day, ordered by day and then by
 * `dueAt` ascending. Other settled records (`sent` and `cancelled`) whose
 * settle time is within the last {@link SENT_WINDOW_MS} form one trailing
 * group of kind `sent`, newest first; its `date` is null because a rolling
 * window has none. Rows are the records themselves: the client formats.
 * @param records - every record the list has.
 * @param nowMs - the reference instant for the day labels and the window.
 * @param timeZone - the zone the reader's day boundaries follow.
 * @returns ordered '{ kind, date, rows }' groups.
 */
export function groupRecords(records, nowMs, timeZone) {
  const rows = Array.isArray(records) ? records : []
  const byDate = new Map()
  const sent = []
  const autoContinue = []
  for (const record of rows) {
    if (!isPlainObject(record)) continue
    if (autoContinueUnresolved(record)) {
      autoContinue.push(record)
      continue
    }
    if (record.status === 'sent' || record.status === 'cancelled') {
      const settledMs = settledMsOf(record)
      if (Number.isFinite(settledMs) && settledMs >= nowMs - SENT_WINDOW_MS) sent.push(record)
      continue
    }
    if (record.status !== 'pending' && record.status !== 'sending' && record.status !== 'failed') continue
    const dueMs = Date.parse(record.dueAt)
    if (!Number.isFinite(dueMs)) continue
    const label = dayLabel(dueMs, nowMs, timeZone)
    const group = byDate.get(label.date)
    if (group === undefined) byDate.set(label.date, { kind: label.kind, date: label.date, rows: [record] })
    else group.rows.push(record)
  }
  const groups = [...byDate.values()]
    .sort((left, right) => (left.date < right.date ? -1 : left.date > right.date ? 1 : 0))
  for (const group of groups) group.rows = sortPendingRecords(group.rows)
  const ordered = []
  if (autoContinue.length > 0) {
    autoContinue.sort((left, right) => compareInstants(left.dueAt, right.dueAt))
    ordered.push({ kind: 'autoContinue', date: null, rows: autoContinue })
  }
  ordered.push(...groups)
  if (sent.length > 0) {
    sent.sort((left, right) => {
      const bySettled = settledMsOf(right) - settledMsOf(left)
      return bySettled === 0 ? compareInstants(left.createdAt, right.createdAt) : bySettled
    })
    ordered.push({ kind: 'sent', date: null, rows: sent })
  }
  return ordered
}

/**
 * Count the messages that still have to be sent, for the sidebar badge.
 * @param records - records from any scope.
 * @returns how many are `pending` or crash-left `sending`.
 */
export function countPending(records) {
  if (!Array.isArray(records)) return 0
  let count = 0
  for (const record of records) {
    if (isPlainObject(record) && (record.status === 'pending' || record.status === 'sending')) count += 1
  }
  return count
}

/**
 * Format one due instant for the summary line and the strip.
 * @param instantMs - the instant to render.
 * @param locale - BCP 47 locale tag.
 * @param timeZone - explicit zone used for display.
 * @returns text such as `Fri, 14 Nov, 9:00 am`; a formatter failure falls back to ISO.
 */
export function describeDue(instantMs, locale, timeZone) {
  // A caller that is still loading has no instant yet. Returning an empty
  // string keeps a render alive: the old fallback called toISOString() on an
  // invalid Date, which throws and takes the whole view down with it.
  if (!Number.isFinite(instantMs)) return ''
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone,
    }).format(new Date(instantMs))
  } catch {
    try {
      return new Date(instantMs).toISOString()
    } catch {
      return ''
    }
  }
}

/**
 * Format one zone's label for a copy line.
 * @param instantMs - the instant whose offset should be labelled.
 * @param locale - BCP 47 locale tag.
 * @param timeZone - explicit zone.
 * @returns the zone's long name when available, else its IANA name.
 */
export function describeZone(instantMs, locale, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'long' }).formatToParts(new Date(instantMs))
    const name = parts.find(part => part.type === 'timeZoneName')?.value
    return typeof name === 'string' && name.length > 0 ? name : timeZone
  } catch {
    return timeZone
  }
}

// ---------------------------------------------------------------- DeepSeek price clock

/**
 * DeepSeek's peak-price windows as UTC minutes since midnight.
 *
 * DeepSeek documents the rule verbatim: "Off-peak rates are half of the peak
 * rates. Peak hours are 01:00 - 04:00 and 06:00 - 10:00 UTC, Monday through
 * Friday, excluding Chinese public holidays. All other hours are off-peak,
 * including weekends and Chinese public holidays in full."
 * (https://api-docs.deepseek.com/quick_start/pricing, read 2026-11-14.)
 *
 * Chinese public holidays are not modelled: the notice speaks about the
 * weekday clock, which is right for every ordinary working week.
 */
export const DEEPSEEK_PEAK_UTC_MINUTES = Object.freeze([[60, 240], [360, 600]])

/**
 * Whether one instant is billed at DeepSeek's standard (peak) rate.
 * @param instantMs - epoch milliseconds.
 * @returns whether the instant sits inside a weekday peak window.
 */
export function isDeepSeekPeak(instantMs) {
  if (!Number.isFinite(instantMs)) return false
  const instant = new Date(instantMs)
  const weekday = instant.getUTCDay()
  if (weekday === 0 || weekday === 6) return false
  const minutes = instant.getUTCHours() * 60 + instant.getUTCMinutes()
  return DEEPSEEK_PEAK_UTC_MINUTES.some(([start, end]) => minutes >= start && minutes < end)
}

/**
 * Whether a model id belongs to the DeepSeek family, whose clock is priced.
 * @param modelName - provider model id, e.g. `deepseek-v4.1-flash`.
 * @returns whether the name contains `deepseek`, case-insensitively.
 */
export function isDeepSeekModel(modelName) {
  return typeof modelName === 'string' && /deepseek/i.test(modelName)
}

/**
 * Render both peak windows in the reader's zone, e.g. `09:00–12:00 / 14:00–18:00`.
 * A zone west of UTC shows a window on the neighbouring date, which is
 * correct: the boundaries are instants, not wall-clock times.
 * @param instantMs - the instant whose UTC date anchors the windows.
 * @param timeZone - explicit IANA zone used for display.
 * @returns the two windows joined by ` / `.
 */
export function describePeakWindows(instantMs, timeZone) {
  const at = Number.isFinite(instantMs) ? instantMs : Date.now()
  const stamp = new Date(at)
  const dayStart = Date.UTC(stamp.getUTCFullYear(), stamp.getUTCMonth(), stamp.getUTCDate())
  const zone = isValidTimeZone(timeZone) ? timeZone : 'UTC'
  const clock = (ms) => {
    try {
      return new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone,
      }).format(new Date(ms))
    } catch {
      return new Date(ms).toISOString().slice(11, 16)
    }
  }
  return DEEPSEEK_PEAK_UTC_MINUTES
    .map(([start, end]) => `${clock(dayStart + start * 60_000)}–${clock(dayStart + end * 60_000)}`)
    .join(' / ')
}

/**
 * The peak-window notice the dialog shows, or `null` when it does not apply.
 *
 * One rule, decided in one place: only a DeepSeek model is billed on this
 * clock, and only a chosen instant inside a peak window is worth mentioning.
 * @param options - chosen instant, model id and display zone.
 * @returns `{ windows }` with the windows in the reader's zone, or `null`.
 */
export function deepSeekPeakNotice({ instantMs, modelName, timeZone } = {}) {
  if (!isDeepSeekModel(modelName)) return null
  if (!isDeepSeekPeak(instantMs)) return null
  return { windows: describePeakWindows(instantMs, timeZone) }
}

// ---------------------------------------------------------------- follow-up sessions

/**
 * Durable storage domain for queued follow-up sessions.
 *
 * It is deliberately separate from {@link DOMAIN_NAME}: existing scheduled
 * messages, their v1/v2 records and their statuses stay untouched, and an old
 * client clearing history cannot delete rows it does not understand.
 */
export const FOLLOWUP_DOMAIN_NAME = 'dsh_scheduled_message_followups'

/** Schema version of the follow-up domain. */
export const FOLLOWUP_DOMAIN_VERSION = 1

/** Table inside {@link FOLLOWUP_DOMAIN_NAME}. */
export const FOLLOWUP_TABLE = 'followups'

/** Every follow-up status, in lifecycle order. */
export const FOLLOWUP_STATUSES = Object.freeze(['waiting', 'firing', 'started', 'failed', 'cancelled'])

/** Quiet time a source and its live descendants must stay finished before a claim. */
export const FOLLOWUP_STABILITY_WINDOW_MS = 3_000

/** Most `waiting` and `firing` follow-ups the Host keeps at once. */
export const FOLLOWUP_MAX_PENDING = 100

/** How long an accepted or cancelled follow-up stays in the recent-history group. */
export const FOLLOWUP_HISTORY_MS = 24 * 60 * 60 * 1000

/** How long a started or cancelled follow-up may remain before pruning. */
export const FOLLOWUP_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** Longest stored diagnostic on a followed-up record. */
export const FOLLOWUP_MAX_ERROR_CHARS = 500

/** Prefix of the idempotent prompt request id: prefix + `executionId`. */
export const FOLLOWUP_REQUEST_PREFIX = 'dsm-followup-'

/** Longest failure category kept on a failed record. */
export const FOLLOWUP_MAX_FAILURE_CODE_CHARS = 64

/** Every action {@link transitionFollowup} understands. */
export const FOLLOWUP_ACTIONS = Object.freeze([
  'claim', 'complete', 'accept', 'markPromptAccepted', 'reconcileSession', 'fail', 'retry', 'cancel', 'dismiss',
])

const FOLLOWUP_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const FOLLOWUP_PROPOSED_PATTERN = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const FOLLOWUP_DIGEST_PATTERN = /^[0-9a-f]{64}$/

const FOLLOWUP_RECOVERY_ACTIONS = Object.freeze(['retry', 'review'])

const SHA256_K = Object.freeze([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

/**
 * SHA-256 of one text, UTF-8 encoded. Pure JavaScript so the browser bundle
 * gets the same digest as the Host without importing `node:crypto`.
 * @param text - text to hash.
 * @returns the lowercase hex digest.
 */
function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text)
  const total = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(total)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const bitLength = bytes.length * 8
  const view = new DataView(padded.buffer)
  view.setUint32(total - 8, Math.floor(bitLength / 0x1_0000_0000))
  view.setUint32(total - 4, bitLength >>> 0)
  const hash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  const words = new Array(64)
  const rotate = (value, bits) => ((value >>> bits) | (value << (32 - bits))) >>> 0
  for (let offset = 0; offset < total; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      const at = offset + index * 4
      words[index] = ((padded[at] << 24) | (padded[at + 1] << 16) | (padded[at + 2] << 8) | padded[at + 3]) >>> 0
    }
    for (let index = 16; index < 64; index += 1) {
      const s0 = (rotate(words[index - 15], 7) ^ rotate(words[index - 15], 18) ^ (words[index - 15] >>> 3)) >>> 0
      const s1 = (rotate(words[index - 2], 17) ^ rotate(words[index - 2], 19) ^ (words[index - 2] >>> 10)) >>> 0
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = hash
    for (let index = 0; index < 64; index += 1) {
      const s1 = (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) >>> 0
      const choice = ((e & f) ^ (~e & g)) >>> 0
      const temp1 = (h + s1 + choice + SHA256_K[index] + words[index]) >>> 0
      const s0 = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) >>> 0
      const majority = ((a & b) ^ (a & c) ^ (b & c)) >>> 0
      const temp2 = (s0 + majority) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    hash[0] = (hash[0] + a) >>> 0
    hash[1] = (hash[1] + b) >>> 0
    hash[2] = (hash[2] + c) >>> 0
    hash[3] = (hash[3] + d) >>> 0
    hash[4] = (hash[4] + e) >>> 0
    hash[5] = (hash[5] + f) >>> 0
    hash[6] = (hash[6] + g) >>> 0
    hash[7] = (hash[7] + h) >>> 0
  }
  return hash.map(word => word.toString(16).padStart(8, '0')).join('')
}

/**
 * Deterministic submission digest for one normalized create request.
 *
 * The canonical form is a JSON array of the semantic fields in a fixed order:
 * `sourceSessionId`, `targetWorkspaceId`, `text`, every image's
 * `[mediaType, data, name|null]` in order, the sorted unique `fileIds`, and
 * `timeZone`. The submission `id` is the record key and is excluded, as are
 * timestamps and unknown fields. Reordering `fileIds` is non-semantic and
 * yields the same digest; image order is kept because the message shows it.
 * @param normalized - a value from {@link validateFollowupCreate}, or the same semantic fields.
 * @returns the lowercase hex SHA-256 digest.
 */
export function followupDigest(normalized) {
  const input = isPlainObject(normalized) ? normalized : {}
  const images = Array.isArray(input.images) ? input.images : []
  const fileIds = Array.isArray(input.fileIds) ? input.fileIds : []
  const canonical = JSON.stringify([
    typeof input.sourceSessionId === 'string' ? input.sourceSessionId : '',
    typeof input.targetWorkspaceId === 'string' ? input.targetWorkspaceId : '',
    typeof input.text === 'string' ? input.text : '',
    images.map(image => [
      typeof image?.mediaType === 'string' ? image.mediaType : '',
      typeof image?.data === 'string' ? image.data : '',
      typeof image?.name === 'string' && image.name.length > 0 ? image.name : null,
    ]),
    [...new Set(fileIds.filter(id => typeof id === 'string'))].sort(),
    typeof input.timeZone === 'string' ? input.timeZone : '',
  ])
  return sha256Hex(canonical)
}

function followupUuid(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim().toLowerCase()
  return FOLLOWUP_UUID_PATTERN.test(text) ? text : undefined
}

function followupProposed(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim().toLowerCase()
  return FOLLOWUP_PROPOSED_PATTERN.test(text) ? text : undefined
}

function followupTrimmedId(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text.length > 0 ? text : undefined
}

function followupErrorText(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Build the immutable proposed session id for one execution.
 * @param executionId - a UUID minted by the Host.
 * @returns `session-<uuid>`; throws for anything that is not a UUID.
 */
export function followupProposedSessionId(executionId) {
  const id = followupUuid(executionId)
  if (id === undefined) throw new Error('a proposed session needs a UUID')
  return 'session-' + id
}

/**
 * The idempotent prompt request id for one follow-up execution.
 * @param recordOrExecutionId - a stored follow-up record or its `executionId`.
 * @returns exactly `dsm-followup-` + `executionId`.
 */
export function followupRequestId(recordOrExecutionId) {
  const executionId = typeof recordOrExecutionId === 'string'
    ? recordOrExecutionId
    : isPlainObject(recordOrExecutionId) ? recordOrExecutionId.executionId : undefined
  if (typeof executionId !== 'string' || executionId.trim().length === 0) {
    throw new Error('executionId is required for a follow-up request id')
  }
  return FOLLOWUP_REQUEST_PREFIX + executionId
}

/**
 * Validate and normalize one `POST /followups/create` request.
 *
 * Pure and independent of the clock: a replay of the same submission validates
 * to the same value and {@link followupDigest} at any later time. Unlike the
 * scheduled-message create path there is no default source or workspace; both
 * must be concrete, and the destination is never inferred from the source.
 * @param payload - untrusted request body.
 * @param nowMs - accepting clock; accepted for signature parity, unused because no field depends on it.
 * @returns normalized input with `submissionDigest`, or `{ ok: false, code, message }`.
 */
export function validateFollowupCreate(payload, nowMs) {
  void nowMs
  const fail = (code, message) => ({ ok: false, code, message })
  if (!isPlainObject(payload)) return fail('invalid-request', 'The request body must be an object.')
  const id = followupUuid(payload.id)
  if (id === undefined) return fail('invalid-id', 'id must be a UUID.')
  const sourceSessionId = followupTrimmedId(payload.sourceSessionId)
  if (sourceSessionId === undefined) {
    return fail('invalid-source-session-id', 'sourceSessionId must be a concrete session id.')
  }
  const targetWorkspaceId = followupTrimmedId(payload.targetWorkspaceId)
  if (targetWorkspaceId === undefined) {
    return fail('invalid-target-workspace-id', 'targetWorkspaceId must be a concrete workspace id.')
  }
  if (!isValidTimeZone(payload.timeZone)) {
    return fail('invalid-time-zone', 'timeZone must be an IANA zone name or UTC.')
  }
  const rawText = payload.text === undefined ? '' : payload.text
  if (typeof rawText !== 'string') return fail('invalid-text', 'text must be a string.')
  if (rawText.length > MAX_TEXT_CHARS) {
    return fail('text-too-long', 'A message may carry at most ' + MAX_TEXT_CHARS + ' characters.')
  }
  const text = rawText.trim()

  const checkedImages = checkContent({ images: payload.images }, {}, false)
  if (!checkedImages.ok) return fail(checkedImages.code, checkedImages.message)
  const images = checkedImages.value.images

  // Upload receipts and staged file objects die with their tab or session;
  // a follow-up stores only durable refs, so it accepts only staging ids here.
  for (const key of ['fileReceipts', 'files']) {
    const legacy = payload[key]
    if (legacy === undefined || legacy === null) continue
    if (!Array.isArray(legacy) || legacy.length > 0) {
      return fail('invalid-file-ids', 'Send staged fileIds; upload receipts and file objects are not accepted.')
    }
  }
  const rawFileIds = payload.fileIds === undefined ? [] : payload.fileIds
  if (!Array.isArray(rawFileIds)) {
    return fail('invalid-file-ids', 'fileIds must be an array of staged file ids.')
  }
  const fileIds = []
  for (const entry of rawFileIds) {
    const fileId = followupTrimmedId(entry)
    if (fileId === undefined) {
      return fail('invalid-file-ids', 'Every fileIds entry must be a non-empty staging id string.')
    }
    if (!fileIds.includes(fileId)) fileIds.push(fileId)
  }

  if (text.length === 0 && images.length === 0 && fileIds.length === 0) {
    return fail('empty', 'Type a message or attach something first.')
  }
  const normalized = {
    id,
    sourceSessionId,
    targetWorkspaceId,
    text,
    images,
    fileIds,
    timeZone: payload.timeZone,
  }
  return { ok: true, value: { ...normalized, submissionDigest: followupDigest(normalized) } }
}

const FOLLOWUP_EDIT_FIELDS = new Set([
  'id', 'updatedAt', 'text', 'targetWorkspaceId', 'addImages', 'addFileIds', 'removeAttachmentIds',
])

function followupIdList(value) {
  if (!Array.isArray(value)) return null
  const ids = []
  for (const entry of value) {
    const id = followupTrimmedId(entry)
    if (id === undefined) return null
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/**
 * Validate and normalize one edit to a waiting follow-up.
 *
 * This is the request half of the edit validator: it checks the optimistic
 * version, allows only changed message fields and returns new inline images /
 * staging ids for the Host to resolve. It is pure and never touches stored
 * identity, status, timing or delivery fields. An empty final message can only
 * be judged after the edit is merged, which {@link mergeFollowupEdit} does.
 * @param payload - untrusted request body for `POST /followups/update`.
 * @returns normalized changes, or `{ ok: false, code, message }`.
 */
export function validateFollowupEdit(payload) {
  const fail = (code, message) => ({ ok: false, code, message })
  if (!isPlainObject(payload)) return fail('invalid-request', 'The request body must be an object.')
  for (const key of Object.keys(payload)) {
    if (!FOLLOWUP_EDIT_FIELDS.has(key)) {
      return fail('invalid-request', 'Unknown follow-up edit field: ' + key)
    }
  }
  const id = followupUuid(payload.id)
  if (id === undefined) return fail('invalid-id', 'id must be a UUID.')
  if (typeof payload.updatedAt !== 'string' || !ISO_INSTANT.test(payload.updatedAt)
    || !Number.isFinite(Date.parse(payload.updatedAt))) {
    return fail('invalid-request', 'updatedAt must be the record version you loaded.')
  }
  const value = { id, updatedAt: payload.updatedAt }
  let changes = 0

  if (payload.text !== undefined) {
    if (typeof payload.text !== 'string') return fail('invalid-text', 'text must be a string.')
    if (payload.text.length > MAX_TEXT_CHARS) {
      return fail('text-too-long', 'A message may carry at most ' + MAX_TEXT_CHARS + ' characters.')
    }
    value.text = payload.text.trim()
    changes += 1
  }

  if (payload.targetWorkspaceId !== undefined) {
    const targetWorkspaceId = followupTrimmedId(payload.targetWorkspaceId)
    if (targetWorkspaceId === undefined) {
      return fail('invalid-target-workspace-id', 'targetWorkspaceId must be a concrete workspace id.')
    }
    value.targetWorkspaceId = targetWorkspaceId
    changes += 1
  }

  if (payload.addImages !== undefined) {
    const checked = checkContent({ images: payload.addImages }, {})
    if (!checked.ok) return fail(checked.code, checked.message)
    if (checked.value.images.length > 0) {
      value.addImages = checked.value.images
      changes += 1
    }
  }

  if (payload.addFileIds !== undefined) {
    const ids = followupIdList(payload.addFileIds)
    if (ids === null) {
      return fail('invalid-files', 'addFileIds must be an array of staged file id strings.')
    }
    if (ids.length > 0) {
      value.addFileIds = ids
      changes += 1
    }
  }

  if (payload.removeAttachmentIds !== undefined) {
    const ids = followupIdList(payload.removeAttachmentIds)
    if (ids === null) {
      return fail('invalid-attachment-ids', 'removeAttachmentIds must be an array of attachment id strings.')
    }
    if (ids.length > 0) {
      value.removeAttachmentIds = ids
      changes += 1
    }
  }

  if (changes === 0) {
    return fail('nothing-to-update', 'Change the message, destination or attachments first.')
  }
  return { ok: true, value }
}

/**
 * Merge a validated edit onto a waiting follow-up and validate the whole result.
 *
 * `additions.images` are durable refs returned by saving `edit.addImages`;
 * `additions.files` are durable refs for `edit.addFileIds` (an already stored
 * file may reuse its existing ref). Removed ids only drop refs from this
 * record. Every identity, digest, status and timing field is copied from the
 * current record, and `updatedAt` is left for the Host's guarded write to
 * advance. Pure: neither input nor additions are mutated.
 * @param current - stored follow-up record being edited.
 * @param edit - value returned by {@link validateFollowupEdit}.
 * @param additions - resolved `{ images, files }` durable refs for the request.
 * @returns `{ ok: true, value }` with the merged candidate, or a stable error.
 */
export function mergeFollowupEdit(current, edit, additions = {}) {
  const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra })
  let base
  try {
    base = parseFollowupRecord(current)
  } catch (error) {
    return fail('invalid-record', 'The current record is invalid: ' + followupErrorText(error))
  }
  const checked = validateFollowupEdit(edit)
  if (!checked.ok) return checked
  const normalized = checked.value
  if (normalized.id !== base.id) return fail('invalid-id', 'An edit cannot change the follow-up id.')
  if (normalized.updatedAt !== base.updatedAt) {
    return fail('conflict', 'The follow-up changed since it was loaded.', { current: base })
  }

  const resolved = isPlainObject(additions) ? additions : {}
  const addedImages = normalized.addImages === undefined
    ? []
    : (Array.isArray(resolved.images) ? resolved.images : [])
  if (normalized.addImages !== undefined && addedImages.length !== normalized.addImages.length) {
    return fail('invalid-images', 'Every new image needs one saved attachment ref.')
  }
  let addedFiles = normalized.addFileIds === undefined
    ? []
    : (Array.isArray(resolved.files) ? resolved.files : [])
  if (normalized.addFileIds !== undefined && addedFiles.length !== normalized.addFileIds.length) {
    return fail('invalid-files', 'Every new staged file needs one resolved attachment ref.')
  }

  const removing = new Set(normalized.removeAttachmentIds ?? [])
  const images = [...base.images, ...addedImages]
    .filter(ref => !removing.has(ref.attachmentId))
  let files = [...base.files]
  for (const ref of addedFiles) {
    // Adding a file id already on the record reuses that ref instead of
    // producing a duplicate attachment chip.
    if (!isPlainObject(ref) || typeof ref.attachmentId !== 'string') {
      return fail('invalid-files', 'Resolved file refs need an attachmentId.')
    }
    if (!files.some(existing => existing.attachmentId === ref.attachmentId)) {
      files.push({ ...ref })
    }
  }
  files = files.filter(ref => !removing.has(ref.attachmentId))

  const candidate = {
    ...base,
    ...(normalized.text === undefined ? {} : { text: normalized.text }),
    ...(normalized.targetWorkspaceId === undefined ? {} : { targetWorkspaceId: normalized.targetWorkspaceId }),
    images,
    files,
  }
  const content = validateMerged(candidate)
  if (!content.ok) return { ok: false, code: content.code, message: content.message }
  try {
    return { ok: true, value: parseFollowupRecord(candidate) }
  } catch (error) {
    const text = followupErrorText(error)
    const code = /images/.test(text) ? 'invalid-images' : (/files/.test(text) ? 'invalid-files' : 'invalid-record')
    return fail(code, 'The edit produced an invalid follow-up: ' + text)
  }
}

function normalizedFollowupRefs(refs, key) {
  if (refs === undefined || refs === null) return []
  if (!Array.isArray(refs)) throw new Error(key + ' must be an array')
  return refs.map((ref) => {
    if (!isPlainObject(ref)) throw new Error(key + ' entries must be objects')
    if (Object.prototype.hasOwnProperty.call(ref, 'receiptId')) {
      throw new Error(key + ' entries must be durable attachment refs, not upload receipts')
    }
    if (Object.prototype.hasOwnProperty.call(ref, 'data')) {
      throw new Error(key + ' entries must be durable attachment refs, not inline data')
    }
    if (typeof ref.attachmentId !== 'string' || ref.attachmentId.trim().length === 0) {
      throw new Error(key + ' entries need an attachmentId')
    }
    if (ref.bytes !== undefined && (!Number.isFinite(ref.bytes) || ref.bytes < 0)) {
      throw new Error(key + ' bytes must be a non-negative number')
    }
    return { ...ref }
  })
}

/**
 * Validate and normalize one stored follow-up record.
 *
 * This is the follow-up table's `parse`: every read and write passes through
 * it. Identities are immutable and normalized; attachments must be durable
 * refs (`attachmentId`), never upload receipts or inline base64; failure
 * detail is bounded by `maxErrorChars`; and optional state fields must agree
 * with the status (a `firing` row has a claim and an attempt, a `started` row
 * has a new session id and prompt acceptance, a pre-claim failure has none of
 * those). Unknown fields are dropped.
 * @param raw - untrusted stored record.
 * @param options - `maxErrorChars`, the longest kept diagnostic; 500 by default.
 * @returns the normalized follow-up record.
 * @throws Error when the record is structurally invalid.
 */
export function parseFollowupRecord(raw, options) {
  const maxErrorChars = Number.isInteger(options?.maxErrorChars) && options.maxErrorChars >= 0
    ? options.maxErrorChars
    : FOLLOWUP_MAX_ERROR_CHARS
  if (!isPlainObject(raw)) throw new Error('a follow-up record must be an object')
  const id = followupUuid(raw.id)
  if (id === undefined) throw new Error('id must be a UUID')
  if (typeof raw.submissionDigest !== 'string') throw new Error('submissionDigest must be a digest')
  const submissionDigest = raw.submissionDigest.trim().toLowerCase()
  if (!FOLLOWUP_DIGEST_PATTERN.test(submissionDigest)) {
    throw new Error('submissionDigest must be a 64-character hex digest')
  }
  const executionId = followupUuid(raw.executionId)
  if (executionId === undefined) throw new Error('executionId must be a UUID')
  const proposedSessionId = followupProposed(raw.proposedSessionId)
  if (proposedSessionId === undefined) throw new Error('proposedSessionId must be session-<uuid>')
  if (!FOLLOWUP_STATUSES.includes(raw.status)) throw new Error('unknown status ' + String(raw.status))
  const status = raw.status
  const sourceSessionId = followupTrimmedId(raw.sourceSessionId)
  if (sourceSessionId === undefined) throw new Error('sourceSessionId must be a non-empty string')
  const targetWorkspaceId = followupTrimmedId(raw.targetWorkspaceId)
  if (targetWorkspaceId === undefined) throw new Error('targetWorkspaceId must be a non-empty string')
  const text = raw.text === undefined || raw.text === null ? '' : raw.text
  if (typeof text !== 'string') throw new Error('text must be a string')
  if (text.length > MAX_TEXT_CHARS) throw new Error('text is too long')
  const images = normalizedFollowupRefs(raw.images, 'images')
  if (images.length > MAX_IMAGES) throw new Error('images may carry at most ' + MAX_IMAGES + ' entries')
  const files = normalizedFollowupRefs(raw.files, 'files')
  if (text.trim().length === 0 && images.length === 0 && files.length === 0) {
    throw new Error('a follow-up record must carry text or an attachment')
  }
  if (!isValidTimeZone(raw.timeZone)) throw new Error('timeZone must be an IANA zone name or UTC')
  const createdAt = requireInstant(raw, 'createdAt')
  const updatedAt = requireInstant(raw, 'updatedAt')
  if (Date.parse(updatedAt) < Date.parse(createdAt)) {
    throw new Error('updatedAt must not precede createdAt')
  }
  let attempts = 0
  if (raw.attempts !== undefined && raw.attempts !== null) {
    if (!Number.isInteger(raw.attempts) || raw.attempts < 0) {
      throw new Error('attempts must be a non-negative integer')
    }
    attempts = raw.attempts
  }
  const optional = {}
  if (raw.claimedAt !== undefined && raw.claimedAt !== null) optional.claimedAt = requireInstant(raw, 'claimedAt')
  if (raw.newSessionId !== undefined && raw.newSessionId !== null) {
    const newSessionId = followupTrimmedId(raw.newSessionId)
    if (newSessionId === undefined) throw new Error('newSessionId must be a non-empty string')
    optional.newSessionId = newSessionId
  }
  if (raw.promptAcceptedAt !== undefined && raw.promptAcceptedAt !== null) {
    optional.promptAcceptedAt = requireInstant(raw, 'promptAcceptedAt')
  }
  if (raw.failureCode !== undefined && raw.failureCode !== null) {
    const failureCode = followupTrimmedId(raw.failureCode)
    if (failureCode === undefined) throw new Error('failureCode must be a non-empty string')
    optional.failureCode = failureCode.slice(0, FOLLOWUP_MAX_FAILURE_CODE_CHARS)
  }
  if (raw.error !== undefined && raw.error !== null) {
    if (typeof raw.error !== 'string') throw new Error('error must be a string')
    if (raw.error.length > 0) optional.error = raw.error.slice(0, maxErrorChars)
  }

  const claimed = optional.claimedAt !== undefined
  const accepted = optional.promptAcceptedAt !== undefined
  if (status === 'waiting' || status === 'cancelled') {
    if (attempts !== 0) throw new Error(status + ' records cannot have delivery attempts')
    if (claimed || optional.newSessionId !== undefined || accepted
      || optional.failureCode !== undefined || optional.error !== undefined) {
      throw new Error(status + ' records cannot carry claim, delivery or failure fields')
    }
  } else if (status === 'firing') {
    if (!claimed || attempts < 1) throw new Error('firing records need a claim and at least one attempt')
    if (accepted || optional.failureCode !== undefined || optional.error !== undefined) {
      throw new Error('firing records cannot carry acceptance or failure fields')
    }
  } else if (status === 'started') {
    if (!claimed || attempts < 1 || optional.newSessionId === undefined || !accepted) {
      throw new Error('started records need a claim, a new session id and prompt acceptance')
    }
    if (optional.failureCode !== undefined || optional.error !== undefined) {
      throw new Error('started records cannot carry failure fields')
    }
  } else if (status === 'failed') {
    if (optional.failureCode === undefined) throw new Error('failed records need a failureCode')
    if (accepted) throw new Error('failed records cannot carry prompt acceptance')
    if (!claimed && (attempts !== 0 || optional.newSessionId !== undefined)) {
      throw new Error('a pre-claim failure cannot carry a claim, attempts or a new session id')
    }
    if (claimed && attempts < 1) throw new Error('a post-claim failure needs at least one attempt')
  }

  const record = {
    id,
    submissionDigest,
    executionId,
    proposedSessionId,
    status,
    sourceSessionId,
    targetWorkspaceId,
    text,
    images,
    files,
    timeZone: raw.timeZone,
    createdAt,
    updatedAt,
  }
  if (optional.claimedAt !== undefined) record.claimedAt = optional.claimedAt
  record.attempts = attempts
  if (optional.newSessionId !== undefined) record.newSessionId = optional.newSessionId
  if (optional.promptAcceptedAt !== undefined) record.promptAcceptedAt = optional.promptAcceptedAt
  if (optional.failureCode !== undefined) record.failureCode = optional.failureCode
  if (optional.error !== undefined) record.error = optional.error
  return record
}

/**
 * Non-throwing form of {@link parseFollowupRecord}.
 * @param raw - untrusted stored record.
 * @param options - `maxErrorChars`, the longest kept diagnostic.
 * @returns `{ ok: true, value }` or `{ ok: false, code: 'invalid-record', message }`.
 */
export function parseFollowupRecordSafe(raw, options) {
  try {
    return { ok: true, value: parseFollowupRecord(raw, options) }
  } catch (error) {
    return { ok: false, code: 'invalid-record', message: followupErrorText(error) }
  }
}

/**
 * Build the initial `waiting` record for an accepted submission.
 *
 * The Host converts the submission's inline images and staging file ids to
 * durable attachment refs first and passes them as `images` and `files` in the
 * same order. The digest is recomputed and must match the validated one, so a
 * stale or hand-edited value cannot be stored under a different fingerprint.
 * `createdAt` and `updatedAt` start equal; every later mutation advances
 * `updatedAt` strictly.
 * @param validated - the value returned by {@link validateFollowupCreate}.
 * @param options - `executionId`, `proposedSessionId`, `nowMs`, plus resolved durable `images` and `files`.
 * @returns the normalized initial record with status `waiting` and zero attempts.
 */
export function mintFollowupRecord(validated, options) {
  if (!isPlainObject(validated)) throw new Error('mintFollowupRecord needs a validated submission')
  if (!isPlainObject(options)) {
    throw new Error('mintFollowupRecord needs options: executionId, proposedSessionId and nowMs')
  }
  if (!Array.isArray(validated.images) || !Array.isArray(validated.fileIds)) {
    throw new Error('validated submission must come from validateFollowupCreate')
  }
  const digest = followupDigest(validated)
  if (validated.submissionDigest !== undefined && validated.submissionDigest !== digest) {
    throw new Error('submissionDigest does not match the normalized submission')
  }
  if (!Number.isFinite(options.nowMs)) throw new Error('nowMs must be a finite epoch millisecond value')
  const nowIso = new Date(Math.trunc(options.nowMs)).toISOString()
  const images = options.images === undefined ? [] : options.images
  if (!Array.isArray(images) || images.length !== validated.images.length) {
    throw new Error('resolved images must match the validated images')
  }
  const files = options.files === undefined ? [] : options.files
  if (!Array.isArray(files) || files.length !== validated.fileIds.length) {
    throw new Error('resolved files must match the validated fileIds')
  }
  return parseFollowupRecord({
    id: validated.id,
    submissionDigest: digest,
    executionId: options.executionId,
    proposedSessionId: options.proposedSessionId,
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
}

/**
 * Apply one pure guarded transition to a follow-up record.
 *
 * The caller's expected `status` and `updatedAt` must match the current
 * record or the result is `conflict` with the current record attached. A
 * transition that is illegal for the (matching) current status or lacks its
 * required inputs is `illegal-transition`. Neither code ever changes durable
 * state; the caller decides whether to retry or show the fresh row.
 *
 * - `claim`: `waiting → firing`, sets `claimedAt` and increments `attempts`.
 *   Claiming an already `firing` record never succeeds.
 * - `complete` / `accept` / `markPromptAccepted`: `firing → started`, requires
 *   `newSessionId` (already on the record or passed in) and sets
 *   `promptAcceptedAt` to `nowMs`.
 * - `reconcileSession`: `firing → firing`, records the actual `newSessionId`
 *   once; changing an already recorded id is refused.
 * - `fail`: `waiting → failed` (pre-claim) or `firing → failed`, with a
 *   non-empty `failureCode` and optional bounded `error` / actual
 *   `newSessionId`. `recoveryAction` is validated (`retry` or `review`) when
 *   supplied but is a route-level derivation, not a stored field.
 * - `retry`: `failed → waiting` before any claim (clear failure fields, still
 *   zero attempts) or `failed → firing` after a claim (same ids, one more
 *   attempt). It never mints or changes `id`, `executionId`,
 *   `proposedSessionId`, `submissionDigest` or `createdAt`.
 * - `cancel`: `waiting → cancelled`; nothing about the source is touched.
 * - `dismiss`: `failed` only; returns `{ ok: true, delete: true, value: null, id }`
 *   so the Host can delete the list entry without touching any session.
 *
 * `updatedAt` strictly increases even when `nowMs` equals or precedes the
 * previous instant. `nowMs` is required for every action except `dismiss`,
 * which changes no record.
 * @param record - current stored record.
 * @param input - `action`, `expectedStatus`, `expectedUpdatedAt`, `nowMs` and action-specific fields.
 * @returns `{ ok: true, value }` (or the dismiss marker), or `{ ok: false, code, message, current }`.
 */
export function transitionFollowup(record, input) {
  const reject = (code, message, current) => ({
    ok: false,
    code,
    message,
    ...(current === undefined ? {} : { current }),
  })
  if (!isPlainObject(input)) return reject('illegal-transition', 'transition options must be an object')
  let current
  try {
    current = parseFollowupRecord(record)
  } catch (error) {
    return reject('illegal-transition', 'The current record is invalid: ' + followupErrorText(error))
  }
  const action = input.action
  if (typeof action !== 'string' || !FOLLOWUP_ACTIONS.includes(action)) {
    return reject('illegal-transition', 'Unknown follow-up transition: ' + String(action), current)
  }
  if (typeof input.expectedStatus !== 'string' || typeof input.expectedUpdatedAt !== 'string') {
    return reject('illegal-transition', 'expectedStatus and expectedUpdatedAt are required to guard a transition.', current)
  }
  if (input.expectedStatus !== current.status) {
    return reject('conflict', 'The follow-up is ' + current.status + ', not ' + input.expectedStatus + '.', current)
  }
  if (input.expectedUpdatedAt !== current.updatedAt) {
    return reject('conflict', 'The follow-up changed since it was loaded.', current)
  }
  if (action === 'dismiss') {
    if (current.status !== 'failed') return reject('illegal-transition', 'Only a failed follow-up can be dismissed.', current)
    return { ok: true, value: null, delete: true, id: current.id }
  }
  if (!Number.isFinite(input.nowMs)) {
    return reject('illegal-transition', 'nowMs must be a finite epoch millisecond value.', current)
  }
  const nowMs = Math.trunc(input.nowMs)
  const nowIso = new Date(nowMs).toISOString()
  const updatedAt = nextUpdatedAt(current.updatedAt, nowMs)
  const fromStatus = (...statuses) => statuses.includes(current.status)
  const change = (patch, drop = []) => {
    const next = { ...current, ...patch, updatedAt }
    for (const key of drop) delete next[key]
    try {
      return { ok: true, value: parseFollowupRecord(next) }
    } catch (error) {
      return reject('illegal-transition', 'The transition produced an invalid record: ' + followupErrorText(error), current)
    }
  }

  switch (action) {
    case 'claim': {
      if (!fromStatus('waiting')) return reject('illegal-transition', 'Only a waiting follow-up can be claimed.', current)
      return change({ status: 'firing', claimedAt: nowIso, attempts: current.attempts + 1 }, ['failureCode', 'error'])
    }
    case 'complete':
    case 'accept':
    case 'markPromptAccepted': {
      if (!fromStatus('firing')) {
        return reject('illegal-transition', 'Only a firing follow-up can record prompt acceptance.', current)
      }
      let newSessionId = current.newSessionId
      if (input.newSessionId !== undefined && input.newSessionId !== null) {
        const candidate = followupTrimmedId(input.newSessionId)
        if (candidate === undefined) {
          return reject('illegal-transition', 'newSessionId must be a non-empty string.', current)
        }
        if (newSessionId !== undefined && newSessionId !== candidate) {
          return reject('illegal-transition', 'newSessionId cannot change once it is recorded.', current)
        }
        newSessionId = candidate
      }
      if (newSessionId === undefined) {
        return reject('illegal-transition', 'A new session id is required before prompt acceptance.', current)
      }
      return change({ status: 'started', newSessionId, promptAcceptedAt: nowIso }, ['failureCode', 'error'])
    }
    case 'reconcileSession': {
      if (!fromStatus('firing')) {
        return reject('illegal-transition', 'A new session id can only be recorded while firing.', current)
      }
      const candidate = followupTrimmedId(input.newSessionId)
      if (candidate === undefined) {
        return reject('illegal-transition', 'newSessionId must be a non-empty string.', current)
      }
      if (current.newSessionId !== undefined && current.newSessionId !== candidate) {
        return reject('illegal-transition', 'newSessionId cannot change once it is recorded.', current)
      }
      return change({ newSessionId: candidate })
    }
    case 'fail': {
      if (!fromStatus('waiting', 'firing')) {
        return reject('illegal-transition', 'Only a waiting or firing follow-up can fail.', current)
      }
      const failureCode = followupTrimmedId(input.failureCode)
      if (failureCode === undefined) {
        return reject('illegal-transition', 'failureCode must be a non-empty string.', current)
      }
      let error
      if (input.error !== undefined && input.error !== null) {
        if (typeof input.error !== 'string') {
          return reject('illegal-transition', 'error must be a string.', current)
        }
        if (input.error.length > 0) {
          const maxErrorChars = Number.isInteger(input.maxErrorChars) && input.maxErrorChars >= 0
            ? input.maxErrorChars
            : FOLLOWUP_MAX_ERROR_CHARS
          error = input.error.slice(0, maxErrorChars)
        }
      }
      if (input.recoveryAction !== undefined && input.recoveryAction !== null
        && !FOLLOWUP_RECOVERY_ACTIONS.includes(input.recoveryAction)) {
        return reject('illegal-transition', "recoveryAction must be 'retry' or 'review'.", current)
      }
      let newSessionId = current.newSessionId
      if (input.newSessionId !== undefined && input.newSessionId !== null) {
        if (current.status !== 'firing') {
          return reject('illegal-transition', 'A pre-claim failure cannot carry a new session id.', current)
        }
        const candidate = followupTrimmedId(input.newSessionId)
        if (candidate === undefined) {
          return reject('illegal-transition', 'newSessionId must be a non-empty string.', current)
        }
        if (newSessionId !== undefined && newSessionId !== candidate) {
          return reject('illegal-transition', 'newSessionId cannot change once it is recorded.', current)
        }
        newSessionId = candidate
      }
      const patch = {
        status: 'failed',
        failureCode: failureCode.slice(0, FOLLOWUP_MAX_FAILURE_CODE_CHARS),
      }
      if (error !== undefined) patch.error = error
      if (newSessionId !== undefined) patch.newSessionId = newSessionId
      return change(patch, error === undefined ? ['error'] : [])
    }
    case 'retry': {
      if (!fromStatus('failed')) return reject('illegal-transition', 'Only a failed follow-up can be retried.', current)
      const postClaim = current.claimedAt !== undefined || current.attempts > 0 || current.newSessionId !== undefined
      if (!postClaim) {
        return change({ status: 'waiting', attempts: 0 }, ['failureCode', 'error', 'newSessionId', 'promptAcceptedAt', 'claimedAt'])
      }
      return change({
        status: 'firing',
        claimedAt: current.claimedAt ?? nowIso,
        attempts: current.attempts + 1,
      }, ['failureCode', 'error', 'promptAcceptedAt'])
    }
    case 'cancel': {
      if (!fromStatus('waiting')) return reject('illegal-transition', 'Only a waiting follow-up can be cancelled.', current)
      return change({ status: 'cancelled' }, ['failureCode', 'error'])
    }
    default:
      return reject('illegal-transition', 'Unknown follow-up transition: ' + String(action), current)
  }
}

// --- source picker ---------------------------------------------------------

/**
 * Short label for a session id, used when a title is missing or ambiguous.
 *
 * Real Host session ids are `session-<uuid>`; the common `session-` prefix
 * carries no distinguishing information, so it is removed before taking the
 * first eight characters. Other ids simply keep their first eight characters.
 * @param id - session identity.
 * @returns the first eight characters, or an empty string.
 */
export function followupShortId(id) {
  if (typeof id !== 'string') return ''
  return id.trim().replace(/^session-/i, '').slice(0, 8)
}

function followupSourceIdentity(summary) {
  if (!isPlainObject(summary)) return undefined
  return followupTrimmedId(summary.sessionId) ?? followupTrimmedId(summary.id)
}

function followupOriginKind(summary) {
  const origin = summary.origin
  if (typeof origin === 'string') return origin.trim().toLowerCase()
  if (isPlainObject(origin)) {
    if (typeof origin.kind === 'string') return origin.kind.trim().toLowerCase()
    if (typeof origin.type === 'string') return origin.type.trim().toLowerCase()
  }
  return ''
}

/**
 * Whether one session summary may be chosen as a follow-up source.
 *
 * Archived sessions and `subagent` / `side` origins are excluded; ordinary
 * conversations, user-facing `rewind` replacements and legacy summaries with
 * no `origin` are accepted. Blankness is not an eligibility rule: a blank root
 * can be selected explicitly by ID, while the recent list omits blanks.
 * @param summary - Session summary from the controller.
 * @returns whether the summary is eligible.
 */
export function followupSourceEligible(summary) {
  if (!isPlainObject(summary)) return false
  if (followupSourceIdentity(summary) === undefined) return false
  if (summary.archived === true) return false
  const kind = followupOriginKind(summary)
  return kind !== 'subagent' && kind !== 'side'
}

/**
 * Display title for one source summary.
 * @param summary - Session summary.
 * @returns `projections.values.title`, then a non-empty `title`, then the short id.
 */
export function followupSourceTitle(summary) {
  if (!isPlainObject(summary)) return ''
  const projected = summary.projections?.values?.title
  if (typeof projected === 'string' && projected.trim().length > 0) return projected.trim()
  if (typeof summary.title === 'string' && summary.title.trim().length > 0) return summary.title.trim()
  if (typeof summary.displayTitle === 'string' && summary.displayTitle.trim().length > 0) return summary.displayTitle.trim()
  return followupShortId(followupSourceIdentity(summary))
}

/**
 * Build one lightweight source row for the picker and for Host responses.
 *
 * @param summary - Session summary.
 * @param workspace - the workspace that lists this session, when grouped.
 * @returns the row, or `null` when the summary is not an eligible source.
 */
export function followupSourceRow(summary, workspace) {
  if (!followupSourceEligible(summary)) return null
  const id = followupSourceIdentity(summary)
  const row = {
    id,
    title: followupSourceTitle(summary),
    shortId: followupShortId(id),
  }
  if (isPlainObject(workspace)) {
    const workspaceId = followupTrimmedId(workspace.id)
    const workspaceTitle = typeof workspace.title === 'string' ? workspace.title.trim() : ''
    const workspacePath = typeof workspace.path === 'string' ? workspace.path.trim() : ''
    if (workspaceId !== undefined) row.workspaceId = workspaceId
    if (workspaceTitle.length > 0) row.workspaceTitle = workspaceTitle
    if (workspacePath.length > 0) row.workspacePath = workspacePath
  }
  row.updatedAt = Number.isFinite(summary.updatedAt) ? summary.updatedAt : null
  row.blank = summary.blank === true
  return row
}

/**
 * Pick the latest eligible, non-blank sources.
 * @param rows - lightweight source rows.
 * @param limit - how many rows to return; five by default.
 * @returns newest first, ties broken by id, without mutating `rows`.
 */
export function followupRecentSources(rows, limit = 5) {
  const list = Array.isArray(rows) ? rows : []
  const max = Number.isInteger(limit) && limit >= 0 ? limit : 5
  const candidates = []
  for (const row of list) {
    if (!isPlainObject(row) || !followupSourceEligible(row) || row.blank === true) continue
    const id = followupSourceIdentity(row)
    if (id === undefined) continue
    candidates.push({ row, id, updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : Number.NEGATIVE_INFINITY })
  }
  candidates.sort((left, right) => {
    if (left.updatedAt !== right.updatedAt) return left.updatedAt > right.updatedAt ? -1 : 1
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
  })
  return candidates.slice(0, max).map(candidate => candidate.row)
}

/**
 * Filter all eligible sources by a title, workspace or ID fragment.
 *
 * The query is trimmed and matched case-insensitively as a substring of the
 * row's title, workspace title, workspace path, workspace id or session id.
 * Blank rows are searched too; they remain selectable by ID.
 * @param rows - lightweight source rows.
 * @param query - text typed into the picker filter.
 * @returns matching eligible rows in input order.
 */
export function followupSearchSources(rows, query) {
  const list = Array.isArray(rows) ? rows : []
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : ''
  const matches = []
  for (const row of list) {
    if (!isPlainObject(row) || !followupSourceEligible(row)) continue
    if (needle.length === 0) {
      matches.push(row)
      continue
    }
    const haystacks = [row.title, row.workspaceTitle, row.workspacePath, row.workspaceId, row.id, row.shortId]
    if (haystacks.some(value => typeof value === 'string' && value.toLowerCase().includes(needle))) {
      matches.push(row)
    }
  }
  return matches
}

/**
 * Whether a picker row needs its short id to be unambiguous.
 * @param rows - all eligible source rows.
 * @param row - the row being rendered.
 * @returns true when the title is missing, is only the short-id fallback, or repeats another row's title.
 */
export function followupTitleNeedsId(rows, row) {
  if (!isPlainObject(row)) return false
  const id = followupSourceIdentity(row)
  if (id === undefined) return false
  const title = typeof row.title === 'string' ? row.title.trim() : ''
  if (title.length === 0 || title.toLowerCase() === followupShortId(id).toLowerCase()) return true
  if (!Array.isArray(rows)) return false
  const normalized = title.toLowerCase()
  for (const other of rows) {
    if (!isPlainObject(other) || !followupSourceEligible(other)) continue
    const otherId = followupSourceIdentity(other)
    if (otherId === id) continue
    const otherTitle = typeof other.title === 'string' ? other.title.trim() : ''
    if (otherTitle.length > 0 && otherTitle.toLowerCase() === normalized) return true
  }
  return false
}

/**
 * Label one workspace for a picker or dialog, distinguishing namesakes by path.
 * @param workspace - workspace record with id, title and path.
 * @param workspaces - all workspaces, used only to detect duplicate titles.
 * @returns the title, or `title · path` when another workspace shares the title.
 */
export function followupWorkspaceLabel(workspace, workspaces) {
  if (!isPlainObject(workspace)) return ''
  const title = typeof workspace.title === 'string' ? workspace.title.trim() : ''
  const path = typeof workspace.path === 'string' ? workspace.path.trim() : ''
  const id = followupTrimmedId(workspace.id) ?? ''
  const base = title || path || followupShortId(id) || id
  if (title.length > 0 && Array.isArray(workspaces)) {
    const namesakes = workspaces.some((other) => {
      if (!isPlainObject(other)) return false
      const otherId = followupTrimmedId(other.id) ?? ''
      const otherTitle = typeof other.title === 'string' ? other.title.trim() : ''
      return otherId !== '' && otherId !== id && otherTitle.toLowerCase() === title.toLowerCase()
    })
    if (namesakes && path.length > 0) return title + ' · ' + path
  }
  return base
}

// --- display and retention --------------------------------------------------

/**
 * Whether a status still counts as pending work on the Scheduled page.
 * @param status - follow-up status (or a record carrying one).
 * @returns true for `waiting` and `firing` only.
 */
export function isFollowupPending(status) {
  const value = isPlainObject(status) ? status.status : status
  return value === 'waiting' || value === 'firing'
}

function followupSettledMs(record) {
  if (!isPlainObject(record)) return Number.NaN
  if (record.status !== 'started' && record.status !== 'cancelled') return Number.NaN
  const stamp = record.status === 'started'
    ? record.promptAcceptedAt ?? record.updatedAt
    : record.updatedAt
  return typeof stamp === 'string' ? Date.parse(stamp) : Number.NaN
}

/**
 * Whether a settled follow-up belongs in the recent-history group at `nowMs`.
 * Only `started` and `cancelled` qualify, for 24 hours after acceptance or
 * cancellation. Failed entries stay visible until resolved or dismissed.
 * @param record - stored follow-up record.
 * @param nowMs - reading clock.
 * @returns whether the record is recent history.
 */
export function isFollowupHistoryEligible(record, nowMs) {
  if (!Number.isFinite(nowMs)) return false
  const settledMs = followupSettledMs(record)
  if (!Number.isFinite(settledMs)) return false
  return nowMs - settledMs <= FOLLOWUP_HISTORY_MS
}

/**
 * Whether one settled follow-up may still be cleared or pruned by age.
 * Only `started` and `cancelled` records within seven days qualify.
 * @param record - stored follow-up record.
 * @param nowMs - reading clock.
 * @returns whether the record is within retention.
 */
export function isFollowupClearable(record, nowMs) {
  if (!Number.isFinite(nowMs)) return false
  const settledMs = followupSettledMs(record)
  if (!Number.isFinite(settledMs)) return false
  return nowMs - settledMs <= FOLLOWUP_RETENTION_MS
}

/**
 * IDs of settled follow-ups that Clear history may remove.
 * @param records - stored follow-up records.
 * @param nowMs - reading clock.
 * @returns `started` and `cancelled` record ids within seven days, in store order.
 */
export function followupClearable(records, nowMs) {
  const ids = []
  if (!Array.isArray(records)) return ids
  for (const record of records) {
    if (!isPlainObject(record) || typeof record.id !== 'string' || record.id.length === 0) continue
    if (isFollowupClearable(record, nowMs)) ids.push(record.id)
  }
  return ids
}

/**
 * IDs of settled follow-ups old enough to prune.
 * @param records - stored follow-up records.
 * @param nowMs - reading clock.
 * @returns `started` and `cancelled` record ids older than seven days, in store order.
 */
export function followupPruneTargets(records, nowMs) {
  const ids = []
  if (!Array.isArray(records) || !Number.isFinite(nowMs)) return ids
  for (const record of records) {
    if (!isPlainObject(record) || typeof record.id !== 'string' || record.id.length === 0) continue
    const settledMs = followupSettledMs(record)
    if (!Number.isFinite(settledMs)) continue
    if (nowMs - settledMs > FOLLOWUP_RETENTION_MS) ids.push(record.id)
  }
  return ids
}

/**
 * Count a follow-up's attachments for its two-line preview.
 * @param record - stored follow-up record (or any `{ images, files }` shape).
 * @returns counts and a label kind: `none`, `images`, `files` or `mixed`.
 */
export function followupAttachmentSummary(record) {
  const value = isPlainObject(record) ? record : {}
  const imageCount = Array.isArray(value.images) ? value.images.length : 0
  const fileCount = Array.isArray(value.files) ? value.files.length : 0
  const count = imageCount + fileCount
  const labelKind = count === 0 ? 'none' : imageCount === 0 ? 'files' : fileCount === 0 ? 'images' : 'mixed'
  return { count, imageCount, fileCount, labelKind }
}
