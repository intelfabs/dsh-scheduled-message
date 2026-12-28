/**
 * Unit tests for the shared core: clock conversion, zone resolution, the
 * create-request validator, RRULE text, timer chunking, retention and the
 * title summary.
 *
 * @module dsh-scheduled-message/test/core.test
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import {
  AUTO_CONTINUE_CHOICES,
  AUTO_CONTINUE_DELAYS_MS,
  AUTO_CONTINUE_FAILURE_CODES,
  AUTO_CONTINUE_MAX_CAP,
  AUTO_CONTINUE_STATES,
  CONTINUE_PROMPT,
  COMPATIBLE_VERSIONS,
  CONFLICT_WINDOW_MS,
  DOMAIN_NAME,
  DOMAIN_VERSION,
  FOLLOWUP_ACTIONS,
  FOLLOWUP_DOMAIN_NAME,
  FOLLOWUP_DOMAIN_VERSION,
  FOLLOWUP_HISTORY_MS,
  FOLLOWUP_MAX_ERROR_CHARS,
  FOLLOWUP_MAX_FAILURE_CODE_CHARS,
  FOLLOWUP_MAX_PENDING,
  FOLLOWUP_REQUEST_PREFIX,
  FOLLOWUP_RETENTION_MS,
  FOLLOWUP_STABILITY_WINDOW_MS,
  FOLLOWUP_STATUSES,
  FOLLOWUP_TABLE,
  LATE_THRESHOLD_MS,
  MAX_ERROR_CHARS,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_MESSAGE_IMAGE_BYTES,
  MAX_PENDING,
  MAX_TEXT_CHARS,
  MAX_TIMER_DELAY_MS,
  MAX_TITLE_CHARS,
  MIN_LEAD_MS,
  RECORD_STATUSES,
  RETENTION_MS,
  SENT_WINDOW_MS,
  autoContinueRetryDelayMs,
  autoContinueUnresolved,
  buildRrule,
  countPending,
  dayLabel,
  deepSeekPeakNotice,
  describeDue,
  describePeakWindows,
  earliestAutoContinue,
  earliestPending,
  estimateBase64Bytes,
  followupAttachmentSummary,
  followupClearable,
  followupDigest,
  followupProposedSessionId,
  followupPruneTargets,
  followupRecentSources,
  followupRequestId,
  followupSearchSources,
  followupShortId,
  followupSourceEligible,
  followupSourceRow,
  followupSourceTitle,
  followupTitleNeedsId,
  followupWorkspaceLabel,
  groupRecords,
  historyTargets,
  isAutoContinueFailure,
  isDeepSeekModel,
  isDeepSeekPeak,
  isFollowupClearable,
  isFollowupHistoryEligible,
  isFollowupPending,
  isLate,
  isValidTimeZone,
  localParts,
  mergeFollowupEdit,
  migrateRecord,
  mintFollowupRecord,
  nextUpdatedAt,
  pad2,
  parseLocalDate,
  parseFollowupRecord,
  parseFollowupRecordSafe,
  parseRecord,
  pendingSummary,
  pruneTargets,
  resolveSessionId,
  sameConversationConflict,
  skipsShortMonths,
  sortPendingRecords,
  summariseTitle,
  timerDelay,
  timerOf,
  to24Hour,
  toMeridiem,
  transitionFollowup,
  validateCreateRequest,
  validateFollowupCreate,
  validateFollowupEdit,
  validateMerged,
  validateMessageContent,
  validateTarget,
  validateUpdateRequest,
  wallClockToInstant,
  zoneOffsetMs,
} from '../lib/core.js'

const HONG_KONG = 'Asia/Hong_Kong'
const NEW_YORK = 'America/New_York'

test('DeepSeek peak windows follow the published UTC weekday rule', () => {
  // Monday 2026-11-16: 01:00-04:00 and 06:00-10:00 UTC are peak.
  assert.equal(isDeepSeekPeak(Date.UTC(2026, 10, 16, 0, 30)), false)
  assert.equal(isDeepSeekPeak(Date.UTC(2026, 10, 16, 1, 0)), true)
  assert.equal(isDeepSeekPeak(Date.UTC(2026, 10, 16, 3, 59)), true)
  assert.equal(isDeepSeekPeak(Date.UTC(2026, 10, 16, 4, 0)), false)
  assert.equal(isDeepSeekPeak(Date.UTC(2026, 10, 16, 7, 30)), true)
  assert.equal(isDeepSeekPeak(Date.UTC(2026, 10, 16, 10, 0)), false)
  // Saturday and Sunday are off-peak all day.
  assert.equal(isDeepSeekPeak(Date.UTC(2026, 10, 21, 2, 0)), false)
  assert.equal(isDeepSeekPeak(Date.UTC(2026, 10, 22, 7, 30)), false)
  assert.equal(isDeepSeekPeak(null), false)
})

test('the peak notice only speaks for DeepSeek models', () => {
  assert.equal(isDeepSeekModel('deepseek-v4.1-flash'), true)
  assert.equal(isDeepSeekModel('DeepSeek-V4-Pro'), true)
  assert.equal(isDeepSeekModel('claude-sonnet-4'), false)
  assert.equal(isDeepSeekModel(''), false)
  assert.equal(isDeepSeekModel(undefined), false)
})

test('the peak notice names both windows in the reader zone', () => {
  const mondayPeak = Date.UTC(2026, 10, 16, 2, 0)
  assert.deepEqual(
    deepSeekPeakNotice({ instantMs: mondayPeak, modelName: 'deepseek-v4.1-flash', timeZone: HONG_KONG }),
    { windows: '09:00–12:00 / 14:00–18:00' },
  )
  // A non-DeepSeek model, an off-peak instant and an unresolved time stay silent.
  assert.equal(deepSeekPeakNotice({ instantMs: mondayPeak, modelName: 'claude-sonnet-4', timeZone: HONG_KONG }), null)
  assert.equal(deepSeekPeakNotice({ instantMs: Date.UTC(2026, 10, 16, 12, 0), modelName: 'deepseek-v4.1-flash', timeZone: HONG_KONG }), null)
  assert.equal(deepSeekPeakNotice({ instantMs: null, modelName: 'deepseek-v4.1-flash', timeZone: HONG_KONG }), null)
  assert.equal(deepSeekPeakNotice({}), null)
})

test('peak windows render in the reader zone, crossing dates when needed', () => {
  // 01:00-04:00 UTC is 20:00-23:00 the previous evening in New York in November.
  assert.equal(describePeakWindows(Date.UTC(2026, 10, 16, 2, 0), NEW_YORK), '20:00–23:00 / 01:00–05:00')
  // An unknown zone falls back to UTC instead of throwing.
  assert.equal(describePeakWindows(Date.UTC(2026, 10, 16, 2, 0), 'Not/AZone'), '01:00–04:00 / 06:00–10:00')
})

test('the 12-hour clock keeps 12 AM at midnight and 12 PM at noon', () => {
  assert.deepEqual(toMeridiem(0), { hour12: 12, meridiem: 'AM' })
  assert.deepEqual(toMeridiem(1), { hour12: 1, meridiem: 'AM' })
  assert.deepEqual(toMeridiem(11), { hour12: 11, meridiem: 'AM' })
  assert.deepEqual(toMeridiem(12), { hour12: 12, meridiem: 'PM' })
  assert.deepEqual(toMeridiem(13), { hour12: 1, meridiem: 'PM' })
  assert.deepEqual(toMeridiem(23), { hour12: 11, meridiem: 'PM' })
})

test('the picker face converts back to the 24-hour clock', () => {
  assert.equal(to24Hour(12, 'AM'), 0)
  assert.equal(to24Hour(12, 'PM'), 12)
  assert.equal(to24Hour(1, 'AM'), 1)
  assert.equal(to24Hour(1, 'PM'), 13)
  assert.equal(to24Hour(11, 'PM'), 23)
  for (let hour24 = 0; hour24 < 24; hour24 += 1) {
    const face = toMeridiem(hour24)
    assert.equal(to24Hour(face.hour12, face.meridiem), hour24, `round trip at ${hour24}`)
  }
  assert.throws(() => to24Hour(0, 'AM'), RangeError)
  assert.throws(() => to24Hour(13, 'AM'), RangeError)
  assert.throws(() => to24Hour(3, 'XM'), RangeError)
  assert.throws(() => toMeridiem(24), RangeError)
})

test('pad2 formats one clock field', () => {
  assert.equal(pad2(0), '00')
  assert.equal(pad2(9), '09')
  assert.equal(pad2(59), '59')
})

test('a wall clock resolves to the right absolute instant in a fixed zone', () => {
  const hongKong = wallClockToInstant({ date: '2026-11-14', hour24: 9, minute: 0 }, HONG_KONG)
  assert.equal(hongKong.ok, true)
  assert.equal(hongKong.iso, '2026-11-14T01:00:00.000Z', 'Hong Kong is UTC+8 all year')

  const newYorkSummer = wallClockToInstant({ date: '2026-07-04', hour24: 9, minute: 0 }, NEW_YORK)
  assert.equal(newYorkSummer.ok, true)
  assert.deepEqual(localParts(newYorkSummer.instantMs, NEW_YORK).hour24, 9)
  assert.equal(zoneOffsetMs(newYorkSummer.instantMs, NEW_YORK), -4 * 3_600_000, 'July is daylight time')

  const utc = wallClockToInstant({ date: '2026-01-01', hour24: 0, minute: 0 }, 'UTC')
  assert.equal(utc.iso, '2026-01-01T00:00:00.000Z')
})

test('every resolved instant reads back as the wall clock it came from', () => {
  for (const zone of [HONG_KONG, NEW_YORK, 'Europe/Berlin', 'Australia/Adelaide', 'UTC']) {
    for (const date of ['2026-01-15', '2026-06-15', '2026-11-14']) {
      for (const hour24 of [0, 3, 12, 23]) {
        const resolved = wallClockToInstant({ date, hour24, minute: 45 }, zone)
        assert.equal(resolved.ok, true, `${zone} ${date} ${hour24}:45 should resolve`)
        const parts = localParts(resolved.instantMs, zone)
        assert.equal(parts.date, date, `${zone} date`)
        assert.equal(parts.hour24, hour24, `${zone} hour`)
        assert.equal(parts.minute, 45, `${zone} minute`)
      }
    }
  }
})

test('a daylight-saving gap is refused instead of being shifted', () => {
  const gap = wallClockToInstant({ date: '2026-03-08', hour24: 2, minute: 30 }, NEW_YORK)
  assert.equal(gap.ok, false)
  assert.equal(gap.reason, 'nonexistent-local-time')
})

test('a repeated wall clock still resolves to one real instant', () => {
  const ambiguous = wallClockToInstant({ date: '2026-11-01', hour24: 1, minute: 30 }, NEW_YORK)
  assert.equal(ambiguous.ok, true)
  const parts = localParts(ambiguous.instantMs, NEW_YORK)
  assert.equal(parts.hour24, 1)
  assert.equal(parts.minute, 30)
  const offsets = zoneOffsetMs(ambiguous.instantMs - 3_600_000, NEW_YORK)
  assert.ok(offsets === -4 * 3_600_000 || offsets === -5 * 3_600_000)
})

test('malformed dates and times are refused', () => {
  assert.equal(parseLocalDate('2026-02-30'), null)
  assert.equal(parseLocalDate('2026-2-3'), null)
  assert.equal(parseLocalDate('not-a-date'), null)
  assert.deepEqual(parseLocalDate('2026-02-28'), { year: 2026, month: 2, day: 28 })
  assert.equal(wallClockToInstant({ date: '2026-02-30', hour24: 9, minute: 0 }, UTC_ZONE).ok, false)
  assert.equal(wallClockToInstant({ date: '2026-01-01', hour24: 24, minute: 0 }, UTC_ZONE).ok, false)
  assert.equal(wallClockToInstant({ date: '2026-01-01', hour24: 9, minute: 60 }, UTC_ZONE).ok, false)
  assert.equal(wallClockToInstant({ date: '2026-01-01', hour24: 9, minute: 0 }, 'Mars/Olympus').reason, 'invalid-time-zone')
})

const UTC_ZONE = 'UTC'

test('only real IANA names are accepted as zones', () => {
  assert.equal(isValidTimeZone('UTC'), true)
  assert.equal(isValidTimeZone(HONG_KONG), true)
  assert.equal(isValidTimeZone('Asia/Nowhere'), false)
  assert.equal(isValidTimeZone(''), false)
  assert.equal(isValidTimeZone(undefined), false)
})

test('RRULE text pins the zone with DTSTART and projects the cadence', () => {
  const start = wallClockToInstant({ date: '2026-11-14', hour24: 9, minute: 0 }, HONG_KONG)
  assert.equal(start.ok, true)

  assert.equal(
    buildRrule({ repeat: 'daily', instantMs: start.instantMs, timeZone: HONG_KONG }),
    'DTSTART;TZID=Asia/Hong_Kong:20261114T090000\nRRULE:FREQ=DAILY',
  )
  assert.equal(
    buildRrule({ repeat: 'weekdays', instantMs: start.instantMs, timeZone: HONG_KONG }),
    'DTSTART;TZID=Asia/Hong_Kong:20261114T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;WKST=MO',
  )
  assert.equal(
    buildRrule({ repeat: 'weekly', instantMs: start.instantMs, timeZone: HONG_KONG }),
    'DTSTART;TZID=Asia/Hong_Kong:20261114T090000\nRRULE:FREQ=WEEKLY;BYDAY=SA;WKST=MO',
    '2026-11-14 is a Saturday',
  )
  assert.equal(
    buildRrule({ repeat: 'monthly', instantMs: start.instantMs, timeZone: HONG_KONG }),
    'DTSTART;TZID=Asia/Hong_Kong:20261114T090000\nRRULE:FREQ=MONTHLY;BYMONTHDAY=14',
  )

  const monthEnd = wallClockToInstant({ date: '2026-01-31', hour24: 7, minute: 5 }, HONG_KONG)
  assert.match(
    buildRrule({ repeat: 'monthly', instantMs: monthEnd.instantMs, timeZone: HONG_KONG }),
    /BYMONTHDAY=31$/,
  )
  assert.equal(skipsShortMonths(31), true)
  assert.equal(skipsShortMonths(29), true)
  assert.equal(skipsShortMonths(28), false)
  assert.throws(() => buildRrule({ repeat: 'hourly', instantMs: 0, timeZone: HONG_KONG }), RangeError)
})

test('the title summary is one trimmed line of at most 120 characters', () => {
  assert.equal(summariseTitle('  hello\n\n  world  '), 'hello world')
  assert.equal(summariseTitle(''), '')
  const long = 'x'.repeat(300)
  const summary = summariseTitle(long)
  assert.equal(summary.length, MAX_TITLE_CHARS)
  assert.ok(summary.endsWith('…'))
  assert.equal(summariseTitle('a'.repeat(120)).length, 120, 'a title at the limit is kept whole')
  assert.ok(summariseTitle('  spaced  out  ').length <= MAX_TITLE_CHARS)
})

function baseRequest(overrides = {}) {
  return {
    sessionId: 'session-a',
    dueAt: new Date(1_800_000_000_000 + 120_000).toISOString(),
    timeZone: HONG_KONG,
    text: 'hello',
    ...overrides,
  }
}

const NOW = 1_800_000_000_000

test('a valid create request normalizes to trimmed content', () => {
  const result = validateCreateRequest(baseRequest({ text: '  hi there  ' }), NOW)
  assert.equal(result.ok, true)
  assert.equal(result.value.text, 'hi there')
  assert.equal(result.value.dueMs, Date.parse(baseRequest().dueAt))
  assert.deepEqual(result.value.images, [])
  assert.deepEqual(result.value.fileReceipts, [])
  assert.equal(result.value.repeat, null)
})

test('a past time and a time under thirty seconds ahead are refused', () => {
  const past = validateCreateRequest(baseRequest({ dueAt: new Date(NOW - 1000).toISOString() }), NOW)
  assert.equal(past.ok, false)
  assert.equal(past.code, 'too-soon')

  const borderline = validateCreateRequest(baseRequest({ dueAt: new Date(NOW + MIN_LEAD_MS - 1).toISOString() }), NOW)
  assert.equal(borderline.code, 'too-soon')

  const accepted = validateCreateRequest(baseRequest({ dueAt: new Date(NOW + MIN_LEAD_MS).toISOString() }), NOW)
  assert.equal(accepted.ok, true)
})

test('an empty message is refused unless an attachment or file is present', () => {
  assert.equal(validateCreateRequest(baseRequest({ text: '   ' }), NOW).code, 'empty')
  assert.equal(validateCreateRequest(baseRequest({ text: '' }), NOW).code, 'empty')
  assert.equal(
    validateCreateRequest(baseRequest({ text: '  ', fileReceipts: ['receipt-1'] }), NOW).ok,
    true,
    'a file-only message is allowed',
  )
  assert.equal(
    validateCreateRequest(baseRequest({
      text: ' ',
      images: [{ mediaType: 'image/png', data: 'AAAA' }],
    }), NOW).ok,
    true,
    'an image-only message is allowed',
  )
})

test('too many images, malformed images and an unknown zone are refused', () => {
  const image = { mediaType: 'image/png', data: 'AAAA' }
  const eleven = Array.from({ length: 11 }, () => image)
  assert.equal(validateCreateRequest(baseRequest({ images: eleven }), NOW).code, 'too-many-images')
  assert.equal(validateCreateRequest(baseRequest({ images: Array.from({ length: 10 }, () => image) }), NOW).ok, true)
  assert.equal(validateCreateRequest(baseRequest({ images: [{ mediaType: '', data: 'AAAA' }] }), NOW).code, 'invalid-images')
  assert.equal(validateCreateRequest(baseRequest({ images: [{ mediaType: 'image/png', data: '' }] }), NOW).code, 'invalid-images')
  assert.equal(validateCreateRequest(baseRequest({ images: 'nope' }), NOW).code, 'invalid-images')
  assert.equal(validateCreateRequest(baseRequest({ timeZone: 'Nowhere/Land' }), NOW).code, 'invalid-time-zone')
  assert.equal(validateCreateRequest(baseRequest({ dueAt: '2026-01-01 09:00' }), NOW).code, 'invalid-due-at')
  assert.equal(validateCreateRequest(baseRequest({ sessionId: '' }), NOW).code, 'invalid-session')
  assert.equal(validateCreateRequest(null, NOW).code, 'invalid-request')
})

test('oversized text is refused', () => {
  const tooLong = 'x'.repeat(MAX_TEXT_CHARS + 1)
  assert.equal(validateCreateRequest(baseRequest({ text: tooLong }), NOW).code, 'text-too-long')
  assert.equal(validateCreateRequest(baseRequest({ text: 'x'.repeat(MAX_TEXT_CHARS) }), NOW).ok, true)
})

test('Repeat is refused together with attachments', () => {
  assert.equal(validateCreateRequest(baseRequest({ repeat: 'daily' }), NOW).ok, true)
  assert.equal(validateCreateRequest(baseRequest({ repeat: 'hourly' }), NOW).code, 'invalid-repeat')
  assert.equal(
    validateCreateRequest(baseRequest({ repeat: 'daily', fileReceipts: ['r'] }), NOW).code,
    'repeat-with-attachments',
  )
  assert.equal(
    validateCreateRequest(baseRequest({
      repeat: 'weekly',
      images: [{ mediaType: 'image/png', data: 'AAAA' }],
    }), NOW).code,
    'repeat-with-attachments',
  )
  assert.equal(validateCreateRequest(baseRequest({ repeat: 'monthly', text: '   ' }), NOW).code, 'empty')
})

test('duplicate file receipts collapse to one', () => {
  const result = validateCreateRequest(baseRequest({ fileReceipts: ['a', 'a', 'b'] }), NOW)
  assert.deepEqual(result.value.fileReceipts, ['a', 'b'])
})

test('the earliest pending record wins, ignoring settled ones', () => {
  const rows = [
    { id: 'sent', status: 'sent', dueAt: new Date(NOW).toISOString() },
    { id: 'late', status: 'pending', dueAt: new Date(NOW + 5000).toISOString() },
    { id: 'soon', status: 'pending', dueAt: new Date(NOW + 1000).toISOString() },
    { id: 'stuck', status: 'sending', dueAt: new Date(NOW + 2000).toISOString() },
    { id: 'failed', status: 'failed', dueAt: new Date(NOW + 300).toISOString() },
  ]
  assert.equal(earliestPending(rows).id, 'soon')
  assert.equal(earliestPending([]), undefined)
  assert.equal(earliestPending([{ id: 'x', status: 'sent', dueAt: new Date(NOW).toISOString() }]), undefined)
  assert.equal(earliestPending([{ id: 'y', status: 'pending', dueAt: 'not a date' }]), undefined)
})

test('long waits are chunked to what a timer can hold', () => {
  assert.equal(timerDelay(NOW + 1000, NOW), 1000)
  assert.equal(timerDelay(NOW - 1000, NOW), 0, 'an overdue record fires immediately')
  const far = NOW + 30 * 24 * 3_600_000
  assert.equal(timerDelay(far, NOW), MAX_TIMER_DELAY_MS)
  assert.ok(timerDelay(far, NOW) < far - NOW)
  assert.equal(timerDelay(NOW + 1.5, NOW), 2, 'sub-millisecond waits round up')
  assert.equal(timerDelay(Number.POSITIVE_INFINITY, NOW), MAX_TIMER_DELAY_MS)
})

test('a delivery over a minute late is reported as late', () => {
  assert.equal(isLate(NOW, NOW), false)
  assert.equal(isLate(NOW, NOW + LATE_THRESHOLD_MS), false)
  assert.equal(isLate(NOW, NOW + LATE_THRESHOLD_MS + 1), true)
  assert.equal(isLate(Number.NaN, NOW), false)
})

test('retention drops finished records older than seven days', () => {
  const now = NOW
  const rows = [
    { id: 'old-sent', status: 'sent', sentAt: new Date(now - RETENTION_MS - 1).toISOString() },
    { id: 'fresh-sent', status: 'sent', sentAt: new Date(now - 1000).toISOString() },
    { id: 'old-cancelled', status: 'cancelled', updatedAt: new Date(now - RETENTION_MS - 1).toISOString() },
    { id: 'old-pending', status: 'pending', updatedAt: new Date(now - RETENTION_MS - 1).toISOString() },
    { id: 'old-failed', status: 'failed', updatedAt: new Date(now - RETENTION_MS - 1).toISOString() },
  ]
  assert.deepEqual(pruneTargets(rows, now).sort(), ['old-cancelled', 'old-sent'])
})

test('clearing history selects exactly the settled records', () => {
  const rows = [
    { id: 'sent-old', status: 'sent', sentAt: new Date(NOW - RETENTION_MS * 2).toISOString() },
    { id: 'cancelled', status: 'cancelled', updatedAt: new Date(NOW).toISOString() },
    { id: 'pending', status: 'pending', dueAt: new Date(NOW + 1000).toISOString() },
    { id: 'sending', status: 'sending', dueAt: new Date(NOW - 1000).toISOString() },
    { id: 'failed', status: 'failed', dueAt: new Date(NOW - 1000).toISOString() },
    { id: '', status: 'sent' },
    { id: 'unknown', status: 'archived' },
    null,
  ]
  assert.deepEqual(historyTargets(rows), ['sent-old', 'cancelled'],
    'settled rows of any age are selected; waiting, sending, failed and malformed rows are not')
  assert.deepEqual(historyTargets([]), [])
  assert.deepEqual(historyTargets(undefined), [])
})

test('the strip summary counts pending records and names the next one', () => {
  const rows = [
    { id: 'a', status: 'pending', dueAt: new Date(NOW + 5000).toISOString() },
    { id: 'b', status: 'pending', dueAt: new Date(NOW + 1000).toISOString() },
    { id: 'c', status: 'sent', dueAt: new Date(NOW).toISOString() },
  ]
  const summary = pendingSummary(rows, NOW)
  assert.equal(summary.pending, 2)
  assert.equal(summary.nextDueMs, NOW + 1000)
  assert.equal(pendingSummary([], NOW).nextDueMs, null)
})

test('the storage domain name is a legal storage unit name', () => {
  // @deepseek-ai/dsh-storage exports this pattern as UNIT_NAME_RE and
  // @deepseek-ai/dsh-storage-domain applies it to the domain name and every
  // table name; a hyphen would throw when the domain is defined.
  const UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/
  assert.ok(UNIT_NAME_RE.test(DOMAIN_NAME), `${DOMAIN_NAME} must match ${UNIT_NAME_RE}`)
  assert.ok(UNIT_NAME_RE.test('messages'))
  assert.equal(UNIT_NAME_RE.test('dsh-scheduled-message'), false, 'the package name is not a unit name')
})

test('the pending cap and retention constants are the documented ones', () => {
  assert.equal(MAX_PENDING, 500)
  assert.equal(RETENTION_MS, 7 * 24 * 60 * 60 * 1000)
  assert.equal(MIN_LEAD_MS, 30_000)
})

test('due instants format through Intl without throwing', () => {
  const instant = Date.parse('2026-11-14T01:00:00.000Z')
  const text = describeDue(instant, 'en-GB', HONG_KONG)
  assert.ok(text.includes('9:00'), `expected a 12-hour or 24-hour time, got ${text}`)
  assert.ok(describeDue(instant, 'not a locale', HONG_KONG).length > 0)
})

// ---------------------------------------------------------------- schema v2

const UTC_ZERO_PAD = '2026-11-15T00:00:00.000Z'

const V1_RECORD = {
  id: 'msg-1',
  sessionId: 'session-a',
  dueAt: '2026-11-16T01:00:00.000Z',
  timeZone: HONG_KONG,
  text: 'hello',
  images: [{ attachmentId: 'img-1', mediaType: 'image/png', name: 'a.png' }],
  files: [],
  createdAt: UTC_ZERO_PAD,
  updatedAt: UTC_ZERO_PAD,
  status: 'pending',
}

const V2_NEW = {
  id: 'msg-2',
  target: { kind: 'new', cwd: '/work/ws', workspaceId: 'ws-1', title: 'Later' },
  dueAt: '2026-11-16T02:00:00.000Z',
  timeZone: HONG_KONG,
  text: 'later',
  images: [],
  files: [{ attachmentId: 'file-1', name: 'spec.pdf', bytes: 2048 }],
  createdAt: UTC_ZERO_PAD,
  updatedAt: UTC_ZERO_PAD,
  status: 'pending',
}

const IMAGE = { mediaType: 'image/png', data: 'AAAA' }

function hongKongAt(date, hour24, minute) {
  const resolved = wallClockToInstant({ date, hour24, minute }, HONG_KONG)
  assert.equal(resolved.ok, true, 'Hong Kong has no gap at ' + date + ' ' + hour24 + ':' + minute)
  return resolved.instantMs
}

function newYorkAt(date, hour24, minute) {
  const resolved = wallClockToInstant({ date, hour24, minute }, NEW_YORK)
  assert.equal(resolved.ok, true, 'New York has a wall clock at ' + date + ' ' + hour24 + ':' + minute)
  return resolved.instantMs
}

test('the domain is version 2 and still opens version 1', () => {
  assert.equal(DOMAIN_VERSION, 2)
  assert.deepEqual([...COMPATIBLE_VERSIONS], [1])
  assert.deepEqual([...RECORD_STATUSES], ['pending', 'sending', 'sent', 'failed', 'cancelled'])
  assert.equal(MAX_ERROR_CHARS, 500)
  assert.ok(MAX_IMAGE_BYTES > 0 && MAX_MESSAGE_IMAGE_BYTES > MAX_IMAGE_BYTES)
  assert.equal(SENT_WINDOW_MS, 24 * 60 * 60 * 1000)
})

test('a v1 record migrates to a session target', () => {
  const migrated = migrateRecord(V1_RECORD)
  assert.deepEqual(migrated.target, { kind: 'session', sessionId: 'session-a' })
  assert.equal(migrated.sessionId, 'session-a')
  assert.equal(migrated.id, 'msg-1')
  assert.equal(migrated.status, 'pending')
  assert.equal(migrated.text, 'hello')
  assert.deepEqual(migrated.images, V1_RECORD.images)
  assert.equal('sentAt' in migrated, false)
  assert.equal('error' in migrated, false)
  assert.equal(migrateRecord(null), null)
  assert.equal(migrateRecord('nope'), null)
  assert.equal(migrateRecord([]), null)
})

test('migration is idempotent and leaves a v2 record alone', () => {
  const once = migrateRecord(V1_RECORD)
  assert.deepEqual(migrateRecord(once), once)
  assert.deepEqual(migrateRecord(migrateRecord(V1_RECORD)), once)
  assert.deepEqual(migrateRecord(V2_NEW), V2_NEW)
  assert.deepEqual(migrateRecord(migrateRecord(V2_NEW)), V2_NEW)
})

test('migration defaults absent fields instead of throwing', () => {
  const bare = migrateRecord({ sessionId: 's1' })
  assert.deepEqual(bare.target, { kind: 'session', sessionId: 's1' })
  assert.equal(bare.timeZone, 'UTC')
  assert.deepEqual(bare.images, [])
  assert.deepEqual(bare.files, [])
  assert.equal(bare.text, '')
  assert.equal(bare.status, 'pending')
  assert.equal(migrateRecord({ ...V1_RECORD, sessionId: '' }).target, undefined)
  assert.equal(migrateRecord({ ...V1_RECORD, timeZone: '' }).timeZone, 'UTC')
})

test('parseRecord accepts a v1 record and normalizes it to v2', () => {
  const parsed = parseRecord(V1_RECORD)
  assert.deepEqual(parsed.target, { kind: 'session', sessionId: 'session-a' })
  assert.equal(parsed.sessionId, 'session-a')
  assert.equal(parsed.status, 'pending')
  assert.equal(parsed.timeZone, HONG_KONG)
  assert.deepEqual(parsed.files, [])
  assert.equal('sentAt' in parsed, false)
})

test('parseRecord accepts both v2 target kinds', () => {
  const fresh = parseRecord(V2_NEW)
  assert.deepEqual(fresh.target, V2_NEW.target)
  assert.equal(fresh.sessionId, undefined)
  assert.deepEqual(fresh.files, V2_NEW.files)

  const created = parseRecord({ ...V2_NEW, sessionId: 'session-created' })
  assert.equal(created.sessionId, 'session-created')

  const moved = parseRecord({
    ...V2_NEW,
    target: { kind: 'session', sessionId: 'session-b' },
    sessionId: 'session-created',
  })
  assert.deepEqual(moved.target, { kind: 'session', sessionId: 'session-b' })
  assert.equal(moved.sessionId, 'session-b', 'a session target owns the resolved id')
})

test('parseRecord keeps a fallback zone and boolean flags', () => {
  const parsed = parseRecord({ ...V1_RECORD, timeZone: 'Mars/Olympus', late: 1, status: 'sent', sentAt: UTC_ZERO_PAD })
  assert.equal(parsed.timeZone, 'UTC')
  assert.equal(parsed.late, true)
  assert.equal(parsed.sentAt, UTC_ZERO_PAD)
})

test('parseRecord refuses a bad status, instant or attachment', () => {
  assert.throws(() => parseRecord({ ...V1_RECORD, status: 'exploded' }), /unknown status exploded/)
  assert.throws(() => parseRecord({ ...V1_RECORD, dueAt: 'tomorrow' }), /dueAt/)
  assert.throws(() => parseRecord({ ...V1_RECORD, createdAt: '' }), /createdAt/)
  assert.throws(() => parseRecord({ ...V1_RECORD, updatedAt: 'soon' }), /updatedAt/)
  assert.throws(() => parseRecord({ ...V1_RECORD, id: '' }), /id/)
  assert.throws(() => parseRecord({ ...V1_RECORD, images: [{ mediaType: 'image/png' }] }), /attachmentId/)
  assert.throws(() => parseRecord({ ...V1_RECORD, images: [{ attachmentId: '' }] }), /attachmentId/)
  assert.throws(() => parseRecord({ ...V1_RECORD, files: 'nope' }), /files/)
  assert.throws(() => parseRecord({ ...V1_RECORD, target: { kind: 'automation' } }), /target/)
  assert.throws(() => parseRecord({ ...V1_RECORD, sessionId: '', target: undefined }), /target/)
  assert.throws(() => parseRecord(null), /object/)
  assert.throws(() => parseRecord([]), /object/)
})

test('a stored error is clamped and kept only when present', () => {
  const clamped = parseRecord({ ...V1_RECORD, status: 'failed', error: 'x'.repeat(4000) }, { maxErrorChars: 12 })
  assert.equal(clamped.error.length, 12)
  assert.equal(parseRecord({ ...V1_RECORD, status: 'failed', error: 'boom' }).error, 'boom')
  assert.equal('error' in parseRecord(V1_RECORD), false)
  assert.equal(parseRecord({ ...V1_RECORD, status: 'failed', error: 'x'.repeat(4000) }).error.length, MAX_ERROR_CHARS)
})

test('updatedAt strictly increases even when the clock stands still', () => {
  const previous = UTC_ZERO_PAD
  const previousMs = Date.parse(previous)
  assert.equal(nextUpdatedAt(previous, previousMs - 60_000), new Date(previousMs + 1).toISOString())
  assert.equal(nextUpdatedAt(previous, previousMs), new Date(previousMs + 1).toISOString())
  assert.equal(nextUpdatedAt(previous, previousMs + 60_000), new Date(previousMs + 60_000).toISOString())
  assert.equal(nextUpdatedAt(undefined, previousMs), new Date(previousMs).toISOString())
  let token = previous
  for (let round = 0; round < 5; round += 1) {
    const next = nextUpdatedAt(token, Date.parse(token))
    assert.ok(Date.parse(next) > Date.parse(token), 'round ' + round + ' must advance')
    token = next
  }
})

test('validateTarget accepts both kinds', () => {
  assert.deepEqual(
    validateTarget({ kind: 'session', sessionId: 's1', extra: true }),
    { ok: true, value: { kind: 'session', sessionId: 's1' } },
  )
  assert.deepEqual(validateTarget({ kind: 'new', cwd: '/work/ws' }), { ok: true, value: { kind: 'new', cwd: '/work/ws' } })
  assert.deepEqual(
    validateTarget({ kind: 'new', cwd: 'C:\\work\\ws', workspaceId: 'w1', title: 'Later' }),
    { ok: true, value: { kind: 'new', cwd: 'C:\\work\\ws', workspaceId: 'w1', title: 'Later' } },
  )
  assert.equal(validateTarget({ kind: 'new', cwd: '\\\\server\\share' }).ok, true)
})

test('validateTarget rejects anything else with one stable code', () => {
  const cases = [
    null,
    'session-a',
    { kind: 'session', sessionId: '' },
    { kind: 'session' },
    { kind: 'new' },
    { kind: 'new', cwd: 'relative/path' },
    { kind: 'new', cwd: '' },
    { kind: 'new', cwd: '/work/ws', workspaceId: '' },
    { kind: 'new', cwd: '/work/ws', title: 7 },
    { kind: 'automation', taskId: 't1' },
  ]
  for (const candidate of cases) {
    const result = validateTarget(candidate)
    assert.equal(result.ok, false, String(JSON.stringify(candidate)))
    assert.equal(result.code, 'invalid-target')
    assert.ok(result.message.length > 0)
  }
})

test('validateMessageContent enforces every limit', () => {
  assert.equal(validateMessageContent({ text: '  hi  ' }).ok, true)
  assert.equal(validateMessageContent({ text: '   ' }).code, 'empty')
  assert.equal(validateMessageContent({}).code, 'empty')
  assert.equal(validateMessageContent(undefined).code, 'empty')
  assert.equal(validateMessageContent({ text: '', images: [IMAGE] }).ok, true)
  assert.equal(validateMessageContent({ text: '', files: [{ attachmentId: 'f1', name: 'a.pdf', bytes: 10 }] }).ok, true)
  assert.equal(validateMessageContent({ text: 'x'.repeat(MAX_TEXT_CHARS + 1) }).code, 'text-too-long')
  assert.equal(validateMessageContent({ text: 'x'.repeat(MAX_TEXT_CHARS) }).ok, true)
  assert.equal(validateMessageContent({ text: 42 }).code, 'invalid-text')
  assert.equal(validateMessageContent({ images: 'nope' }).code, 'invalid-images')
  assert.equal(validateMessageContent({ images: [{}] }).code, 'invalid-images')
  assert.equal(validateMessageContent({ images: [{ mediaType: 'image/png', data: '' }] }).code, 'invalid-images')
  assert.equal(validateMessageContent({ images: [{ mediaType: '', data: 'AAAA' }] }).code, 'invalid-images')
  assert.equal(
    validateMessageContent({ images: Array.from({ length: MAX_IMAGES + 1 }, () => IMAGE) }).code,
    'too-many-images',
  )
  assert.equal(validateMessageContent({ images: [IMAGE, IMAGE], limits: { maxImagesPerMessage: 1 } }).code, 'too-many-images')
  assert.equal(validateMessageContent({ images: [IMAGE], limits: { maxImageBytes: 2 } }).code, 'image-too-large')
  assert.equal(validateMessageContent({ images: [IMAGE], limits: { maxImageBytes: 3 } }).ok, true)
  assert.equal(
    validateMessageContent({ images: [IMAGE, IMAGE], limits: { maxMessageImageBytes: 5 } }).code,
    'images-too-large',
  )
  assert.equal(validateMessageContent({ files: [{ name: 'a.pdf' }] }).code, 'invalid-files')
  assert.equal(validateMessageContent({ files: [{ attachmentId: '' }] }).code, 'invalid-files')
  assert.equal(validateMessageContent({ files: [{ attachmentId: 'f', bytes: -1 }] }).code, 'invalid-files')
  assert.equal(validateMessageContent({ files: 'nope' }).code, 'invalid-files')
  assert.equal(
    validateMessageContent({ files: [{ attachmentId: 'f', bytes: 10 }], limits: { maxFilesBytes: 5 } }).code,
    'files-too-large',
  )
  assert.equal(validateMessageContent({ text: 'x', limits: { maxTextChars: 0 } }).ok, true)
})

test('validateMessageContent reports the normalized content and sizes', () => {
  const result = validateMessageContent({
    text: 'hi',
    images: [{ mediaType: 'image/png', data: 'AAAA', name: 'a.png' }],
    files: [{ attachmentId: 'f1', name: 'a.pdf', bytes: 10 }],
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.text, 'hi')
  assert.deepEqual(result.value.images, [{ mediaType: 'image/png', data: 'AAAA', name: 'a.png' }])
  assert.equal(result.value.textChars, 2)
  assert.equal(result.value.imageBytes, 3)
  assert.equal(result.value.fileBytes, 10)
})

test('the base64 byte estimate subtracts padding', () => {
  assert.equal(estimateBase64Bytes('AAAA'), 3)
  assert.equal(estimateBase64Bytes('AAA='), 2)
  assert.equal(estimateBase64Bytes('AA=='), 1)
  assert.equal(estimateBase64Bytes(''), 0)
  assert.equal(estimateBase64Bytes(undefined), 0)
  assert.equal(estimateBase64Bytes('AA AA'), 3)
})

function updateBase(overrides = {}) {
  return { id: 'msg-1', expectedUpdatedAt: UTC_ZERO_PAD, ...overrides }
}

const UPDATE_NOW = Date.parse(UTC_ZERO_PAD)

test('validateUpdateRequest accepts each change field', () => {
  const dueAt = new Date(UPDATE_NOW + 10 * 60_000).toISOString()
  assert.equal(validateUpdateRequest(updateBase({ dueAt }), UPDATE_NOW).value.dueAt, dueAt)
  assert.equal(validateUpdateRequest(updateBase({ dueAt }), UPDATE_NOW).value.dueMs, Date.parse(dueAt))
  assert.equal(validateUpdateRequest(updateBase({ text: ' new text ' }), UPDATE_NOW).value.text, 'new text')
  assert.deepEqual(
    validateUpdateRequest(updateBase({ target: { kind: 'new', cwd: '/work/ws', workspaceId: 'w1' } }), UPDATE_NOW).value.target,
    { kind: 'new', cwd: '/work/ws', workspaceId: 'w1' },
  )
  assert.equal(validateUpdateRequest(updateBase({ addImages: [IMAGE] }), UPDATE_NOW).value.addImages.length, 1)
  assert.deepEqual(validateUpdateRequest(updateBase({ addFileIds: ['f1', 'f1', 'f2'] }), UPDATE_NOW).value.addFileIds, ['f1', 'f2'])
  assert.deepEqual(
    validateUpdateRequest(updateBase({ removeAttachmentIds: ['a1', 'a1'] }), UPDATE_NOW).value.removeAttachmentIds,
    ['a1'],
  )
  assert.equal(validateUpdateRequest(updateBase({ text: '' }), UPDATE_NOW).ok, true, 'an empty text is judged after the merge')
})

test('validateUpdateRequest combines every field in one request', () => {
  const dueAt = new Date(UPDATE_NOW + 10 * 60_000).toISOString()
  const result = validateUpdateRequest(updateBase({
    dueAt,
    text: 'edited',
    target: { kind: 'session', sessionId: 'session-b' },
    addImages: [IMAGE],
    addFileIds: ['f1'],
    removeAttachmentIds: ['a1'],
  }), UPDATE_NOW)
  assert.equal(result.ok, true)
  assert.equal(result.value.id, 'msg-1')
  assert.equal(result.value.expectedUpdatedAt, UTC_ZERO_PAD)
  assert.equal(result.value.dueAt, dueAt)
  assert.equal(result.value.text, 'edited')
  assert.deepEqual(result.value.target, { kind: 'session', sessionId: 'session-b' })
  assert.deepEqual(result.value.addImages, [IMAGE])
  assert.deepEqual(result.value.addFileIds, ['f1'])
  assert.deepEqual(result.value.removeAttachmentIds, ['a1'])
})

test('validateUpdateRequest refuses an empty or malformed request', () => {
  assert.equal(validateUpdateRequest(null, UPDATE_NOW).code, 'invalid-request')
  assert.equal(validateUpdateRequest(updateBase({ id: '' }), UPDATE_NOW).code, 'invalid-id')
  assert.equal(validateUpdateRequest({ id: 'msg-1' }, UPDATE_NOW).code, 'invalid-expected-updated-at')
  assert.equal(validateUpdateRequest(updateBase({ expectedUpdatedAt: 'yesterday' }), UPDATE_NOW).code, 'invalid-expected-updated-at')
  assert.equal(validateUpdateRequest(updateBase(), UPDATE_NOW).code, 'nothing-to-update')
  assert.equal(
    validateUpdateRequest(updateBase({ addImages: [], addFileIds: [], removeAttachmentIds: [] }), UPDATE_NOW).code,
    'nothing-to-update',
    'empty change lists are not changes',
  )
})

test('validateUpdateRequest refuses a time that is too soon or not an instant', () => {
  assert.equal(validateUpdateRequest(updateBase({ dueAt: 'tomorrow' }), UPDATE_NOW).code, 'invalid-due-at')
  assert.equal(validateUpdateRequest(updateBase({ dueAt: new Date(UPDATE_NOW).toISOString() }), UPDATE_NOW).code, 'too-soon')
  assert.equal(
    validateUpdateRequest(updateBase({ dueAt: new Date(UPDATE_NOW + MIN_LEAD_MS - 1).toISOString() }), UPDATE_NOW).code,
    'too-soon',
  )
  assert.equal(
    validateUpdateRequest(updateBase({ dueAt: new Date(UPDATE_NOW + MIN_LEAD_MS).toISOString() }), UPDATE_NOW).ok,
    true,
  )
})

test('validateUpdateRequest refuses a bad target and bad content', () => {
  assert.equal(validateUpdateRequest(updateBase({ target: { kind: 'automation' } }), UPDATE_NOW).code, 'invalid-target')
  assert.equal(validateUpdateRequest(updateBase({ target: { kind: 'new', cwd: 'relative' } }), UPDATE_NOW).code, 'invalid-target')
  assert.equal(validateUpdateRequest(updateBase({ text: 7 }), UPDATE_NOW).code, 'invalid-text')
  assert.equal(
    validateUpdateRequest(updateBase({ text: 'x'.repeat(MAX_TEXT_CHARS + 1) }), UPDATE_NOW).code,
    'text-too-long',
  )
  assert.equal(
    validateUpdateRequest(updateBase({ addImages: Array.from({ length: MAX_IMAGES + 1 }, () => IMAGE) }), UPDATE_NOW).code,
    'too-many-images',
  )
  assert.equal(validateUpdateRequest(updateBase({ addImages: 'nope' }), UPDATE_NOW).code, 'invalid-images')
  assert.equal(validateUpdateRequest(updateBase({ addFileIds: [''] }), UPDATE_NOW).code, 'invalid-files')
  assert.equal(validateUpdateRequest(updateBase({ removeAttachmentIds: [7] }), UPDATE_NOW).code, 'invalid-attachment-ids')
})

test('a removal plus empty text is refused by the merged check', () => {
  const update = validateUpdateRequest(updateBase({ text: '   ', removeAttachmentIds: ['img-1'] }), UPDATE_NOW)
  assert.equal(update.ok, true, 'the update itself is legal; only the merged record can be judged')
  const merged = validateMerged({ ...V1_RECORD, text: update.value.text, images: [], files: [] })
  assert.equal(merged.ok, false)
  assert.equal(merged.code, 'empty')
  assert.equal(validateMerged({ ...V1_RECORD, text: '' }).ok, true, 'the kept image still makes a message')
  assert.equal(validateMerged({ ...V1_RECORD, text: 'kept' }).ok, true)
})

test('dayLabel names today, tomorrow and the next few days', () => {
  const now = hongKongAt('2026-11-15', 9, 0)
  assert.deepEqual(dayLabel(hongKongAt('2026-11-15', 23, 0), now, HONG_KONG), {
    kind: 'today', date: '2026-11-15', isoWeekday: 7,
  })
  assert.deepEqual(dayLabel(hongKongAt('2026-11-16', 0, 5), now, HONG_KONG), {
    kind: 'tomorrow', date: '2026-11-16', isoWeekday: 1,
  })
  assert.deepEqual(dayLabel(hongKongAt('2026-11-18', 12, 0), now, HONG_KONG), {
    kind: 'weekday', date: '2026-11-18', isoWeekday: 3,
  })
  assert.equal(dayLabel(hongKongAt('2026-11-21', 12, 0), now, HONG_KONG).kind, 'weekday', 'six days out keeps a weekday name')
  assert.equal(dayLabel(hongKongAt('2026-11-22', 12, 0), now, HONG_KONG).kind, 'date', 'a week out gets the full date')
  assert.equal(dayLabel(hongKongAt('2026-11-14', 12, 0), now, HONG_KONG).kind, 'date', 'a past day gets the full date')
})

test('dayLabel crosses midnight on the calendar, not on elapsed time', () => {
  const lateNight = hongKongAt('2026-11-15', 23, 59)
  const justAfter = hongKongAt('2026-11-16', 0, 1)
  assert.ok(justAfter - lateNight <= 3 * 60_000)
  assert.equal(dayLabel(justAfter, lateNight, HONG_KONG).kind, 'tomorrow')
  const backwards = dayLabel(lateNight, justAfter, HONG_KONG)
  assert.equal(backwards.kind, 'date')
  assert.equal(backwards.date, '2026-11-15')
  assert.equal(
    zoneOffsetMs(lateNight, HONG_KONG),
    zoneOffsetMs(justAfter + 30 * 86_400_000, HONG_KONG),
    'Hong Kong keeps one offset all year',
  )
})

test('dayLabel follows the calendar across a New York DST change', () => {
  const early = newYorkAt('2026-03-08', 0, 10)
  const late = newYorkAt('2026-03-08', 23, 10)
  assert.ok(late - early < 24 * 3_600_000, 'the spring-forward day is 23 hours long')
  assert.equal(dayLabel(late, early, NEW_YORK).kind, 'today')
  assert.equal(dayLabel(late, early, NEW_YORK).date, '2026-03-08')

  const beforeMidnight = newYorkAt('2026-03-08', 23, 55)
  const afterMidnight = newYorkAt('2026-03-09', 0, 5)
  assert.ok(afterMidnight - beforeMidnight < 3_600_000)
  assert.equal(dayLabel(afterMidnight, beforeMidnight, NEW_YORK).kind, 'tomorrow')
  assert.equal(dayLabel(afterMidnight, beforeMidnight, NEW_YORK).date, '2026-03-09')

  assert.equal(
    dayLabel(newYorkAt('2026-03-15', 12, 0), newYorkAt('2026-03-08', 12, 0), NEW_YORK).kind,
    'date',
    'a week later is not a weekday label',
  )
  assert.equal(dayLabel(newYorkAt('2026-03-09', 12, 0), newYorkAt('2026-03-08', 12, 0), NEW_YORK).kind, 'tomorrow')
})

test('dayLabel falls back to UTC and refuses a broken instant', () => {
  const now = Date.UTC(2026, 10, 15, 0, 0)
  assert.equal(dayLabel(Date.UTC(2026, 10, 16, 0, 0), now, 'Not/AZone').kind, 'tomorrow')
  assert.throws(() => dayLabel(Number.NaN, now, HONG_KONG), RangeError)
  assert.throws(() => dayLabel(now, Number.NaN, HONG_KONG), RangeError)
})

test('pending rows sort by due time, then created time, then id', () => {
  const rows = [
    { id: 'b', dueAt: '2026-11-15T02:00:00.000Z', createdAt: UTC_ZERO_PAD },
    { id: 'a', dueAt: '2026-11-15T01:00:00.000Z', createdAt: UTC_ZERO_PAD },
    { id: 'c', dueAt: '2026-11-15T01:00:00.000Z', createdAt: UTC_ZERO_PAD },
    { id: 'early', dueAt: '2026-11-15T01:00:00.000Z', createdAt: '2026-11-13T00:00:00.000Z' },
    { id: 'broken', dueAt: 'whenever', createdAt: UTC_ZERO_PAD },
  ]
  assert.deepEqual(sortPendingRecords(rows).map((row) => row.id), ['early', 'a', 'c', 'b', 'broken'])
  assert.deepEqual(sortPendingRecords([]), [])
  assert.deepEqual(sortPendingRecords(undefined), [])
  assert.equal(rows[0].id, 'b', 'the input array is not reordered')
})

test('groupRecords orders day groups and appends the sent window', () => {
  const now = hongKongAt('2026-11-15', 9, 0)
  const iso = (ms) => new Date(ms).toISOString()
  const records = [
    {
      id: 'sent-old', status: 'sent',
      dueAt: iso(now - 3 * SENT_WINDOW_MS), sentAt: iso(now - 3 * SENT_WINDOW_MS), createdAt: UTC_ZERO_PAD,
    },
    {
      id: 'tomorrow-late', status: 'pending',
      dueAt: iso(hongKongAt('2026-11-16', 21, 0)), createdAt: UTC_ZERO_PAD,
    },
    {
      id: 'today-b', status: 'pending',
      dueAt: iso(hongKongAt('2026-11-15', 20, 0)), createdAt: UTC_ZERO_PAD,
    },
    {
      id: 'failed', status: 'failed',
      dueAt: iso(hongKongAt('2026-11-15', 8, 0)), createdAt: UTC_ZERO_PAD, error: 'blocked',
    },
    {
      id: 'today-a', status: 'sending',
      dueAt: iso(hongKongAt('2026-11-15', 10, 0)), createdAt: UTC_ZERO_PAD,
    },
    {
      id: 'tomorrow-early', status: 'pending',
      dueAt: iso(hongKongAt('2026-11-16', 9, 0)), createdAt: UTC_ZERO_PAD,
    },
    {
      id: 'sent-recent', status: 'sent',
      dueAt: iso(now - 120_000), sentAt: iso(now - 60_000), createdAt: UTC_ZERO_PAD,
    },
    {
      id: 'cancelled-recent', status: 'cancelled',
      dueAt: iso(now - 300_000), sentAt: iso(now - 120_000), createdAt: UTC_ZERO_PAD,
    },
    { id: 'broken', status: 'pending', dueAt: 'whenever', createdAt: UTC_ZERO_PAD },
  ]
  const groups = groupRecords(records, now, HONG_KONG)
  assert.deepEqual(groups.map((group) => group.kind), ['today', 'tomorrow', 'sent'])
  assert.deepEqual(groups.map((group) => group.date), ['2026-11-15', '2026-11-16', null])
  assert.deepEqual(groups[0].rows.map((row) => row.id), ['failed', 'today-a', 'today-b'])
  assert.deepEqual(groups[1].rows.map((row) => row.id), ['tomorrow-early', 'tomorrow-late'])
  assert.deepEqual(groups[2].rows.map((row) => row.id), ['sent-recent', 'cancelled-recent'])
  assert.equal(
    groups.flatMap((group) => group.rows).some((row) => row.id === 'sent-old'),
    false,
    'a settled record older than the window is not listed',
  )
  assert.equal(groups.flatMap((group) => group.rows).some((row) => row.id === 'broken'), false)
  assert.deepEqual(groupRecords([], now, HONG_KONG), [])
  assert.deepEqual(groupRecords(undefined, now, HONG_KONG), [])
})

test('countPending counts what still has to be sent', () => {
  assert.equal(countPending([
    { status: 'pending' },
    { status: 'sending' },
    { status: 'sent' },
    { status: 'failed' },
    { status: 'cancelled' },
    null,
  ]), 2)
  assert.equal(countPending([]), 0)
  assert.equal(countPending(undefined), 0)
})

test('the resolved session id follows a moved record', () => {
  assert.equal(resolveSessionId({ target: { kind: 'session', sessionId: 's1' } }), 's1')
  assert.equal(resolveSessionId({ target: { kind: 'new', cwd: '/work/ws' } }), undefined)
  assert.equal(resolveSessionId({ target: { kind: 'new', cwd: '/work/ws' }, sessionId: 'created' }), 'created')
  assert.equal(resolveSessionId({}), undefined)
  assert.equal(resolveSessionId(null), undefined)
  assert.equal(resolveSessionId(parseRecord(V1_RECORD)), 'session-a')
  assert.equal(resolveSessionId(parseRecord(V2_NEW)), undefined)
  assert.equal(resolveSessionId(parseRecord({ ...V2_NEW, sessionId: 'session-created' })), 'session-created')
})

test('describeDue returns an empty string instead of throwing without an instant', () => {
  // A view that is still loading has no instant yet. The old fallback called
  // toISOString() on an invalid Date, which throws RangeError('Invalid time value')
  // and took the whole panel down with it.
  assert.equal(describeDue(Number.NaN, 'en', 'Asia/Hong_Kong'), '')
  assert.equal(describeDue(undefined, 'en', 'Asia/Hong_Kong'), '')
  assert.equal(describeDue(Number.POSITIVE_INFINITY, 'en', 'Asia/Hong_Kong'), '')
  assert.equal(describeDue('not a date', 'en', 'Asia/Hong_Kong'), '')
  assert.ok(describeDue(Date.parse('2026-11-15T13:00:00.000Z'), 'en', 'Asia/Hong_Kong').length > 0)
})

const NEW_CONVERSATION = { kind: 'new', cwd: 'C:/work/a', workspaceId: 'ws-a' }

test('a create request names exactly one destination', () => {
  const legacy = validateCreateRequest(baseRequest(), NOW)
  assert.equal(legacy.ok, true)
  assert.deepEqual(legacy.value.target, { kind: 'session', sessionId: 'session-a' })
  assert.equal(legacy.value.sessionId, 'session-a', 'the v1 field is unchanged for an old client')

  const explicit = validateCreateRequest(baseRequest({ sessionId: undefined, target: { kind: 'session', sessionId: 'session-b' } }), NOW)
  assert.equal(explicit.ok, true)
  assert.deepEqual(explicit.value.target, { kind: 'session', sessionId: 'session-b' })
  assert.equal(explicit.value.sessionId, 'session-b', 'a session target still mirrors its id')

  const fresh = validateCreateRequest(baseRequest({ sessionId: undefined, target: NEW_CONVERSATION }), NOW)
  assert.equal(fresh.ok, true)
  assert.deepEqual(fresh.value.target, { kind: 'new', cwd: 'C:/work/a', workspaceId: 'ws-a' })
  assert.equal('sessionId' in fresh.value, false, 'a new conversation has no session yet')

  assert.equal(validateCreateRequest(baseRequest({ target: NEW_CONVERSATION }), NOW).code, 'invalid-request',
    'both destinations are ambiguous')
  assert.equal(validateCreateRequest(baseRequest({ sessionId: undefined }), NOW).code, 'invalid-session',
    'neither destination is refused')
  assert.equal(validateCreateRequest(baseRequest({ sessionId: undefined, target: { kind: 'new', cwd: 'relative' } }), NOW).code,
    'invalid-target', 'a relative cwd never becomes a conversation')
  assert.equal(validateCreateRequest(baseRequest({ sessionId: undefined, target: NEW_CONVERSATION, repeat: 'daily' }), NOW).code,
    'repeat-with-new-conversation', 'a repeating task needs a conversation that exists')
  assert.equal(validateCreateRequest(baseRequest({
    sessionId: undefined,
    target: NEW_CONVERSATION,
    images: [{ mediaType: 'image/png', data: 'AAAA' }],
  }), NOW).ok, true, 'a new conversation may still take an image')
})

test('the session form normalizes exactly as before sourceSessionId existed', () => {
  const result = validateCreateRequest(baseRequest(), NOW)
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, {
    target: { kind: 'session', sessionId: 'session-a' },
    sessionId: 'session-a',
    dueAt: new Date(NOW + 120_000).toISOString(),
    dueMs: NOW + 120_000,
    timeZone: HONG_KONG,
    text: 'hello',
    images: [],
    fileReceipts: [],
    repeat: null,
  }, 'the v1 request gains no field at all')
})

test('sourceSessionId belongs only to a new conversation that carries files', () => {
  const newTarget = { kind: 'new', cwd: 'C:/work/a', workspaceId: 'ws-a' }
  const withFile = (extra = {}) => baseRequest({
    sessionId: undefined,
    target: newTarget,
    fileReceipts: ['receipt-1'],
    ...extra,
  })

  const accepted = validateCreateRequest(withFile({ sourceSessionId: 'session-a' }), NOW)
  assert.equal(accepted.ok, true)
  assert.equal(accepted.value.sourceSessionId, 'session-a', 'the uploader is returned for the Host to resolve')
  assert.deepEqual(accepted.value.target, newTarget)
  assert.equal('sessionId' in accepted.value, false, 'a new conversation still has no session')

  assert.equal(validateCreateRequest(withFile(), NOW).code, 'invalid-request', 'files need their uploader')
  assert.equal(validateCreateRequest(withFile({ sourceSessionId: '' }), NOW).code, 'invalid-request',
    'an empty uploader id is refused')
  for (const wrong of [null, 7, {}, [], true]) {
    assert.equal(validateCreateRequest(withFile({ sourceSessionId: wrong }), NOW).code, 'invalid-request',
      'a non-string uploader id is refused')
  }
  assert.equal(validateCreateRequest(baseRequest({ sourceSessionId: 'session-a' }), NOW).code, 'invalid-request',
    'the session form never carries it')
  assert.equal(validateCreateRequest(baseRequest({
    sessionId: undefined,
    target: { kind: 'session', sessionId: 'session-b' },
    sourceSessionId: 'session-a',
  }), NOW).code, 'invalid-request', 'a session target never carries it')

  const noFiles = validateCreateRequest(baseRequest({
    sessionId: undefined,
    target: newTarget,
    sourceSessionId: 'session-a',
  }), NOW)
  assert.equal(noFiles.ok, true, 'a new conversation without files may still name its uploader')
  assert.equal(noFiles.value.sourceSessionId, 'session-a')

  const imageOnly = validateCreateRequest(baseRequest({
    sessionId: undefined,
    target: newTarget,
    images: [{ mediaType: 'image/png', data: 'AAAA' }],
  }), NOW)
  assert.equal(imageOnly.ok, true, 'an image-only new conversation needs no uploader')
})

/** One stored record as the tab would hold it. */
function pendingAt(id, dueIso, extra = {}) {
  return {
    id,
    status: 'pending',
    target: { kind: 'session', sessionId: 'session-a' },
    dueAt: dueIso,
    ...extra,
  }
}

test('two messages to one conversation conflict only when they are close', () => {
  const due = new Date(NOW + 3_600_000).toISOString()
  const candidate = { target: { kind: 'session', sessionId: 'session-a' }, dueAt: due }

  assert.equal(CONFLICT_WINDOW_MS, 120_000, 'the window is two minutes')
  assert.deepEqual(sameConversationConflict(candidate, []), [], 'nothing else scheduled, nothing to warn about')
  assert.deepEqual(sameConversationConflict(candidate, undefined), [], 'no list, no warning')

  assert.deepEqual(
    sameConversationConflict(candidate, [pendingAt('a', due)]).map(record => record.id),
    ['a'],
    'the same instant conflicts',
  )
  assert.equal(
    sameConversationConflict(candidate, [pendingAt('a', new Date(NOW + 3_600_000 + 120_000).toISOString())]).length,
    1,
    'two minutes apart is still inside the window',
  )
  assert.equal(
    sameConversationConflict(candidate, [pendingAt('a', new Date(NOW + 3_600_000 + 180_000).toISOString())]).length,
    0,
    'three minutes apart does not warn',
  )
  assert.equal(
    sameConversationConflict(candidate, [pendingAt('b', due, { target: { kind: 'session', sessionId: 'session-b' } })]).length,
    0,
    'another conversation queues independently',
  )
  assert.equal(
    sameConversationConflict(candidate, [pendingAt('c', due, { target: { kind: 'new', cwd: 'C:/work/a' } })]).length,
    0,
    'a kind-new record never conflicts',
  )
  assert.deepEqual(
    sameConversationConflict({ target: { kind: 'new', cwd: 'C:/work/a' }, dueAt: due }, [pendingAt('a', due)]),
    [],
    'a new conversation queues behind nothing',
  )
  assert.equal(
    sameConversationConflict(candidate, [pendingAt('d', due, { status: 'sent' })]).length,
    0,
    'a settled record is no longer waiting',
  )
  assert.equal(
    sameConversationConflict({ id: 'a', target: candidate.target, dueAt: due }, [pendingAt('a', due)]).length,
    0,
    'an editor does not warn about itself',
  )
  assert.equal(
    sameConversationConflict(candidate, [pendingAt('e', 'not an instant'), null, 'nope']).length,
    0,
    'a record without an instant is ignored',
  )
})

// ---------------------------------------------------------------- auto-continue

test('auto-continue copy, choices and retry policy are fixed shared constants', () => {
  assert.equal(
    CONTINUE_PROMPT,
    'Continue from where you left off. Review what you have already completed, identify what remains unfinished, and resume the task without repeating completed work. Make sure nothing is missed.',
  )
  assert.deepEqual([...AUTO_CONTINUE_CHOICES], [1, 2, 3, 5])
  assert.deepEqual([...AUTO_CONTINUE_FAILURE_CODES], ['TRANSPORT', 'TIMEOUT', 'STREAM_CLOSED', 'SERVER'])
  assert.deepEqual([...AUTO_CONTINUE_DELAYS_MS], [15_000, 45_000, 120_000, 300_000, 600_000])
  assert.equal(AUTO_CONTINUE_MAX_CAP, 10)
  assert.deepEqual([...AUTO_CONTINUE_STATES], ['armed', 'waiting', 'sending', 'done', 'exhausted', 'stopped'])
  for (const code of AUTO_CONTINUE_FAILURE_CODES) assert.equal(isAutoContinueFailure(code), true)
  for (const code of ['AUTH', 'QUOTA', 'RATE_LIMIT', 'INVALID_REQUEST', 'CONTEXT_WINDOW_EXCEEDED', 'ABORTED', 'UNKNOWN', '', null]) {
    assert.equal(isAutoContinueFailure(code), false, `${String(code)} is not a disconnect`)
  }
  assert.equal(autoContinueRetryDelayMs(0), 15_000)
  assert.equal(autoContinueRetryDelayMs(1), 45_000)
  assert.equal(autoContinueRetryDelayMs(2), 120_000)
  assert.equal(autoContinueRetryDelayMs(3), 300_000)
  assert.equal(autoContinueRetryDelayMs(4), 600_000)
  assert.equal(autoContinueRetryDelayMs(99), 600_000, 'later attempts hold at the longest gap')
  assert.equal(autoContinueRetryDelayMs(-1), 15_000, 'a malformed index uses the first gap')
})

test('create and update validate the automatic-continuation budget', () => {
  for (const max of AUTO_CONTINUE_CHOICES) {
    const created = validateCreateRequest(baseRequest({ autoContinue: max }), NOW)
    assert.equal(created.ok, true, `budget ${max} is accepted`)
    assert.equal(created.value.autoContinue, max)
  }
  const off = validateCreateRequest(baseRequest(), NOW)
  assert.equal('autoContinue' in off.value, false, 'off adds no field to the old request shape')
  const explicitOff = validateCreateRequest(baseRequest({ autoContinue: null }), NOW)
  assert.equal('autoContinue' in explicitOff.value, false, 'null means off')
  for (const bad of [0, 4, 6, -1, 1.5, '1', true, {}, []]) {
    assert.equal(validateCreateRequest(baseRequest({ autoContinue: bad }), NOW).code, 'invalid-auto-continue',
      `create refuses ${JSON.stringify(bad)}`)
  }
  assert.equal(validateCreateRequest(baseRequest({ repeat: 'daily', autoContinue: 1 }), NOW).code,
    'auto-continue-with-repeat', 'Repeat and auto-continue are mutually exclusive')

  assert.equal(validateUpdateRequest(updateBase({ autoContinue: 3 }), UPDATE_NOW).value.autoContinue, 3)
  assert.equal(validateUpdateRequest(updateBase({ autoContinue: null }), UPDATE_NOW).value.autoContinue, null)
  assert.equal(validateUpdateRequest(updateBase({ autoContinue: 4 }), UPDATE_NOW).code, 'invalid-auto-continue')
  assert.equal(validateUpdateRequest(updateBase({ autoContinue: 'once' }), UPDATE_NOW).code, 'invalid-auto-continue')
})

test('parseRecord keeps a valid auto-continue guard and refuses an ambiguous one', () => {
  const waiting = parseRecord({
    ...V2_NEW,
    status: 'sent',
    sentAt: UTC_ZERO_PAD,
    autoContinue: {
      max: 3,
      attempts: 1,
      state: 'waiting',
      nextAttemptAt: '2026-11-15T00:00:15.000Z',
      failureCode: 'TRANSPORT',
      detail: 'x'.repeat(MAX_ERROR_CHARS + 50),
      unknown: 'ignored',
    },
  })
  assert.deepEqual(waiting.autoContinue, {
    max: 3,
    attempts: 1,
    state: 'waiting',
    nextAttemptAt: '2026-11-15T00:00:15.000Z',
    failureCode: 'TRANSPORT',
    detail: 'x'.repeat(MAX_ERROR_CHARS),
  })
  const exhausted = parseRecord({
    ...V1_RECORD,
    status: 'sent',
    sentAt: UTC_ZERO_PAD,
    autoContinue: { max: 10, attempts: 10, state: 'exhausted', nextAttemptAt: 'ignored when not waiting', detail: 'gave up' },
  })
  assert.deepEqual(exhausted.autoContinue, { max: 10, attempts: 10, state: 'exhausted', detail: 'gave up' })
  const cleared = parseRecord({ ...V1_RECORD, autoContinue: null })
  assert.equal('autoContinue' in cleared, false, 'null is stored as no guard')
  assert.equal('autoContinue' in migrateRecord(V1_RECORD), false, 'older records need no guard')
  assert.equal(migrateRecord({ ...V2_NEW, autoContinue: { max: 1, attempts: 0, state: 'armed' } }).autoContinue.state, 'armed')

  assert.throws(() => parseRecord({ ...V1_RECORD, autoContinue: 'yes' }), /autoContinue must be an object/)
  for (const bad of [
    { max: 0, attempts: 0, state: 'armed' },
    { max: 11, attempts: 0, state: 'armed' },
    { max: 2.5, attempts: 0, state: 'armed' },
    { max: 1, attempts: 2, state: 'sending' },
    { max: 1, attempts: -1, state: 'armed' },
    { max: 1, attempts: 0, state: 'sleeping' },
    { max: 1, attempts: 0, state: 'waiting' },
    { max: 1, attempts: 0, state: 'waiting', nextAttemptAt: 'tomorrow' },
  ]) {
    assert.throws(() => parseRecord({ ...V1_RECORD, autoContinue: bad }), /autoContinue|auto-continue|unknown autoContinue/,
      `guards reject ${JSON.stringify(bad)}`)
  }
})

test('auto-continue guards hold retention, history clearing and grouping until settled', () => {
  const now = Date.parse('2026-11-15T08:00:00.000Z')
  const sentAt = '2026-11-14T08:00:00.000Z'
  const make = (id, autoContinue, overrides = {}) => ({
    ...V2_NEW,
    id,
    dueAt: '2026-11-14T09:00:00.000Z',
    sentAt,
    status: 'sent',
    ...(autoContinue === undefined ? {} : { autoContinue }),
    ...overrides,
  })
  const waiting = make('waiting', {
    max: 2,
    attempts: 0,
    state: 'waiting',
    nextAttemptAt: '2026-11-15T08:00:15.000Z',
  }, { dueAt: '2026-11-14T09:00:00.000Z' })
  const later = make('later', {
    max: 1,
    attempts: 0,
    state: 'waiting',
    nextAttemptAt: '2026-11-15T08:05:00.000Z',
  }, { dueAt: '2026-11-14T09:02:00.000Z' })
  const exhausted = make('exhausted', { max: 1, attempts: 1, state: 'exhausted' }, { dueAt: '2026-11-14T09:01:00.000Z' })
  const done = make('done', { max: 1, attempts: 1, state: 'done' })
  const stopped = make('stopped', { max: 1, attempts: 0, state: 'stopped' })
  const oldSent = make('old', undefined, { sentAt: '2026-11-01T00:00:00.000Z' })
  const records = [done, exhausted, later, waiting, stopped, oldSent]

  for (const record of [waiting, exhausted]) {
    assert.equal(autoContinueUnresolved(record), true, record.id + ' is unresolved')
  }
  for (const record of [done, stopped, oldSent, { ...waiting, status: 'pending' }, { ...oldSent, status: 'failed' }]) {
    assert.equal(autoContinueUnresolved(record), false, `${record.id}/${record.status} is resolved or not delivered`)
  }
  assert.equal(earliestAutoContinue(records), waiting, 'the earliest waiting instant wins')
  assert.equal(earliestAutoContinue([done, exhausted, oldSent]), undefined, 'only waiting guards need a timer')
  assert.equal(
    earliestAutoContinue([{ ...waiting, autoContinue: { ...waiting.autoContinue, nextAttemptAt: 'bad' } }]),
    undefined,
    'a malformed instant is ignored',
  )

  assert.deepEqual(pruneTargets(records, now + RETENTION_MS + 86_400_000).sort(), ['done', 'old', 'stopped'],
    'unresolved guards are never age-pruned; settled ones are')
  assert.deepEqual(historyTargets(records).sort(), ['done', 'old', 'stopped'],
    'Clear history skips armed, waiting, sending and exhausted guards')
  assert.deepEqual(historyTargets([{ ...waiting, state: 'armed', attempts: 0, nextAttemptAt: undefined }]), [],
    'an armed guard is unresolved too')

  const groups = groupRecords(records, now, 'UTC')
  assert.equal(groups[0].kind, 'autoContinue', 'unresolved delivered guards come first')
  assert.deepEqual(groups[0].rows.map(record => record.id), ['waiting', 'exhausted', 'later'],
    'the auto-continue group follows the original due order')
  const accepted = groups.find(group => group.kind === 'sent')
  assert.deepEqual(accepted.rows.map(record => record.id).sort(), ['done', 'stopped'],
    'settled guarded records join ordinary accepted history')
  assert.equal(accepted.rows.some(record => record.id === 'old'), false, 'the accepted group keeps its 24 h window')
})

// ---------------------------------------------------------------- follow-up sessions

const FOLLOWUP_ID = 'aaaaaaaa-1111-4111-8111-111111111111'
const FOLLOWUP_EXECUTION_ID = 'bbbbbbbb-2222-4222-8222-222222222222'
const FOLLOWUP_PROPOSED_ID = 'session-cccccccc-3333-4333-8333-333333333333'
const FOLLOWUP_SOURCE_ID = 'dddddddd-4444-4444-8444-444444444444'
const FOLLOWUP_WORKSPACE_ID = 'ws-shop'
const FOLLOWUP_NOW = Date.parse('2026-12-22T10:00:00.000Z')
const FOLLOWUP_IMAGE = Object.freeze({ mediaType: 'image/png', data: 'QUJD', name: 'shot.png' })
const FOLLOWUP_IMMUTABLE = [
  'id', 'submissionDigest', 'executionId', 'proposedSessionId', 'sourceSessionId',
  'targetWorkspaceId', 'text', 'images', 'files', 'timeZone', 'createdAt',
]

function followupPayload(overrides = {}) {
  return {
    id: FOLLOWUP_ID,
    sourceSessionId: FOLLOWUP_SOURCE_ID,
    targetWorkspaceId: FOLLOWUP_WORKSPACE_ID,
    text: 'Review the checkout changes.',
    timeZone: HONG_KONG,
    ...overrides,
  }
}

function validatedFollowup(overrides = {}) {
  const result = validateFollowupCreate(followupPayload(overrides), FOLLOWUP_NOW)
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.value
}

function durableImages(count) {
  return Array.from({ length: count }, (_, index) => ({
    attachmentId: 'att-image-' + (index + 1),
    mediaType: 'image/png',
    bytes: 1024,
    width: 4,
    height: 4,
    ...(index === 0 ? { name: 'shot.png' } : {}),
  }))
}

function durableFiles(count) {
  return Array.from({ length: count }, (_, index) => ({
    attachmentId: 'att-file-' + (index + 1),
    name: 'file-' + (index + 1) + '.txt',
    bytes: 12 + index,
  }))
}

function mintedFollowup(overrides = {}, options = {}) {
  const validated = validatedFollowup(overrides)
  return mintFollowupRecord(validated, {
    executionId: FOLLOWUP_EXECUTION_ID,
    proposedSessionId: FOLLOWUP_PROPOSED_ID,
    nowMs: FOLLOWUP_NOW,
    images: durableImages(validated.images.length),
    files: durableFiles(validated.fileIds.length),
    ...options,
  })
}

function guarded(record, extra = {}) {
  return { expectedStatus: record.status, expectedUpdatedAt: record.updatedAt, ...extra }
}

function rawFollowup(overrides = {}) {
  const validated = validatedFollowup()
  return {
    id: validated.id,
    submissionDigest: validated.submissionDigest,
    executionId: FOLLOWUP_EXECUTION_ID,
    proposedSessionId: FOLLOWUP_PROPOSED_ID,
    status: 'waiting',
    sourceSessionId: validated.sourceSessionId,
    targetWorkspaceId: validated.targetWorkspaceId,
    text: validated.text,
    images: [],
    files: [],
    timeZone: validated.timeZone,
    createdAt: '2026-12-22T10:00:00.000Z',
    updatedAt: '2026-12-22T10:00:00.000Z',
    attempts: 0,
    ...overrides,
  }
}

test('follow-up constants define the isolated domain and limits', () => {
  assert.equal(FOLLOWUP_DOMAIN_NAME, 'dsh_scheduled_message_followups')
  assert.equal(FOLLOWUP_DOMAIN_VERSION, 1)
  assert.equal(FOLLOWUP_TABLE, 'followups')
  assert.deepEqual([...FOLLOWUP_STATUSES], ['waiting', 'firing', 'started', 'failed', 'cancelled'])
  assert.equal(FOLLOWUP_STABILITY_WINDOW_MS, 3000)
  assert.equal(FOLLOWUP_MAX_PENDING, 100)
  assert.equal(FOLLOWUP_HISTORY_MS, 24 * 60 * 60 * 1000)
  assert.equal(FOLLOWUP_RETENTION_MS, 7 * 24 * 60 * 60 * 1000)
  assert.equal(FOLLOWUP_MAX_ERROR_CHARS, 500)
  assert.equal(FOLLOWUP_REQUEST_PREFIX, 'dsm-followup-')
  assert.equal(FOLLOWUP_MAX_FAILURE_CODE_CHARS, 64)
  assert.match(FOLLOWUP_DOMAIN_NAME, /^[a-z][a-z0-9_]*$/)
  assert.notEqual(FOLLOWUP_DOMAIN_NAME, DOMAIN_NAME)
  for (const action of ['claim', 'complete', 'accept', 'markPromptAccepted', 'reconcileSession', 'fail', 'retry', 'cancel', 'dismiss']) {
    assert.equal(FOLLOWUP_ACTIONS.includes(action), true, action)
  }
})

test('follow-up create validation trims identifiers and text and fingerprints the result', () => {
  const payload = followupPayload({
    id: '  AAAAAAAA-1111-4111-8111-111111111111  ',
    sourceSessionId: '  ' + FOLLOWUP_SOURCE_ID + ' ',
    targetWorkspaceId: '  ws-shop  ',
    text: '  Review the checkout changes.  ',
  })
  const before = JSON.stringify(payload)
  const result = validateFollowupCreate(payload, FOLLOWUP_NOW)
  assert.equal(result.ok, true)
  assert.equal(JSON.stringify(payload), before, 'input is not mutated')
  const value = result.value
  assert.deepEqual(Object.keys(value), [
    'id', 'sourceSessionId', 'targetWorkspaceId', 'text', 'images', 'fileIds', 'timeZone', 'submissionDigest',
  ])
  assert.equal(value.id, FOLLOWUP_ID)
  assert.equal(value.sourceSessionId, FOLLOWUP_SOURCE_ID)
  assert.equal(value.targetWorkspaceId, FOLLOWUP_WORKSPACE_ID)
  assert.equal(value.text, 'Review the checkout changes.')
  assert.deepEqual(value.images, [])
  assert.deepEqual(value.fileIds, [])
  assert.equal(value.timeZone, HONG_KONG)
  assert.match(value.submissionDigest, /^[0-9a-f]{64}$/)
  assert.deepEqual(
    validateFollowupCreate(payload, FOLLOWUP_NOW + 86_400_000),
    result,
    'the clock does not change validation or the digest',
  )
})

test('follow-up create validation accepts text or at least one attachment', () => {
  const imageOnly = validateFollowupCreate(followupPayload({
    text: '   ',
    images: [{ ...FOLLOWUP_IMAGE, receiptId: 'must-be-ignored', extra: true }],
  }))
  assert.equal(imageOnly.ok, true)
  assert.deepEqual(imageOnly.value.images, [FOLLOWUP_IMAGE], 'images keep only mediaType, data and name')
  assert.equal(imageOnly.value.text, '')

  const fileOnly = validateFollowupCreate(followupPayload({
    text: undefined,
    fileIds: ['  stage-1  ', 'stage-1', 'stage-2'],
  }))
  assert.equal(fileOnly.ok, true)
  assert.deepEqual(fileOnly.value.fileIds, ['stage-1', 'stage-2'], 'staged ids are trimmed and deduplicated')
  assert.equal(fileOnly.value.text, '')

  const both = validatedFollowup({ text: '  see files ', images: [FOLLOWUP_IMAGE], fileIds: ['stage-1'] })
  assert.equal(both.text, 'see files')
  assert.equal(both.images.length, 1)
  assert.deepEqual(both.fileIds, ['stage-1'])
})

test('follow-up create validation requires concrete ids and a real IANA zone', () => {
  for (const payload of [undefined, null, [], 'text', 5]) {
    const result = validateFollowupCreate(payload)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid-request')
  }
  assert.equal(validateFollowupCreate(followupPayload({ id: undefined })).code, 'invalid-id')
  assert.equal(validateFollowupCreate(followupPayload({ id: 'not-a-uuid' })).code, 'invalid-id')
  assert.equal(validateFollowupCreate(followupPayload({ id: '12345678-1234-1234-1234-12345678901' })).code, 'invalid-id')
  for (const sourceSessionId of [undefined, null, '', '   ', 42]) {
    const result = validateFollowupCreate(followupPayload({ sourceSessionId }))
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid-source-session-id', String(sourceSessionId))
  }
  for (const targetWorkspaceId of [undefined, null, '', '   ', 42]) {
    const result = validateFollowupCreate(followupPayload({ targetWorkspaceId }))
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid-target-workspace-id', String(targetWorkspaceId))
  }
  for (const timeZone of [undefined, null, '', 'Mars/Olympus', 'UTC+8', 8]) {
    const result = validateFollowupCreate(followupPayload({ timeZone }))
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid-time-zone', String(timeZone))
  }
  assert.equal(validateFollowupCreate(followupPayload({ timeZone: 'UTC' })).ok, true)
})

test('follow-up create validation refuses empty, malformed or oversized content', () => {
  for (const payload of [
    followupPayload({ text: '' }),
    followupPayload({ text: '   \n\t' }),
    followupPayload({ text: undefined }),
    followupPayload({ text: '  ', images: [], fileIds: [] }),
  ]) {
    const result = validateFollowupCreate(payload)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'empty')
  }
  assert.equal(validateFollowupCreate(followupPayload({ text: 42 })).code, 'invalid-text')
  assert.equal(validateFollowupCreate(followupPayload({ text: 'a'.repeat(MAX_TEXT_CHARS) })).ok, true)
  assert.equal(validateFollowupCreate(followupPayload({ text: 'a'.repeat(MAX_TEXT_CHARS + 1) })).code, 'text-too-long')

  const tenImages = Array.from({ length: MAX_IMAGES }, () => ({ mediaType: 'image/png', data: 'QUJD' }))
  assert.equal(validateFollowupCreate(followupPayload({ text: '', images: tenImages })).ok, true)
  const eleven = validateFollowupCreate(followupPayload({
    text: '',
    images: [...tenImages, { mediaType: 'image/png', data: 'QUJD' }],
  }))
  assert.equal(eleven.ok, false)
  assert.equal(eleven.code, 'too-many-images')
  const badImages = [
    null, 'not-an-array', [null], [{}], [{ receiptId: 'r1' }], [{ mediaType: 'image/png' }],
    [{ mediaType: '', data: 'QUJD' }], [{ mediaType: 'image/png', data: '' }],
  ]
  for (const images of badImages) {
    const result = validateFollowupCreate(followupPayload({ text: '', images }))
    assert.equal(result.ok, false, JSON.stringify(images))
    assert.equal(result.code, 'invalid-images', JSON.stringify(images))
  }
  const oversized = validateFollowupCreate(followupPayload({
    text: '',
    images: [{ mediaType: 'image/png', data: 'A'.repeat(7_000_000) }],
  }))
  assert.equal(oversized.ok, false)
  assert.equal(oversized.code, 'image-too-large')
})

test('follow-up create validation accepts only staged file id strings', () => {
  const badFileIds = [
    null, 'stage-1', {}, [null], [''], ['   '], [{ receiptId: 'r1' }], [{ attachmentId: 'a1' }],
  ]
  for (const fileIds of badFileIds) {
    const result = validateFollowupCreate(followupPayload({ fileIds }))
    assert.equal(result.ok, false, JSON.stringify(fileIds))
    assert.equal(result.code, 'invalid-file-ids', JSON.stringify(fileIds))
  }
  for (const legacy of [{ fileReceipts: ['receipt-1'] }, { files: [{ receiptId: 'receipt-1' }] }, { fileReceipts: {} }]) {
    const result = validateFollowupCreate(followupPayload(legacy))
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid-file-ids')
  }
  assert.equal(validateFollowupCreate(followupPayload({ fileReceipts: [], files: [] })).ok, true, 'empty legacy arrays are harmless')
})

test('followupDigest is a canonical SHA-256 over the semantic fields', () => {
  const base = validatedFollowup({
    text: 'Review checkout',
    images: [
      { mediaType: 'image/png', data: 'QUJD', name: 'a.png' },
      { mediaType: 'image/jpeg', data: 'REVG' },
    ],
    fileIds: ['stage-2', 'stage-1', 'stage-2'],
  })
  const canonical = JSON.stringify([
    base.sourceSessionId,
    base.targetWorkspaceId,
    base.text,
    [['image/png', 'QUJD', 'a.png'], ['image/jpeg', 'REVG', null]],
    ['stage-1', 'stage-2'],
    base.timeZone,
  ])
  assert.equal(base.submissionDigest, createHash('sha256').update(canonical).digest('hex'))
  assert.equal(followupDigest(base), base.submissionDigest)
  assert.match(followupDigest({}), /^[0-9a-f]{64}$/, 'missing fields hash deterministically instead of throwing')

  const same = validatedFollowup({
    id: 'eeeeeeee-5555-4555-8555-555555555555',
    sourceSessionId: '  ' + FOLLOWUP_SOURCE_ID + '  ',
    targetWorkspaceId: ' ' + FOLLOWUP_WORKSPACE_ID + ' ',
    text: '  Review checkout  ',
    images: [
      { mediaType: 'image/png', data: 'QUJD', name: 'a.png', ignored: 1 },
      { mediaType: 'image/jpeg', data: 'REVG', name: '' },
    ],
    fileIds: [' stage-1 ', 'stage-2'],
    timeZone: HONG_KONG,
  })
  assert.equal(same.submissionDigest, base.submissionDigest, 'id, padding, image extras and file order are non-semantic')
  assert.equal(
    followupDigest({ ...base, id: 'ffffffff-6666-4666-8666-666666666666', submissionDigest: 'x', createdAt: 'later' }),
    base.submissionDigest,
    'the digest ignores its own field, the record key and record metadata',
  )

  const changes = [
    { sourceSessionId: 'other-session' },
    { targetWorkspaceId: 'ws-other' },
    { text: 'Review checkout.' },
    { images: [{ mediaType: 'image/gif', data: 'QUJD', name: 'a.png' }, base.images[1]] },
    { images: [{ mediaType: 'image/png', data: 'QUJE', name: 'a.png' }, base.images[1]] },
    { images: [{ mediaType: 'image/png', data: 'QUJD', name: 'b.png' }, base.images[1]] },
    { images: [{ mediaType: 'image/png', data: 'QUJD' }, base.images[1]] },
    { images: [base.images[1], base.images[0]] },
    { fileIds: ['stage-1'] },
    { fileIds: ['stage-1', 'stage-2', 'stage-3'] },
    { fileIds: ['stage-1', 'stage-3'] },
    { timeZone: 'UTC' },
  ]
  for (const change of changes) {
    const changed = validatedFollowup({
      text: 'Review checkout',
      images: [
        { mediaType: 'image/png', data: 'QUJD', name: 'a.png' },
        { mediaType: 'image/jpeg', data: 'REVG' },
      ],
      fileIds: ['stage-2', 'stage-1', 'stage-2'],
      ...change,
    })
    assert.notEqual(changed.submissionDigest, base.submissionDigest, JSON.stringify(change))
  }
})

test('validateFollowupEdit accepts every edit field and rejects malformed or empty edits', () => {
  const version = '2026-12-22T10:00:00.000Z'
  const base = { id: FOLLOWUP_ID, updatedAt: version }
  const text = validateFollowupEdit({ ...base, text: '  Edited message.  ' })
  assert.equal(text.ok, true)
  assert.equal(text.value.text, 'Edited message.')
  assert.equal(text.value.updatedAt, version)

  const destination = validateFollowupEdit({ ...base, targetWorkspaceId: '  ws-docs  ' })
  assert.equal(destination.value.targetWorkspaceId, 'ws-docs')

  const images = validateFollowupEdit({ ...base, addImages: [FOLLOWUP_IMAGE, { mediaType: 'image/jpeg', data: 'REVG' }] })
  assert.equal(images.ok, true)
  assert.deepEqual(images.value.addImages, [
    { mediaType: 'image/png', data: 'QUJD', name: 'shot.png' },
    { mediaType: 'image/jpeg', data: 'REVG' },
  ])

  const files = validateFollowupEdit({ ...base, addFileIds: [' stage-1 ', 'stage-2', 'stage-1', 'stage-2'] })
  assert.deepEqual(files.value.addFileIds, ['stage-1', 'stage-2'])

  const removed = validateFollowupEdit({ ...base, removeAttachmentIds: [' att-1 ', 'att-2', 'att-1'] })
  assert.deepEqual(removed.value.removeAttachmentIds, ['att-1', 'att-2'])

  const combined = validateFollowupEdit({
    ...base,
    text: 'Changed',
    targetWorkspaceId: 'ws-docs',
    addImages: [FOLLOWUP_IMAGE],
    addFileIds: ['stage-3'],
    removeAttachmentIds: ['att-1'],
  })
  assert.equal(combined.ok, true)
  assert.deepEqual(Object.keys(combined.value), [
    'id', 'updatedAt', 'text', 'targetWorkspaceId', 'addImages', 'addFileIds', 'removeAttachmentIds',
  ])
  assert.equal(JSON.stringify(base), JSON.stringify({ id: FOLLOWUP_ID, updatedAt: version }), 'input is not mutated')

  const cases = [
    [{ ...base, extra: true }, 'invalid-request'],
    [{ id: 'not-a-uuid', updatedAt: version, text: 'x' }, 'invalid-id'],
    [{ id: FOLLOWUP_ID, text: 'x' }, 'invalid-request'],
    [{ id: FOLLOWUP_ID, updatedAt: 'yesterday', text: 'x' }, 'invalid-request'],
    [{ ...base, text: 42 }, 'invalid-text'],
    [{ ...base, text: 'a'.repeat(MAX_TEXT_CHARS + 1) }, 'text-too-long'],
    [{ ...base, targetWorkspaceId: '   ' }, 'invalid-target-workspace-id'],
    [{ ...base, addImages: 'not-an-array' }, 'invalid-images'],
    [{ ...base, addImages: [{ mediaType: 'image/png', data: '' }] }, 'invalid-images'],
    [{ ...base, addImages: Array.from({ length: MAX_IMAGES + 1 }, () => FOLLOWUP_IMAGE) }, 'too-many-images'],
    [{ ...base, addFileIds: 'stage-1' }, 'invalid-files'],
    [{ ...base, addFileIds: ['stage-1', '  '] }, 'invalid-files'],
    [{ ...base, removeAttachmentIds: 'att-1' }, 'invalid-attachment-ids'],
    [{ ...base, removeAttachmentIds: [42] }, 'invalid-attachment-ids'],
    [base, 'nothing-to-update'],
    [{ ...base, addImages: [], addFileIds: [], removeAttachmentIds: [] }, 'nothing-to-update'],
    [null, 'invalid-request'],
  ]
  for (const [payload, code] of cases) {
    const result = validateFollowupEdit(payload)
    assert.equal(result.ok, false, JSON.stringify(payload))
    assert.equal(result.code, code, JSON.stringify(payload))
  }
})

test('mergeFollowupEdit changes only message content/destination/attachments and keeps identity immutable', () => {
  const base = mintedFollowup({ text: 'Original text.', images: [FOLLOWUP_IMAGE], fileIds: ['stage-old'] })
  const edit = validateFollowupEdit({
    id: base.id,
    updatedAt: base.updatedAt,
    text: '  Edited text.  ',
    targetWorkspaceId: ' ws-docs ',
    addImages: [FOLLOWUP_IMAGE, { mediaType: 'image/jpeg', data: 'REVG' }],
    addFileIds: ['stage-new', 'att-file-1'],
    removeAttachmentIds: ['att-image-1'],
  }).value
  const additions = {
    images: [
      { attachmentId: 'att-image-2', mediaType: 'image/png', bytes: 3, name: 'shot.png' },
      { attachmentId: 'att-image-3', mediaType: 'image/jpeg', bytes: 3 },
    ],
    files: [
      { attachmentId: 'stage-new', name: 'new.txt', bytes: 5 },
      { ...base.files[0] },
    ],
  }
  const snapshot = JSON.stringify({ base, edit, additions })
  const result = mergeFollowupEdit(base, edit, additions)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(JSON.stringify({ base, edit, additions }), snapshot, 'inputs are not mutated')
  const merged = result.value
  assert.equal(merged.text, 'Edited text.')
  assert.equal(merged.targetWorkspaceId, 'ws-docs')
  assert.deepEqual(merged.images, additions.images)
  assert.deepEqual(merged.files, [base.files[0], additions.files[0]], 'an already stored file id reuses its ref once')
  for (const key of [
    'id', 'submissionDigest', 'executionId', 'proposedSessionId', 'sourceSessionId',
    'timeZone', 'status', 'createdAt', 'updatedAt', 'attempts',
  ]) {
    assert.equal(merged[key], base[key], key + ' is unchanged')
  }
  for (const key of ['claimedAt', 'newSessionId', 'promptAcceptedAt', 'failureCode', 'error']) {
    assert.equal(Object.hasOwn(merged, key), false, key + ' stays absent')
  }
  assert.deepEqual(parseFollowupRecord(merged), merged)
  assert.equal(merged.submissionDigest, base.submissionDigest, 'create idempotency fingerprint is unchanged')
})

test('mergeFollowupEdit rejects stale versions, empty final content, bad refs and too many images', () => {
  const base = mintedFollowup({ text: 'Original', images: [FOLLOWUP_IMAGE] })
  const version = base.updatedAt
  const stale = mergeFollowupEdit(base, {
    id: base.id,
    updatedAt: '2026-12-22T09:59:59.000Z',
    text: 'Stale',
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'conflict')
  assert.deepEqual(stale.current, base)

  const wrongId = mergeFollowupEdit(base, {
    id: 'ffffffff-6666-4666-8666-666666666666',
    updatedAt: version,
    text: 'Wrong record',
  })
  assert.equal(wrongId.code, 'invalid-id')

  const emptyText = mergeFollowupEdit(mintedFollowup(), { id: base.id, updatedAt: version, text: '   ' })
  assert.equal(emptyText.code, 'empty', 'a text-only record cannot be blanked')
  const removeOnly = mergeFollowupEdit(
    mintedFollowup({ text: '', images: [FOLLOWUP_IMAGE] }),
    { id: base.id, updatedAt: version, removeAttachmentIds: ['att-image-1'] },
  )
  assert.equal(removeOnly.code, 'empty', 'removing the last attachment from an empty message is refused')

  const missingImages = mergeFollowupEdit(base, {
    id: base.id, updatedAt: version, addImages: [FOLLOWUP_IMAGE],
  }, { images: [], files: [] })
  assert.equal(missingImages.code, 'invalid-images')
  const missingFiles = mergeFollowupEdit(base, {
    id: base.id, updatedAt: version, addFileIds: ['stage-new'],
  }, { images: [], files: [] })
  assert.equal(missingFiles.code, 'invalid-files')
  const badImageRef = mergeFollowupEdit(base, {
    id: base.id, updatedAt: version, addImages: [FOLLOWUP_IMAGE],
  }, { images: [{ attachmentId: 'att-new', mediaType: 'image/png', data: 'inline' }], files: [] })
  assert.equal(badImageRef.code, 'invalid-images')

  const tenImages = Array.from({ length: MAX_IMAGES }, () => FOLLOWUP_IMAGE)
  const full = mintedFollowup({ text: 'Full', images: tenImages })
  const tooMany = mergeFollowupEdit(full, {
    id: base.id, updatedAt: version, addImages: [FOLLOWUP_IMAGE],
  }, { images: [{ attachmentId: 'att-image-11', mediaType: 'image/png', bytes: 3 }], files: [] })
  assert.equal(tooMany.code, 'too-many-images')
})

test('mintFollowupRecord builds the initial waiting record without minting ids', () => {
  const validated = validatedFollowup({
    images: [FOLLOWUP_IMAGE, { mediaType: 'image/png', data: 'REVG' }],
    fileIds: ['stage-1', 'stage-2'],
  })
  const images = durableImages(2)
  const files = durableFiles(2)
  const snapshot = JSON.stringify({ validated, images, files })
  const record = mintFollowupRecord(validated, {
    executionId: FOLLOWUP_EXECUTION_ID,
    proposedSessionId: FOLLOWUP_PROPOSED_ID,
    nowMs: FOLLOWUP_NOW,
    images,
    files,
  })
  assert.equal(JSON.stringify({ validated, images, files }), snapshot, 'inputs are not mutated')
  assert.deepEqual(record, {
    id: FOLLOWUP_ID,
    submissionDigest: validated.submissionDigest,
    executionId: FOLLOWUP_EXECUTION_ID,
    proposedSessionId: FOLLOWUP_PROPOSED_ID,
    status: 'waiting',
    sourceSessionId: FOLLOWUP_SOURCE_ID,
    targetWorkspaceId: FOLLOWUP_WORKSPACE_ID,
    text: 'Review the checkout changes.',
    images,
    files,
    timeZone: HONG_KONG,
    createdAt: '2026-12-22T10:00:00.000Z',
    updatedAt: '2026-12-22T10:00:00.000Z',
    attempts: 0,
  })
  assert.deepEqual(parseFollowupRecord(record), record)
  for (const key of ['claimedAt', 'newSessionId', 'promptAcceptedAt', 'failureCode', 'error']) {
    assert.equal(Object.hasOwn(record, key), false, key + ' is absent initially')
  }
  const plain = mintedFollowup()
  assert.deepEqual(plain.images, [])
  assert.deepEqual(plain.files, [])
  assert.equal(plain.id, FOLLOWUP_ID)
})

test('mintFollowupRecord refuses unresolved attachments, mismatched digests and bad ids', () => {
  const validated = validatedFollowup({ images: [FOLLOWUP_IMAGE], fileIds: ['stage-1'] })
  const options = {
    executionId: FOLLOWUP_EXECUTION_ID,
    proposedSessionId: FOLLOWUP_PROPOSED_ID,
    nowMs: FOLLOWUP_NOW,
    images: durableImages(1),
    files: durableFiles(1),
  }
  assert.equal(mintFollowupRecord(validated, options).status, 'waiting')
  assert.equal(
    mintFollowupRecord({ ...validated, submissionDigest: undefined }, options).submissionDigest,
    validated.submissionDigest,
    'a missing digest is recomputed from the normalized fields',
  )
  assert.throws(() => mintFollowupRecord(validated, { ...options, images: [] }), /resolved images/)
  assert.throws(() => mintFollowupRecord(validated, { ...options, files: [] }), /resolved files/)
  assert.throws(() => mintFollowupRecord(validated, { ...options, images: validated.images }), /inline data/)
  assert.throws(() => mintFollowupRecord({ ...validated, submissionDigest: '0'.repeat(64) }, options), /does not match/)
  assert.throws(() => mintFollowupRecord(validated, { ...options, executionId: 'not-a-uuid' }), /executionId/)
  assert.throws(() => mintFollowupRecord(validated, { ...options, proposedSessionId: FOLLOWUP_EXECUTION_ID }), /proposedSessionId/)
  assert.throws(() => mintFollowupRecord(validated, { ...options, nowMs: Number.NaN }), /nowMs/)
  assert.throws(() => mintFollowupRecord(validated, { ...options, files: undefined }), /resolved files/)
  assert.throws(() => mintFollowupRecord(null, options), /validated submission/)
  assert.throws(() => mintFollowupRecord(validated, null), /options/)
})

test('parseFollowupRecord normalizes fields, defaults attempts and drops unknown fields', () => {
  const raw = rawFollowup({
    id: '  AAAAAAAA-1111-4111-8111-111111111111 ',
    executionId: ' BBBBBBBB-2222-4222-8222-222222222222',
    proposedSessionId: 'SESSION-CCCCCCCC-3333-4333-8333-333333333333',
    sourceSessionId: '  src-1 ',
    targetWorkspaceId: ' ws-9 ',
    images: [{ attachmentId: 'att-1', mediaType: 'image/png', bytes: 3, width: 1, height: 1 }],
    files: [{ attachmentId: 'att-2', name: 'log.txt', bytes: 12 }],
    attempts: undefined,
    claimedAt: null,
    extra: 'ignored',
  })
  const record = parseFollowupRecord(raw)
  assert.equal(record.id, FOLLOWUP_ID)
  assert.equal(record.executionId, FOLLOWUP_EXECUTION_ID)
  assert.equal(record.proposedSessionId, FOLLOWUP_PROPOSED_ID)
  assert.equal(record.sourceSessionId, 'src-1')
  assert.equal(record.targetWorkspaceId, 'ws-9')
  assert.equal(record.attempts, 0)
  assert.equal(Object.hasOwn(record, 'claimedAt'), false)
  assert.equal(Object.hasOwn(record, 'extra'), false)
  assert.deepEqual(record.images, [{ attachmentId: 'att-1', mediaType: 'image/png', bytes: 3, width: 1, height: 1 }])
  assert.notEqual(record.images[0], raw.images[0], 'stored refs are copied, not aliased')
  assert.deepEqual(record.files, [{ attachmentId: 'att-2', name: 'log.txt', bytes: 12 }])
  assert.deepEqual(parseFollowupRecord(record), record, 'parse is idempotent')
  const safe = parseFollowupRecordSafe(raw)
  assert.equal(safe.ok, true)
  assert.deepEqual(safe.value, record)
  const invalid = parseFollowupRecordSafe({ ...raw, status: 'pending' })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'invalid-record')
  assert.match(invalid.message, /unknown status/)
  assert.throws(() => parseFollowupRecord(null), /must be an object/)
})

test('parseFollowupRecord rejects malformed identities, timestamps, zones and content', () => {
  const bad = [
    [{ id: 'nope' }, /id must be a UUID/],
    [{ submissionDigest: 'abc' }, /submissionDigest/],
    [{ executionId: 'nope' }, /executionId/],
    [{ proposedSessionId: FOLLOWUP_EXECUTION_ID }, /proposedSessionId/],
    [{ proposedSessionId: 'session-nope' }, /proposedSessionId/],
    [{ status: 'pending' }, /unknown status/],
    [{ status: undefined }, /unknown status/],
    [{ sourceSessionId: '  ' }, /sourceSessionId/],
    [{ targetWorkspaceId: 7 }, /targetWorkspaceId/],
    [{ text: 7 }, /text must be a string/],
    [{ text: 'a'.repeat(MAX_TEXT_CHARS + 1) }, /text is too long/],
    [{ text: '   ', images: [], files: [] }, /text or an attachment/],
    [{ timeZone: 'Mars/Olympus' }, /timeZone/],
    [{ createdAt: 'yesterday' }, /createdAt/],
    [{ updatedAt: 'not a date' }, /updatedAt/],
    [{ createdAt: '2026-12-22T10:00:01.000Z', updatedAt: '2026-12-22T10:00:00.000Z' }, /must not precede/],
    [{ attempts: -1 }, /attempts/],
    [{ attempts: 1.5 }, /attempts/],
    [{ claimedAt: 'nope' }, /claimedAt/],
    [{ newSessionId: '' }, /newSessionId/],
    [{ promptAcceptedAt: 'soon' }, /promptAcceptedAt/],
    [{ error: 9 }, /error/],
    [{ images: 'x' }, /images must be an array/],
    [{ files: ['x'] }, /files entries must be objects/],
    [{ images: [{ receiptId: 'receipt-1' }] }, /upload receipts/],
    [{ images: [{ attachmentId: 'att-1', data: 'QUJD' }] }, /inline data/],
    [{ files: [{ attachmentId: 'att-1', receiptId: 'r' }] }, /upload receipts/],
    [{ files: [{ name: 'missing-id.txt' }] }, /attachmentId/],
    [{ files: [{ attachmentId: 'att-1', bytes: -1 }] }, /bytes/],
  ]
  for (const [overrides, pattern] of bad) {
    assert.throws(() => parseFollowupRecord(rawFollowup(overrides)), pattern, JSON.stringify(overrides))
  }
})

test('parseFollowupRecord enforces status invariants and bounds failure detail', () => {
  const claimedAt = '2026-12-22T10:00:01.000Z'
  const acceptedAt = '2026-12-22T10:00:02.000Z'
  const later = '2026-12-22T10:00:03.000Z'
  assert.equal(parseFollowupRecord(rawFollowup({ status: 'firing', claimedAt, updatedAt: claimedAt, attempts: 1 })).status, 'firing')
  assert.equal(parseFollowupRecord(rawFollowup({ status: 'firing', claimedAt, attempts: 1, newSessionId: 'actual-1' })).newSessionId, 'actual-1')
  const started = parseFollowupRecord(rawFollowup({
    status: 'started', claimedAt, attempts: 1, newSessionId: 'actual-1', promptAcceptedAt: acceptedAt,
  }))
  assert.equal(started.promptAcceptedAt, acceptedAt)
  const preClaimFailed = parseFollowupRecord(rawFollowup({
    status: 'failed', failureCode: 'source-archived', error: 'The source was archived.', updatedAt: later,
  }))
  assert.equal(preClaimFailed.attempts, 0)
  const postClaimFailed = parseFollowupRecord(rawFollowup({
    status: 'failed', claimedAt, attempts: 2, newSessionId: 'actual-1', failureCode: 'prompt-timeout',
  }))
  assert.equal(postClaimFailed.attempts, 2)
  assert.equal(parseFollowupRecord(rawFollowup({ status: 'cancelled', updatedAt: later })).status, 'cancelled')

  const bad = [
    [{ status: 'firing', attempts: 0 }, /firing records need a claim/],
    [{ status: 'firing', claimedAt, attempts: 1, promptAcceptedAt: acceptedAt }, /firing records cannot carry acceptance/],
    [{ status: 'firing', claimedAt, attempts: 1, failureCode: 'x' }, /firing records cannot carry acceptance or failure/],
    [{ status: 'started', claimedAt, attempts: 1, newSessionId: 'actual-1' }, /started records need a claim/],
    [{ status: 'started', claimedAt, attempts: 1, promptAcceptedAt: acceptedAt }, /started records need a claim/],
    [{ status: 'started', claimedAt, attempts: 1, newSessionId: 'actual-1', promptAcceptedAt: acceptedAt, failureCode: 'x' }, /started records cannot carry failure/],
    [{ status: 'failed', claimedAt, attempts: 1 }, /failed records need a failureCode/],
    [{ status: 'failed', failureCode: 'x', promptAcceptedAt: acceptedAt }, /failed records cannot carry prompt acceptance/],
    [{ status: 'failed', failureCode: 'x', attempts: 1 }, /pre-claim failure/],
    [{ status: 'failed', failureCode: 'x', newSessionId: 'actual-1' }, /pre-claim failure/],
    [{ status: 'failed', failureCode: 'x', claimedAt, attempts: 0 }, /post-claim failure needs at least one attempt/],
    [{ status: 'waiting', claimedAt }, /waiting records cannot carry/],
    [{ status: 'waiting', attempts: 1 }, /waiting records cannot have delivery attempts/],
    [{ status: 'waiting', newSessionId: 'actual-1' }, /waiting records cannot carry/],
    [{ status: 'waiting', failureCode: 'x' }, /waiting records cannot carry/],
    [{ status: 'waiting', error: 'x' }, /waiting records cannot carry/],
    [{ status: 'cancelled', attempts: 1, updatedAt: later }, /cancelled records cannot have delivery attempts/],
    [{ status: 'cancelled', claimedAt, updatedAt: later }, /cancelled records cannot carry/],
    [{ status: 'cancelled', failureCode: 'x', updatedAt: later }, /cancelled records cannot carry/],
  ]
  for (const [overrides, pattern] of bad) {
    assert.throws(() => parseFollowupRecord(rawFollowup(overrides)), pattern, JSON.stringify(overrides))
  }

  const longError = 'e'.repeat(1200)
  const bounded = parseFollowupRecord(rawFollowup({
    status: 'failed', failureCode: '  prompt-timeout  ', error: longError,
  }))
  assert.equal(bounded.failureCode, 'prompt-timeout')
  assert.equal(bounded.error.length, FOLLOWUP_MAX_ERROR_CHARS)
  assert.equal(bounded.error.length, 500)
  const longCode = parseFollowupRecord(rawFollowup({ status: 'failed', failureCode: 'x'.repeat(200) })).failureCode
  assert.equal(longCode.length, FOLLOWUP_MAX_FAILURE_CODE_CHARS)
  assert.equal(longCode.length, 64)
  assert.equal(
    parseFollowupRecord(rawFollowup({ status: 'failed', failureCode: 'x', error: longError }), { maxErrorChars: 20 }).error.length,
    20,
  )
  assert.equal(Object.hasOwn(parseFollowupRecord(rawFollowup({ status: 'failed', failureCode: 'x', error: '' })), 'error'), false)
})

test('claim moves waiting to firing only with the expected status and updatedAt', () => {
  const waiting = mintedFollowup()
  const before = structuredClone(waiting)
  const claimed = transitionFollowup(waiting, { ...guarded(waiting), action: 'claim', nowMs: FOLLOWUP_NOW })
  assert.equal(claimed.ok, true)
  assert.deepEqual(waiting, before, 'input record is not mutated')
  const firing = claimed.value
  assert.equal(firing.status, 'firing')
  assert.equal(firing.claimedAt, '2026-12-22T10:00:00.000Z')
  assert.equal(firing.attempts, 1)
  assert.equal(firing.updatedAt, '2026-12-22T10:00:00.001Z', 'updatedAt advances even at the same millisecond')
  assert.deepEqual(parseFollowupRecord(firing), firing)
  for (const key of FOLLOWUP_IMMUTABLE) assert.deepEqual(firing[key], waiting[key], key + ' is immutable')

  const again = transitionFollowup(firing, { ...guarded(firing), action: 'claim', nowMs: FOLLOWUP_NOW + 10 })
  assert.equal(again.ok, false)
  assert.equal(again.code, 'illegal-transition', 'an existing firing row does not win a second claim')
  assert.deepEqual(again.current, firing)

  const stale = transitionFollowup(firing, {
    expectedStatus: 'waiting', expectedUpdatedAt: firing.updatedAt, action: 'claim', nowMs: FOLLOWUP_NOW + 10,
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'conflict')
  assert.deepEqual(stale.current, firing)
  const staleVersion = transitionFollowup(firing, {
    expectedStatus: 'waiting', expectedUpdatedAt: waiting.updatedAt, action: 'claim', nowMs: FOLLOWUP_NOW + 10,
  })
  assert.equal(staleVersion.code, 'conflict')
  assert.equal(staleVersion.current.status, 'firing')

  assert.equal(transitionFollowup(waiting, { action: 'claim', nowMs: FOLLOWUP_NOW }).code, 'illegal-transition')
  assert.equal(transitionFollowup(waiting, { ...guarded(waiting), action: 'claim', nowMs: Number.NaN }).code, 'illegal-transition')
  const invalidRecord = transitionFollowup({ id: 'nope' }, {
    action: 'claim', expectedStatus: 'waiting', expectedUpdatedAt: 'x', nowMs: FOLLOWUP_NOW,
  })
  assert.equal(invalidRecord.ok, false)
  assert.equal(invalidRecord.code, 'illegal-transition')
  assert.equal(transitionFollowup(waiting, { ...guarded(waiting), action: 'teleport', nowMs: FOLLOWUP_NOW }).code, 'illegal-transition')
})

test('delivery records the actual session id while firing and accepts the prompt once', () => {
  const waiting = mintedFollowup()
  const firing = transitionFollowup(waiting, { ...guarded(waiting), action: 'claim', nowMs: FOLLOWUP_NOW }).value
  const reconciled = transitionFollowup(firing, {
    ...guarded(firing), action: 'reconcileSession', newSessionId: '  actual-session-1  ', nowMs: FOLLOWUP_NOW + 5,
  })
  assert.equal(reconciled.ok, true)
  assert.equal(reconciled.value.status, 'firing')
  assert.equal(reconciled.value.newSessionId, 'actual-session-1')
  assert.equal(reconciled.value.claimedAt, firing.claimedAt)
  assert.equal(reconciled.value.attempts, 1)
  assert.equal(reconciled.value.updatedAt, '2026-12-22T10:00:00.005Z')
  const sameAgain = transitionFollowup(reconciled.value, {
    ...guarded(reconciled.value), action: 'reconcileSession', newSessionId: 'actual-session-1', nowMs: FOLLOWUP_NOW - 1000,
  })
  assert.equal(sameAgain.ok, true, 'recording the same id again is idempotent')
  assert.equal(sameAgain.value.newSessionId, 'actual-session-1')
  assert.equal(
    Date.parse(sameAgain.value.updatedAt) > Date.parse(reconciled.value.updatedAt),
    true,
    'updatedAt advances even when the clock moves backwards',
  )
  const changed = transitionFollowup(reconciled.value, {
    ...guarded(reconciled.value), action: 'reconcileSession', newSessionId: 'actual-session-2', nowMs: FOLLOWUP_NOW + 6,
  })
  assert.equal(changed.ok, false)
  assert.equal(changed.code, 'illegal-transition')
  assert.equal(changed.current.newSessionId, 'actual-session-1')
  assert.equal(
    transitionFollowup(firing, { ...guarded(firing), action: 'reconcileSession', newSessionId: '   ', nowMs: FOLLOWUP_NOW + 6 }).code,
    'illegal-transition',
  )
  assert.equal(
    transitionFollowup(firing, { ...guarded(firing), action: 'reconcileSession', nowMs: FOLLOWUP_NOW + 6 }).code,
    'illegal-transition',
  )

  const noSession = transitionFollowup(firing, { ...guarded(firing), action: 'complete', nowMs: FOLLOWUP_NOW + 7 })
  assert.equal(noSession.ok, false)
  assert.equal(noSession.code, 'illegal-transition', 'acceptance needs an actual new session id')
  const completed = transitionFollowup(firing, {
    ...guarded(firing), action: 'complete', newSessionId: 'actual-through-complete', nowMs: FOLLOWUP_NOW + 7,
  })
  assert.equal(completed.ok, true)
  assert.equal(completed.value.status, 'started')
  assert.equal(completed.value.newSessionId, 'actual-through-complete')
  assert.equal(completed.value.promptAcceptedAt, '2026-12-22T10:00:00.007Z')
  assert.equal(completed.value.claimedAt, firing.claimedAt)
  assert.equal(completed.value.attempts, 1)
  for (const key of FOLLOWUP_IMMUTABLE) assert.deepEqual(completed.value[key], waiting[key], key + ' is immutable')

  const accepted = transitionFollowup(reconciled.value, { ...guarded(reconciled.value), action: 'accept', nowMs: FOLLOWUP_NOW + 8 })
  assert.equal(accepted.ok, true)
  assert.equal(accepted.value.status, 'started')
  assert.equal(accepted.value.newSessionId, 'actual-session-1')
  assert.equal(accepted.value.promptAcceptedAt, '2026-12-22T10:00:00.008Z')
  const marked = transitionFollowup(reconciled.value, {
    ...guarded(reconciled.value), action: 'markPromptAccepted', nowMs: FOLLOWUP_NOW + 9,
  })
  assert.equal(marked.ok, true)
  assert.equal(marked.value.status, 'started')
  assert.equal(marked.value.promptAcceptedAt, '2026-12-22T10:00:00.009Z')

  const conflictId = transitionFollowup(reconciled.value, {
    ...guarded(reconciled.value), action: 'complete', newSessionId: 'other-session', nowMs: FOLLOWUP_NOW + 10,
  })
  assert.equal(conflictId.code, 'illegal-transition')
  assert.equal(conflictId.current.newSessionId, 'actual-session-1')
  assert.equal(
    transitionFollowup(completed.value, { ...guarded(completed.value), action: 'complete', nowMs: FOLLOWUP_NOW + 11 }).code,
    'illegal-transition',
  )
  assert.equal(
    transitionFollowup(completed.value, { ...guarded(reconciled.value), action: 'complete', nowMs: FOLLOWUP_NOW + 11 }).code,
    'conflict',
  )
  assert.equal(
    transitionFollowup(waiting, { ...guarded(waiting), action: 'accept', newSessionId: 'actual', nowMs: FOLLOWUP_NOW + 11 }).code,
    'illegal-transition',
  )
})

test('failure is bounded and pre-claim or post-claim retry keeps every identity', () => {
  const waiting = mintedFollowup()
  const failedPre = transitionFollowup(waiting, {
    ...guarded(waiting),
    action: 'fail',
    failureCode: '  source-archived  ',
    error: 'e'.repeat(700),
    recoveryAction: 'retry',
    nowMs: FOLLOWUP_NOW,
  })
  assert.equal(failedPre.ok, true)
  const pre = failedPre.value
  assert.equal(pre.status, 'failed')
  assert.equal(pre.failureCode, 'source-archived')
  assert.equal(pre.error.length, 500)
  assert.equal(pre.attempts, 0)
  for (const key of ['claimedAt', 'newSessionId', 'promptAcceptedAt']) {
    assert.equal(Object.hasOwn(pre, key), false, key + ' is absent on a pre-claim failure')
  }
  for (const key of FOLLOWUP_IMMUTABLE) assert.deepEqual(pre[key], waiting[key], key)

  const illegalFails = [
    { ...guarded(waiting), action: 'fail', failureCode: '   ', nowMs: FOLLOWUP_NOW },
    { ...guarded(waiting), action: 'fail', error: 'no code', nowMs: FOLLOWUP_NOW },
    { ...guarded(waiting), action: 'fail', failureCode: 'x', recoveryAction: 'maybe', nowMs: FOLLOWUP_NOW },
    { ...guarded(waiting), action: 'fail', failureCode: 'x', error: 5, nowMs: FOLLOWUP_NOW },
    { ...guarded(waiting), action: 'fail', failureCode: 'x', newSessionId: 'actual-1', nowMs: FOLLOWUP_NOW },
  ]
  for (const input of illegalFails) {
    const result = transitionFollowup(waiting, input)
    assert.equal(result.ok, false, JSON.stringify(input))
    assert.equal(result.code, 'illegal-transition')
  }
  const retriedPre = transitionFollowup(pre, { ...guarded(pre), action: 'retry', nowMs: FOLLOWUP_NOW + 1000 })
  assert.equal(retriedPre.ok, true)
  const waitingAgain = retriedPre.value
  assert.equal(waitingAgain.status, 'waiting')
  assert.equal(waitingAgain.attempts, 0)
  assert.equal(waitingAgain.updatedAt, '2026-12-22T10:00:01.000Z')
  for (const key of ['claimedAt', 'newSessionId', 'promptAcceptedAt', 'failureCode', 'error']) {
    assert.equal(Object.hasOwn(waitingAgain, key), false, key + ' is cleared by a pre-claim retry')
  }
  for (const key of FOLLOWUP_IMMUTABLE) assert.deepEqual(waitingAgain[key], waiting[key], key)

  const claimed = transitionFollowup(waitingAgain, {
    ...guarded(waitingAgain), action: 'claim', nowMs: FOLLOWUP_NOW + 2000,
  }).value
  const firing = transitionFollowup(claimed, {
    ...guarded(claimed), action: 'reconcileSession', newSessionId: 'actual-9', nowMs: FOLLOWUP_NOW + 3000,
  }).value
  const failedPost = transitionFollowup(firing, {
    ...guarded(firing),
    action: 'fail',
    failureCode: 'attach-expired',
    error: 'Staged files expired.',
    newSessionId: 'actual-9',
    recoveryAction: 'review',
    nowMs: FOLLOWUP_NOW + 4000,
  })
  assert.equal(failedPost.ok, true)
  const post = failedPost.value
  assert.equal(post.status, 'failed')
  assert.equal(post.claimedAt, firing.claimedAt)
  assert.equal(post.attempts, 1)
  assert.equal(post.newSessionId, 'actual-9')
  assert.equal(post.failureCode, 'attach-expired')
  assert.equal(post.error, 'Staged files expired.')
  const changedOnFail = transitionFollowup(firing, {
    ...guarded(firing), action: 'fail', failureCode: 'x', newSessionId: 'other', nowMs: FOLLOWUP_NOW + 4001,
  })
  assert.equal(changedOnFail.code, 'illegal-transition')
  assert.equal(changedOnFail.current.newSessionId, 'actual-9')

  const retriedPost = transitionFollowup(post, { ...guarded(post), action: 'retry', nowMs: FOLLOWUP_NOW + 5000 })
  assert.equal(retriedPost.ok, true)
  const firingAgain = retriedPost.value
  assert.equal(firingAgain.status, 'firing')
  assert.equal(firingAgain.attempts, 2)
  assert.equal(firingAgain.claimedAt, firing.claimedAt)
  assert.equal(firingAgain.newSessionId, 'actual-9')
  for (const key of ['failureCode', 'error', 'promptAcceptedAt']) {
    assert.equal(Object.hasOwn(firingAgain, key), false, key + ' is cleared by a post-claim retry')
  }
  for (const key of FOLLOWUP_IMMUTABLE) assert.deepEqual(firingAgain[key], waiting[key], key)
  assert.equal(followupRequestId(firingAgain), followupRequestId(waiting), 'retry keeps the prompt request id')

  assert.equal(
    transitionFollowup(firingAgain, { ...guarded(firingAgain), action: 'claim', nowMs: FOLLOWUP_NOW + 5001 }).code,
    'illegal-transition',
  )
  const done = transitionFollowup(firingAgain, { ...guarded(firingAgain), action: 'complete', nowMs: FOLLOWUP_NOW + 6000 })
  assert.equal(done.ok, true)
  assert.equal(done.value.status, 'started')
  assert.equal(done.value.newSessionId, 'actual-9')
  assert.equal(done.value.attempts, 2)
  for (const key of FOLLOWUP_IMMUTABLE) assert.deepEqual(done.value[key], waiting[key], key)
  assert.equal(
    transitionFollowup(done.value, { ...guarded(done.value), action: 'retry', nowMs: FOLLOWUP_NOW + 7000 }).code,
    'illegal-transition',
  )
  assert.equal(
    transitionFollowup(waiting, { ...guarded(waiting), action: 'retry', nowMs: FOLLOWUP_NOW + 7000 }).code,
    'illegal-transition',
  )
})

test('cancel and dismiss never touch the source and only act from allowed states', () => {
  const waiting = mintedFollowup()
  const cancelled = transitionFollowup(waiting, { ...guarded(waiting), action: 'cancel', nowMs: FOLLOWUP_NOW })
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.value.status, 'cancelled')
  assert.equal(cancelled.value.updatedAt, '2026-12-22T10:00:00.001Z')
  for (const key of FOLLOWUP_IMMUTABLE) assert.deepEqual(cancelled.value[key], waiting[key], key + ' is unchanged by cancel')
  for (const key of ['claimedAt', 'newSessionId', 'promptAcceptedAt', 'failureCode', 'error']) {
    assert.equal(Object.hasOwn(cancelled.value, key), false, key)
  }
  assert.equal(
    transitionFollowup(cancelled.value, { ...guarded(cancelled.value), action: 'cancel', nowMs: FOLLOWUP_NOW + 10 }).code,
    'illegal-transition',
  )
  const cancelStale = transitionFollowup(cancelled.value, { ...guarded(waiting), action: 'cancel', nowMs: FOLLOWUP_NOW + 10 })
  assert.equal(cancelStale.code, 'conflict')
  assert.equal(cancelStale.current.status, 'cancelled')
  assert.equal(
    transitionFollowup(cancelled.value, { ...guarded(cancelled.value), action: 'claim', nowMs: FOLLOWUP_NOW + 11 }).code,
    'illegal-transition',
  )

  const firing = transitionFollowup(waiting, { ...guarded(waiting), action: 'claim', nowMs: FOLLOWUP_NOW + 1 }).value
  const cancelFiringStale = transitionFollowup(firing, { ...guarded(waiting), action: 'cancel', nowMs: FOLLOWUP_NOW + 2 })
  assert.equal(cancelFiringStale.code, 'conflict')
  assert.equal(cancelFiringStale.current.status, 'firing')
  const cancelFiringCurrent = transitionFollowup(firing, { ...guarded(firing), action: 'cancel', nowMs: FOLLOWUP_NOW + 2 })
  assert.equal(cancelFiringCurrent.code, 'illegal-transition', 'no cancellation after claim')

  const failed = transitionFollowup(waiting, {
    ...guarded(waiting), action: 'fail', failureCode: 'source-archived', nowMs: FOLLOWUP_NOW,
  }).value
  const dismissed = transitionFollowup(failed, { ...guarded(failed), action: 'dismiss', nowMs: FOLLOWUP_NOW + 1 })
  assert.deepEqual(dismissed, { ok: true, value: null, delete: true, id: failed.id })
  const dismissedWithoutClock = transitionFollowup(failed, { ...guarded(failed), action: 'dismiss' })
  assert.deepEqual(dismissedWithoutClock, { ok: true, value: null, delete: true, id: failed.id }, 'dismiss changes no record and needs no clock')
  assert.equal(
    transitionFollowup(waiting, { ...guarded(waiting), action: 'dismiss', nowMs: FOLLOWUP_NOW + 1 }).code,
    'illegal-transition',
  )
  assert.equal(
    transitionFollowup(firing, { ...guarded(firing), action: 'dismiss', nowMs: FOLLOWUP_NOW + 2 }).code,
    'illegal-transition',
  )
  const staleDismiss = transitionFollowup(failed, {
    expectedStatus: 'failed', expectedUpdatedAt: waiting.updatedAt, action: 'dismiss', nowMs: FOLLOWUP_NOW + 2,
  })
  assert.equal(staleDismiss.code, 'conflict')
  assert.deepEqual(staleDismiss.current, failed)
})

test('followupRequestId and followupProposedSessionId use the fixed prefixes', () => {
  const waiting = mintedFollowup()
  assert.equal(followupRequestId(waiting), 'dsm-followup-' + FOLLOWUP_EXECUTION_ID)
  assert.equal(followupRequestId(FOLLOWUP_EXECUTION_ID), FOLLOWUP_REQUEST_PREFIX + FOLLOWUP_EXECUTION_ID)
  assert.equal(followupProposedSessionId('CCCCCCCC-3333-4333-8333-333333333333'), FOLLOWUP_PROPOSED_ID)
  assert.equal(followupProposedSessionId('cccccccc-3333-4333-8333-333333333333'), 'session-cccccccc-3333-4333-8333-333333333333')
  for (const value of [undefined, null, '', '   ', {}, { executionId: '' }, 5]) {
    assert.throws(() => followupRequestId(value), /executionId/)
  }
  for (const value of [undefined, null, '', 'not-a-uuid', FOLLOWUP_PROPOSED_ID]) {
    assert.throws(() => followupProposedSessionId(value), /UUID/)
  }
})

const SOURCE_NOW = 1_800_000_000_000

test('follow-up sources exclude archived, subagent and side origins', () => {
  assert.equal(followupSourceEligible({ sessionId: 'ordinary-1', origin: 'ordinary' }), true)
  assert.equal(followupSourceEligible({ sessionId: 'rewind-1', origin: 'rewind' }), true)
  assert.equal(followupSourceEligible({ sessionId: 'legacy-1' }), true, 'an absent origin is an ordinary legacy session')
  assert.equal(followupSourceEligible({ sessionId: 'subagent-prefixed', origin: 'ordinary' }), true, 'origin, not the id prefix, decides')
  assert.equal(followupSourceEligible({ sessionId: 'child-1', origin: 'subagent' }), false)
  assert.equal(followupSourceEligible({ sessionId: 'side-1', origin: 'side' }), false)
  assert.equal(followupSourceEligible({ sessionId: 'child-2', origin: { kind: 'subagent' } }), false)
  assert.equal(followupSourceEligible({ sessionId: 'side-2', origin: { type: 'side' } }), false)
  assert.equal(followupSourceEligible({ sessionId: 'archived-1', archived: true, origin: 'ordinary' }), false)
  assert.equal(followupSourceEligible({ sessionId: 'archived-rewind', archived: true, origin: 'rewind' }), false)
  assert.equal(followupSourceEligible({ sessionId: 'blank-1', blank: true }), true)
  assert.equal(followupSourceEligible({ sessionId: 'archived-false', archived: false }), true)
  assert.equal(followupSourceEligible({ id: 'row-style-id', origin: 'rewind' }), true)
  for (const bad of [undefined, null, {}, { sessionId: '   ' }, { sessionId: 7 }, [], 'ordinary']) {
    assert.equal(followupSourceEligible(bad), false, JSON.stringify(bad))
  }
})

test('follow-up source titles prefer projections, then title, then the short id', () => {
  assert.equal(followupSourceTitle({
    sessionId: 'aaaaaaaa-1111-4111-8111-111111111111',
    title: 'Plain title',
    projections: { values: { title: '  Projected title  ' } },
  }), 'Projected title')
  assert.equal(followupSourceTitle({ sessionId: 'aaaaaaaa-1111-4111-8111-111111111111', title: '  Plain title  ' }), 'Plain title')
  assert.equal(followupSourceTitle({
    sessionId: 'aaaaaaaa-1111-4111-8111-111111111111', title: '  ', projections: { values: { title: '' } },
  }), 'aaaaaaaa')
  assert.equal(followupSourceTitle({ id: 'bbbbbbbb-2222-4222-8222-222222222222' }), 'bbbbbbbb')
  assert.equal(followupSourceTitle({
    sessionId: 'cccccccc-3333-4333-8333-333333333333', title: 42, projections: { values: { title: ['not', 'text'] } },
  }), 'cccccccc')
  assert.equal(followupSourceTitle({
    sessionId: 'session-cccccccc-3333-4333-8333-333333333333', title: '  ', displayTitle: '  Shown title  ',
  }), 'Shown title', 'a client-side displayTitle is a compatible fallback')
  assert.equal(
    followupSourceTitle({ sessionId: 'session-cccccccc-3333-4333-8333-333333333333' }),
    'cccccccc',
    'a session-<uuid> id falls back to the uuid prefix, not the constant session- prefix',
  )
  assert.equal(followupSourceTitle(null), '')

  const workspace = { id: ' ws-shop ', title: ' Shop ', path: ' C:/work/Shop ' }
  const summary = {
    sessionId: 'aaaaaaaa-1111-4111-8111-111111111111',
    origin: 'ordinary',
    updatedAt: SOURCE_NOW,
    blank: false,
    projections: { values: { title: 'Fix checkout tests' } },
  }
  assert.deepEqual(followupSourceRow(summary, workspace), {
    id: 'aaaaaaaa-1111-4111-8111-111111111111',
    title: 'Fix checkout tests',
    shortId: 'aaaaaaaa',
    workspaceId: 'ws-shop',
    workspaceTitle: 'Shop',
    workspacePath: 'C:/work/Shop',
    updatedAt: SOURCE_NOW,
    blank: false,
  })
  assert.deepEqual(followupSourceRow({ sessionId: 'bbbbbbbb-2222-4222-8222-222222222222', blank: true, updatedAt: 'soon' }, undefined), {
    id: 'bbbbbbbb-2222-4222-8222-222222222222',
    title: 'bbbbbbbb',
    shortId: 'bbbbbbbb',
    updatedAt: null,
    blank: true,
  })
  assert.equal(followupSourceRow({ sessionId: 'child-1', origin: 'subagent' }, workspace), null)
  assert.equal(followupSourceRow({ sessionId: 'archived-1', archived: true }, workspace), null)
  assert.deepEqual(followupSourceRow({ sessionId: 'ungrouped-1' }, { title: '', path: '   ' }), {
    id: 'ungrouped-1', title: 'ungroupe', shortId: 'ungroupe', updatedAt: null, blank: false,
  })
})

test('followupRecentSources sorts by updatedAt, omits blanks and takes at most five', () => {
  const row = (id, updatedAt, extra = {}) => ({ id, title: 'Title ' + id, shortId: id.slice(0, 8), updatedAt, blank: false, ...extra })
  const rows = [
    row('id-1', 100), row('id-2', 500), row('id-3', 300), row('blank-6', 900, { blank: true }),
    row('id-4', 200), row('id-0', 100), row('id-5', 400), row('id-7', null), row('id-8', 500),
    row('archived', 999, { archived: true }), row('side', 998, { origin: 'side' }),
  ]
  const before = JSON.stringify(rows)
  const top = followupRecentSources(rows)
  assert.deepEqual(top.map(entry => entry.id), ['id-2', 'id-8', 'id-5', 'id-3', 'id-4'], 'newest first, ties by id, blanks and ineligible rows omitted')
  assert.equal(JSON.stringify(rows), before, 'input array and row order are untouched')
  assert.deepEqual(followupRecentSources(rows, 2).map(entry => entry.id), ['id-2', 'id-8'])
  assert.deepEqual(followupRecentSources(rows, 0), [])
  assert.deepEqual(
    followupRecentSources(rows, 20).map(entry => entry.id),
    ['id-2', 'id-8', 'id-5', 'id-3', 'id-4', 'id-0', 'id-1', 'id-7'],
  )
  assert.deepEqual(followupRecentSources('nope'), [])
  assert.deepEqual(followupRecentSources([null, {}, { id: 'no-time' }]).map(entry => entry.id), ['no-time'])
})

test('followupSearchSources searches every eligible row case-insensitively', () => {
  const rows = [
    {
      id: 'aaaaaaaa-1111-4111-8111-111111111111', title: 'Fix Checkout tests', shortId: 'aaaaaaaa',
      workspaceId: 'ws-shop', workspaceTitle: 'Shop', workspacePath: 'C:/work/Shop', updatedAt: 5, blank: false,
    },
    {
      id: 'bbbbbbbb-2222-4222-8222-222222222222', title: 'Review release notes', shortId: 'bbbbbbbb',
      workspaceId: 'ws-docs', workspaceTitle: 'Docs', workspacePath: 'C:/work/Docs', updatedAt: 4, blank: false,
    },
    {
      id: 'cccccccc-3333-4333-8333-333333333333', title: 'cccccccc', shortId: 'cccccccc',
      workspaceId: 'ws-shop', workspaceTitle: 'Shop', workspacePath: 'C:/work/Shop', updatedAt: 3, blank: true,
    },
    {
      id: 'dddddddd-4444-4444-8444-444444444444', title: 'Hidden child', shortId: 'dddddddd',
      workspaceId: 'ws-shop', workspaceTitle: 'Shop', updatedAt: 9, blank: false, origin: 'subagent',
    },
    {
      id: 'eeeeeeee-5555-4555-8555-555555555555', title: 'Archive me', shortId: 'eeeeeeee',
      updatedAt: 9, blank: false, archived: true,
    },
  ]
  const before = JSON.stringify(rows)
  const ids = query => followupSearchSources(rows, query).map(row => row.id)
  assert.deepEqual(ids('  CHECKOUT '), ['aaaaaaaa-1111-4111-8111-111111111111'])
  assert.deepEqual(
    ids('shop'),
    ['aaaaaaaa-1111-4111-8111-111111111111', 'cccccccc-3333-4333-8333-333333333333'],
    'workspace name, id and path match; blanks are searched; excluded rows never match',
  )
  assert.deepEqual(ids('WS-DOCS'), ['bbbbbbbb-2222-4222-8222-222222222222'])
  assert.deepEqual(ids('C:/WORK/DOCS'), ['bbbbbbbb-2222-4222-8222-222222222222'])
  assert.deepEqual(ids('CCCCCCCC'), ['cccccccc-3333-4333-8333-333333333333'])
  assert.deepEqual(ids('hidden child'), [])
  assert.deepEqual(ids('archive me'), [])
  assert.deepEqual(ids('no such source'), [])
  assert.deepEqual(ids('   '), [
    'aaaaaaaa-1111-4111-8111-111111111111', 'bbbbbbbb-2222-4222-8222-222222222222', 'cccccccc-3333-4333-8333-333333333333',
  ])
  assert.equal(followupSearchSources(rows, undefined).length, 3)
  assert.equal(JSON.stringify(rows), before)
  assert.deepEqual(followupSearchSources(null, 'x'), [])
})

test('followupTitleNeedsId flags missing and duplicate titles', () => {
  const row = (id, title, extra = {}) => ({ id, title, shortId: followupShortId(id), updatedAt: 1, blank: false, ...extra })
  const unique = [row('aaaaaaaa-1', 'Alpha'), row('bbbbbbbb-2', 'Beta')]
  assert.equal(followupTitleNeedsId(unique, unique[0]), false)
  const duplicate = [...unique, row('cccccccc-3', '  alpha  ')]
  assert.equal(followupTitleNeedsId(duplicate, duplicate[0]), true, 'case-insensitive trimmed duplicates need the short id')
  assert.equal(followupTitleNeedsId(duplicate, duplicate[2]), true)
  assert.equal(followupTitleNeedsId(duplicate, duplicate[1]), false)
  assert.equal(followupTitleNeedsId([row('aaaaaaaa-1', ''), ...unique], row('aaaaaaaa-1', '')), true, 'a missing title needs the short id')
  assert.equal(followupTitleNeedsId([], row('aaaaaaaa-1', 'aaaaaaaa')), true, 'the short-id fallback title is not a real title')
  assert.equal(followupTitleNeedsId([], row('aaaaaaaa-1', 'AAAAAAAA')), true, 'the short-id fallback check ignores case')
  assert.equal(followupTitleNeedsId([row('aaaaaaaa-1', 'Alpha')], row('aaaaaaaa-1', 'Alpha')), false, 'the same id is not its own duplicate')
  assert.equal(
    followupTitleNeedsId([...unique, row('dddddddd-4', 'Alpha', { origin: 'subagent' })], unique[0]),
    false,
    'ineligible rows do not create ambiguity',
  )
  assert.equal(followupTitleNeedsId(duplicate, null), false)
  assert.equal(followupTitleNeedsId(duplicate, { title: 'No id' }), false)
})

test('followupShortId and followupWorkspaceLabel disambiguate labels', () => {
  assert.equal(followupShortId('aaaaaaaa-1111-4111-8111-111111111111'), 'aaaaaaaa')
  assert.equal(followupShortId('session-cccccccc-3333-4333-8333-333333333333'), 'cccccccc')
  assert.equal(followupShortId('SESSION-CCCCCCCC-3333-4333-8333-333333333333'), 'CCCCCCCC')
  assert.equal(followupShortId('  short-id  '), 'short-id')
  assert.equal(followupShortId('abc'), 'abc')
  assert.equal(followupShortId(undefined), '')
  assert.equal(followupShortId(123), '')
  const workspaces = [
    { id: 'ws-1', title: 'Shop', path: 'C:/work/a/Shop' },
    { id: 'ws-2', title: 'Shop', path: 'C:/work/b/Shop' },
    { id: 'ws-3', title: 'Docs', path: 'C:/work/Docs' },
    { id: 'ws-4', title: '', path: 'C:/work/plain' },
    { id: 'ws-5', title: '', path: '' },
  ]
  assert.equal(followupWorkspaceLabel(workspaces[0], workspaces), 'Shop · C:/work/a/Shop')
  assert.equal(followupWorkspaceLabel(workspaces[1], workspaces), 'Shop · C:/work/b/Shop')
  assert.equal(followupWorkspaceLabel(workspaces[2], workspaces), 'Docs')
  assert.equal(followupWorkspaceLabel(workspaces[3], workspaces), 'C:/work/plain')
  assert.equal(followupWorkspaceLabel(workspaces[4], workspaces), 'ws-5')
  assert.equal(followupWorkspaceLabel({ id: 'ws-6', title: 'Shop' }, workspaces), 'Shop', 'a namesake without a path stays compact')
  assert.equal(followupWorkspaceLabel(null, workspaces), '')
})

test('pending, recent-history and clearable predicates follow the documented windows', () => {
  for (const status of ['waiting', 'firing']) assert.equal(isFollowupPending(status), true, status)
  for (const status of ['started', 'failed', 'cancelled', 'pending', '', undefined, null]) {
    assert.equal(isFollowupPending(status), false, String(status))
  }
  assert.equal(isFollowupPending({ status: 'waiting' }), true)
  assert.equal(isFollowupPending({ status: 'started' }), false)

  const now = Date.parse('2026-12-22T12:00:00.000Z')
  const HOUR = 60 * 60 * 1000
  const iso = (ageMs) => new Date(now - ageMs).toISOString()
  const started = (ageMs, overrides = {}) => ({
    id: 'started-' + ageMs, status: 'started', promptAcceptedAt: iso(ageMs), updatedAt: iso(ageMs), createdAt: iso(ageMs), ...overrides,
  })
  const cancelled = (ageMs, overrides = {}) => ({
    id: 'cancelled-' + ageMs, status: 'cancelled', updatedAt: iso(ageMs), createdAt: iso(ageMs), ...overrides,
  })
  const failed = (ageMs) => ({ id: 'failed-' + ageMs, status: 'failed', updatedAt: iso(ageMs), createdAt: iso(ageMs) })
  const waiting = (ageMs) => ({ id: 'waiting-' + ageMs, status: 'waiting', updatedAt: iso(ageMs), createdAt: iso(ageMs) })

  assert.equal(isFollowupHistoryEligible(started(2 * HOUR), now), true)
  assert.equal(isFollowupHistoryEligible(started(FOLLOWUP_HISTORY_MS), now), true, 'the 24 h boundary is inclusive')
  assert.equal(isFollowupHistoryEligible(started(FOLLOWUP_HISTORY_MS + 1), now), false)
  assert.equal(isFollowupHistoryEligible(cancelled(3 * HOUR), now), true)
  assert.equal(isFollowupHistoryEligible(cancelled(FOLLOWUP_HISTORY_MS + 1), now), false)
  assert.equal(
    isFollowupHistoryEligible({ id: 'accepted', status: 'started', promptAcceptedAt: iso(HOUR), updatedAt: iso(30 * 24 * HOUR) }, now),
    true,
    'started ages from promptAcceptedAt',
  )
  assert.equal(isFollowupHistoryEligible(failed(HOUR), now), false)
  assert.equal(isFollowupHistoryEligible(waiting(HOUR), now), false)
  assert.equal(isFollowupHistoryEligible({ id: 'firing', status: 'firing', updatedAt: iso(HOUR) }, now), false)
  assert.equal(isFollowupHistoryEligible(started(HOUR), Number.NaN), false)
  assert.equal(isFollowupHistoryEligible(null, now), false)

  const DAY = 24 * HOUR
  const records = [
    started(2 * DAY), cancelled(3 * DAY), started(8 * DAY), cancelled(8 * DAY), failed(8 * DAY), waiting(8 * DAY),
    { id: 'firing-old', status: 'firing', updatedAt: iso(8 * DAY), createdAt: iso(8 * DAY) },
    started(FOLLOWUP_RETENTION_MS), cancelled(FOLLOWUP_RETENTION_MS + 1),
    { id: 'broken', status: 'cancelled', updatedAt: 'not-a-date' }, null,
  ]
  assert.deepEqual(followupClearable(records, now), [
    'started-' + 2 * DAY, 'cancelled-' + 3 * DAY, 'started-' + FOLLOWUP_RETENTION_MS,
  ])
  assert.deepEqual(followupClearable(records, Number.NaN), [])
  assert.deepEqual(followupClearable(null, now), [])
  assert.deepEqual(followupPruneTargets(records, now), [
    'started-' + 8 * DAY, 'cancelled-' + 8 * DAY, 'cancelled-' + (FOLLOWUP_RETENTION_MS + 1),
  ])
  assert.deepEqual(followupPruneTargets(records, Number.NaN), [])
  assert.deepEqual(followupPruneTargets(null, now), [])
  assert.equal(isFollowupClearable(started(FOLLOWUP_RETENTION_MS), now), true)
  assert.equal(isFollowupClearable(started(FOLLOWUP_RETENTION_MS + 1), now), false)
})

test('followupAttachmentSummary counts images and files for the preview', () => {
  assert.deepEqual(followupAttachmentSummary({ images: [], files: [] }), { count: 0, imageCount: 0, fileCount: 0, labelKind: 'none' })
  assert.deepEqual(followupAttachmentSummary({ images: [{}, {}], files: [] }), { count: 2, imageCount: 2, fileCount: 0, labelKind: 'images' })
  assert.deepEqual(followupAttachmentSummary({ files: [{}] }), { count: 1, imageCount: 0, fileCount: 1, labelKind: 'files' })
  assert.deepEqual(followupAttachmentSummary({ images: [{}], files: [{}, {}, {}] }), { count: 4, imageCount: 1, fileCount: 3, labelKind: 'mixed' })
  assert.deepEqual(followupAttachmentSummary(null), { count: 0, imageCount: 0, fileCount: 0, labelKind: 'none' })
  assert.deepEqual(
    followupAttachmentSummary(mintedFollowup({ images: [FOLLOWUP_IMAGE], fileIds: ['stage-1', 'stage-2'] })),
    { count: 3, imageCount: 1, fileCount: 2, labelKind: 'mixed' },
  )
})

test('timerOf resolves the legacy timer, the Context mixin and the effect fallback', () => {
  let fired = 0
  const legacy = { timeout: (callback, delay) => { fired += delay; return () => { fired -= delay } } }
  assert.equal(timerOf({ timer: legacy }), legacy)

  let mixinArgs
  const mixed = {
    timeout(callback, delay) {
      mixinArgs = [callback, delay]
      return () => { mixinArgs = undefined }
    },
  }
  const fromMixin = timerOf(mixed)
  const callback = () => {}
  const cancel = fromMixin.timeout(callback, 250)
  assert.deepEqual(mixinArgs, [callback, 250])
  cancel()
  assert.equal(mixinArgs, undefined)

  // Cordis 4.3 throws on undeclared service reads; a fiber-bound setTimeout works.
  const cordisLike = {
    get timer() {
      throw new Error('cannot get property "timer" without inject')
    },
    effect(run) { return run() },
  }
  let invoked = 0
  const fromEffect = timerOf(cordisLike)
  const cancelEffect = fromEffect.timeout(() => { invoked += 1 }, 0)
  assert.equal(typeof cancelEffect, 'function')
  cancelEffect()
})

test('timerOf fallback fires once and cleans up with the context effect', () => {
  let cleanup
  let cleanupCalls = 0
  const ctx = {
    effect(run) {
      cleanup = run()
      return () => { cleanupCalls += 1; cleanup() }
    },
  }
  let invoked = 0
  const cancel = timerOf(ctx).timeout(() => { invoked += 1 }, 5)
  assert.equal(typeof cancel, 'function')
  cancel()
  assert.equal(cleanupCalls, 1)
  assert.equal(invoked, 0)
})
