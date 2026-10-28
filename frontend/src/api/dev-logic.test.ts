import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IngestEvent, TestRow } from './dev-types'
import { applyIngestEvent, bucketLabel, formatAgo, formatDateTime, markInterrupted, newRunRecord, parseLog, perHour, rawLogPath, summarizeRun, targetLine } from './dev-logic'

const ev = (type: IngestEvent['type'], data: unknown, seq = 0) => ({ v: 1, session_id: 's', seq, type, data }) as IngestEvent

describe('summarizeRun', () => {
  it('computes hit rate and averages', () => {
    const rows = [
      { question_id: 'a', hit: true, score: 0.8, ms: 1000, answer: '', retrieved: [] },
      { question_id: 'b', hit: false, score: 0.4, ms: 3000, answer: '', retrieved: [] },
    ] satisfies TestRow[]
    expect(summarizeRun(rows)).toEqual({ total: 2, hits: 1, hit_rate: 0.5, avg_score: 0.6000000000000001, avg_ms: 2000 })
  })
  it('handles an empty run', () => {
    expect(summarizeRun([]).hit_rate).toBe(0)
  })
})

describe('applyIngestEvent', () => {
  const base = newRunRecord('r1', '2026-01-01T00:00:00.000Z', ['a.json'])
  it('updates a stage', () => {
    const r = applyIngestEvent(base, ev('ingest_progress', { file: 'a.json', stage: 'loading', status: 'running', done: 0, total: 0, message: '' }))
    expect(r.files[0].stages.loading.status).toBe('running')
    expect(r.files[0].stages.received.status).toBe('waiting')
  })
  it('records an error on the failed stage and clears it after a good retry', () => {
    let r = applyIngestEvent(base, ev('ingest_progress', { file: 'a.json', stage: 'saving', status: 'failed', done: 0, total: 0, message: 'disk full' }))
    r = applyIngestEvent(r, ev('ingest_error', { file: 'a.json', code: 'disk_full', message: 'disk full' }))
    expect(r.files[0].error).toEqual({ code: 'disk_full', message: 'disk full', stage: 'saving' })
    r = applyIngestEvent(r, ev('ingest_progress', { file: 'a.json', stage: 'saving', status: 'done', done: 1, total: 1, message: '' }))
    expect(r.files[0].error).toBeUndefined()
  })
  it('stores the summary on done and adds unknown files', () => {
    let r = applyIngestEvent(base, ev('ingest_progress', { file: 'b.pdf', stage: 'received', status: 'done', done: 0, total: 0, message: '' }))
    expect(r.files).toHaveLength(2)
    r = applyIngestEvent(r, ev('ingest_done', { files: 2, chunks: 10, failed: 0 }), '2026-01-01T00:01:00.000Z')
    expect(r.summary).toEqual({ files: 2, chunks: 10, failed: 0 })
    expect(r.finished_at).toBe('2026-01-01T00:01:00.000Z')
  })
})

describe('markInterrupted', () => {
  it('turns running stages into a failed one with an error', () => {
    const r = applyIngestEvent(newRunRecord('r', 't', ['a']), ev('ingest_progress', { file: 'a', stage: 'embedding', status: 'running', done: 3, total: 9, message: '' }))
    const m = markInterrupted(r)
    expect(m.files[0].stages.embedding.status).toBe('failed')
    expect(m.files[0].error?.code).toBe('interrupted')
  })
  it('leaves a finished run alone', () => {
    const r = newRunRecord('r', 't', ['a'])
    expect(markInterrupted(r)).toBe(r)
  })
})

describe('logs', () => {
  const text = [
    '2026-10-20T08:10:00.000Z INFO  [api] POST /chat 200 1200ms',
    'garbage line',
    '2026-10-20T08:40:00.000Z ERROR [api] upstream failed code=upstream_502',
    '2026-10-19T10:55:00.000Z WARN  [api] slow request',
  ].join('\n')
  it('parses lines with their numbers', () => {
    const e = parseLog(text)
    expect(e.map((x) => x.line)).toEqual([1, 3, 4])
    expect(e[1]).toMatchObject({ level: 'ERROR', area: 'api' })
  })
  it('buckets per hour over 24 hours', () => {
    const b = perHour(parseLog(text), '2026-10-20T09:30:00.000Z')
    expect(b).toHaveLength(24)
    expect(b[23].label).toBe('09:00')
    expect(b[22]).toMatchObject({ info: 1, error: 1 })
    expect(b[0]).toMatchObject({ warn: 1 })
    expect(b.reduce((a, x) => a + x.info + x.warn + x.error, 0)).toBe(3)
  })
  it('builds raw log paths and finds target lines', () => {
    expect(rawLogPath({ area: 'ingest' })).toBe('/dev/logs/raw/ingest')
    expect(rawLogPath({ area: 'api', line: 3, from: '2026-10-20T08:00:00Z' })).toBe('/dev/logs/raw/api?line=3&from=2026-10-20T08%3A00%3A00Z')
    const e = parseLog(text)
    expect(targetLine(e, { line: 7 })).toBe(7)
    expect(targetLine(e, { from: '2026-10-20T08:30:00Z' })).toBe(3)
    expect(targetLine(e, {})).toBeUndefined()
  })
})

describe('time formatting', () => {
  const now = new Date('2026-10-20T09:00:00Z')
  it('formats ago relative to a given now', () => {
    expect(formatAgo('2026-10-20T08:59:30Z', now)).toBe('just now')
    expect(formatAgo('2026-10-20T08:00:00Z', now)).toBe('60 min ago')
    expect(formatAgo('2026-10-20T03:00:00Z', now)).toBe('6 h ago')
    expect(formatAgo('2026-10-11T09:00:00Z', now)).toBe('9 d ago')
  })
  it('defaults to the real clock, not the mock clock', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-28T20:00:00Z'))
    expect(formatAgo('2026-10-26T13:54:00Z')).toBe('2 d ago')
    expect(formatAgo('2026-10-28T16:50:00Z')).toBe('3 h ago')
  })
  it('labels hour buckets in the viewer\'s zone and day buckets by UTC date', () => {
    const tz = process.env.TZ
    try {
      process.env.TZ = 'UTC'
      expect(bucketLabel('2026-10-28T16:00:00Z', 'hour')).toBe('16:00')
      expect(bucketLabel('2026-10-22T00:00:00Z', 'day')).toBe('10-22')
      process.env.TZ = 'Europe/Berlin'
      expect(bucketLabel('2026-10-28T16:00:00Z', 'hour')).toBe('17:00')
      expect(bucketLabel('2026-10-22T23:00:00Z', 'day')).toBe('10-22')
      process.env.TZ = 'America/New_York'
      expect(bucketLabel('2026-10-28T00:00:00Z', 'day')).toBe('10-28')
    } finally {
      process.env.TZ = tz
    }
  })
  it('formats dates in the viewer\'s local time zone', () => {
    const tz = process.env.TZ
    try {
      process.env.TZ = 'UTC'
      expect(formatDateTime('2026-10-20T09:05:00Z')).toBe('20 Oct 09:05')
      process.env.TZ = 'Asia/Tokyo'
      expect(formatDateTime('2026-10-20T09:05:00Z')).toBe('20 Oct 18:05')
      process.env.TZ = 'America/Los_Angeles'
      expect(formatDateTime('2026-10-20T03:05:00Z')).toBe('19 Oct 20:05')
    } finally {
      process.env.TZ = tz
    }
  })
})

afterEach(() => { vi.useRealTimers() })
