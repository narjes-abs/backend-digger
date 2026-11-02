import { afterEach, describe, expect, it, vi } from 'vitest'
import { DedupeJobError, failedErrorUrl, feedFileHref, feedMock, getActiveDedupeJob, getDedupeJob, getJob, getMockFile, mockFolderName, openMockFolder, parseSse, previewFolderRemoval, rawFileUrl, removeFolder, startDedupeJob, streamRunEvents, uploadFiles } from './ingest-api'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('upload call', () => {
  it('sends the custom header that makes the browser preflight a cross-site upload', async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ run_id: 'r1', files: ['a.md'] }), { status: 202 }))
    vi.stubGlobal('fetch', f)
    await uploadFiles([new File(['x'], 'a.md')], true)
    const [url, init] = f.mock.calls[0]
    expect(String(url)).toMatch(/\/ingest\/upload\?slow=true$/)
    expect(init.method).toBe('POST')
    expect(init.headers['X-Requested-With']).toBe('backend-digger')
    expect(init.headers['Content-Type']).toBeUndefined() // the browser sets the multipart boundary itself
  })
})

describe('mock feed calls', () => {
  it('POSTs the buggy chance', async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ folder: 'data/mock/x', prompt: 'p', files: [], expected: 'EXPECTED.txt' }), { status: 200 }))
    vi.stubGlobal('fetch', f)
    await feedMock(40)
    const [url, init] = f.mock.calls[0]
    expect(String(url)).toMatch(/\/ingest\/mock$/)
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"buggy_chance":40}')
  })
  it('fetches a file by the last folder segment', async () => {
    const f = vi.fn().mockResolvedValue(new Response('hello', { status: 200 }))
    vi.stubGlobal('fetch', f)
    const file = await getMockFile('data/mock/20261025-101500', 'a b.md')
    expect(String(f.mock.calls[0][0])).toMatch(/\/ingest\/mock\/file\?folder=20261025-101500&name=a%20b\.md$/)
    expect(file.name).toBe('a b.md')
    expect(await file.text()).toBe('hello')
  })
  it('asks the backend to open the folder by its stamp', async () => {
    const f = vi.fn().mockResolvedValue(new Response('{"opened":true}', { status: 200 }))
    vi.stubGlobal('fetch', f)
    expect(await openMockFolder('data/mock/20261025-101500')).toEqual({ opened: true })
    const [url, init] = f.mock.calls[0]
    expect(String(url)).toMatch(/\/ingest\/mock\/open$/)
    expect(init.body).toBe('{"folder":"20261025-101500"}')
  })
  it('throws on a failed download', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 404 })))
    await expect(getMockFile('data/mock/x', 'a.md')).rejects.toThrow('HTTP 404')
  })
})

describe('mock folder name', () => {
  it('takes the last path segment', () => {
    expect(mockFolderName('data/mock/20261025-101500')).toBe('20261025-101500')
    expect(mockFolderName('data/mock/20261025-101500/')).toBe('20261025-101500')
  })
})

describe('parseSse', () => {
  const ev = (seq: number) => JSON.stringify({ v: 1, session_id: 'r', seq, type: 'ingest_done', data: { files: 1, chunks: 2, failed: 0 } })
  it('returns complete events and keeps the unfinished rest', () => {
    const { events, rest } = parseSse(`data: ${ev(0)}\n\n: keep-alive\n\ndata: ${ev(1)}\n\ndata: {"v":1,"ty`)
    expect(events.map((e) => e.seq)).toEqual([0, 1])
    expect(rest).toBe('data: {"v":1,"ty')
  })
  it('works across chunk boundaries and CRLF, and skips broken json', () => {
    let buf = `data: ${ev(0)}\r\n`
    expect(parseSse(buf).events).toHaveLength(0)
    buf += `\r\ndata: not json\r\n\r\n`
    const out = parseSse(buf)
    expect(out.events.map((e) => e.seq)).toEqual([0])
    expect(out.rest).toBe('')
  })
})

describe('streamRunEvents', () => {
  const sse = (...seqs: number[]) => seqs.map((seq) => `data: ${JSON.stringify({ v: 1, session_id: 'r', seq, type: seq === 1 ? 'ingest_done' : 'ingest_progress', data: {} })}\n\n`).join('')
  it('yields events until ingest_done', async () => {
    const f = vi.fn().mockResolvedValue(new Response(sse(0, 1, 2), { status: 200 }))
    vi.stubGlobal('fetch', f)
    const seen: number[] = []
    for await (const e of streamRunEvents('run 1')) seen.push(e.seq)
    expect(seen).toEqual([0, 1])
    expect(String(f.mock.calls[0][0])).toMatch(/\/ingest\/runs\/run%201\/events$/)
  })
  it('throws connection lost when a running run closes without ingest_done, but not for a finished replay', async () => {
    const runs = (status: string) => new Response(JSON.stringify([{ run_id: 'r', started_at: 'x', status }]), { status: 200 })
    const stub = (status: string) => vi.fn((url: string) => Promise.resolve(String(url).endsWith('/ingest/runs') ? runs(status) : new Response(sse(0), { status: 200 })))
    vi.stubGlobal('fetch', stub('running'))
    await expect((async () => { for await (const e of streamRunEvents('r')) void e })()).rejects.toThrow('Connection lost')
    vi.stubGlobal('fetch', stub('failed'))
    await expect((async () => { for await (const e of streamRunEvents('r')) void e })()).resolves.toBeUndefined()
  })
  it('says so when the run is unknown or the backend is down', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 404 })))
    await expect(streamRunEvents('x').next()).rejects.toThrow('The run was not found.')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('failed')))
    await expect(streamRunEvents('x').next()).rejects.toThrow('The backend is not reachable.')
  })
})

describe('file links', () => {
  it('builds the original-file url with encoding', () => {
    expect(rawFileUrl('http://api.test', 'data/raw/my file #1.pdf')).toBe('http://api.test/ingest/raw/file?path=data%2Fraw%2Fmy%20file%20%231.pdf')
  })
  it('trims trailing slashes of the base', () => {
    expect(rawFileUrl('http://api.test//', 'a.pdf')).toBe('http://api.test/ingest/raw/file?path=a.pdf')
  })
  it('points the failed copy at error.json inside the folder', () => {
    expect(failedErrorUrl('http://api.test/', 'data/failed/run 1#/a.pdf')).toBe('http://api.test/ingest/failed/file?path=data%2Ffailed%2Frun%201%23%2Fa.pdf%2Ferror.json')
  })
  it('does not double the slash when the folder ends with one', () => {
    expect(failedErrorUrl('http://api.test', 'data/failed/x/')).toBe('http://api.test/ingest/failed/file?path=data%2Ffailed%2Fx%2Ferror.json')
  })
})

describe('feedFileHref', () => {
  it('links to the backend in real mode and gives nothing in mock mode', () => {
    vi.stubEnv('VITE_DEV_API_MODE', 'real')
    expect(feedFileHref('original', 'a b.pdf')).toMatch(/\/ingest\/raw\/file\?path=a%20b\.pdf$/)
    expect(feedFileHref('failed', 'data/failed/x')).toMatch(/\/ingest\/failed\/file\?path=data%2Ffailed%2Fx%2Ferror\.json$/)
    vi.stubEnv('VITE_DEV_API_MODE', 'mock')
    expect(feedFileHref('original', 'a.pdf')).toBeNull()
  })
})

describe('folder removal calls', () => {
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  it('previews by name, URL-encoded', async () => {
    const f = vi.fn().mockResolvedValue(ok({ name: 'top-level files', documents: 1 }))
    vi.stubGlobal('fetch', f)
    await previewFolderRemoval('top-level files')
    expect(String(f.mock.calls[0][0])).toMatch(/\/ingest\/folders\/removal-preview\?name=top-level%20files$/)
  })
  it('starts the removal with the typed name and the expected counts only', async () => {
    const f = vi.fn().mockResolvedValue(ok({ job_id: 'j1' }, 202))
    vi.stubGlobal('fetch', f)
    const r = await removeFolder('paypal', 'paypal', { documents: 3, chunks: 40 })
    expect(r.job_id).toBe('j1')
    const [url, init] = f.mock.calls[0]
    expect(String(url)).toMatch(/\/ingest\/folders\/remove$/)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ name: 'paypal', confirm_name: 'paypal', expected: { documents: 3, chunks: 40 } })
  })
  it('turns a 409 into an error with the backend text and keeps the status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({ detail: 'A file of this folder is being indexed' }, 409)))
    await expect(removeFolder('paypal', 'paypal', { documents: 1, chunks: 1 })).rejects.toMatchObject({ message: 'A file of this folder is being indexed', status: 409 })
  })
  it('reads a job by id and exposes 404 as a status', async () => {
    const f = vi.fn().mockResolvedValueOnce(ok({ id: 'a/b', status: 'running' })).mockResolvedValueOnce(ok({ detail: 'unknown job' }, 404))
    vi.stubGlobal('fetch', f)
    await getJob('a/b')
    expect(String(f.mock.calls[0][0])).toMatch(/\/jobs\/a%2Fb$/)
    await expect(getJob('x')).rejects.toMatchObject({ status: 404 })
  })
})

describe('duplicates job calls', () => {
  const job = { id: 'j1', state: 'queued', total: 2, done: 0, failed: 0, left: 2, failures: [], removed_doc_ids: [], removed_chunk_ids: [], created_at: 'now', finished_at: null }
  const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers })
  it('POSTs the items and returns the queued job', async () => {
    const f = vi.fn().mockResolvedValue(reply(job, 202))
    vi.stubGlobal('fetch', f)
    const items = [{ kind: 'remove_document' as const, doc_id: 'a', label: 'Remove a.md' }]
    expect(await startDedupeJob(items)).toEqual(job)
    const [url, init] = f.mock.calls[0]
    expect(String(url)).toMatch(/\/ingest\/dedupe-jobs$/)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ items })
  })
  it('on 409 throws the backend message and carries the id of the running job', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply({ detail: 'A duplicates job is already running (id j9).' }, 409, { 'X-Job-Id': 'j9' })))
    const err = await startDedupeJob([]).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DedupeJobError)
    expect((err as DedupeJobError).message).toBe('A duplicates job is already running (id j9).')
    expect((err as DedupeJobError).status).toBe(409)
    expect((err as DedupeJobError).jobId).toBe('j9')
  })
  it('reads the active job (or null) and one job by id with the id encoded', async () => {
    const f = vi.fn().mockResolvedValueOnce(reply(null)).mockResolvedValueOnce(reply(job))
    vi.stubGlobal('fetch', f)
    expect(await getActiveDedupeJob()).toBeNull()
    expect(String(f.mock.calls[0][0])).toMatch(/\/ingest\/dedupe-jobs\/active$/)
    expect(await getDedupeJob('a b')).toEqual(job)
    expect(String(f.mock.calls[1][0])).toMatch(/\/ingest\/dedupe-jobs\/a%20b$/)
  })
  it('reads an empty answer of /active as no job', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })))
    expect(await getActiveDedupeJob()).toBeNull()
  })
  it('keeps the status of an unknown job and says so when the backend is down', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply({ detail: 'Job not found' }, 404)))
    const err = await getDedupeJob('x').catch((e: unknown) => e)
    expect(err).toMatchObject({ message: 'Job not found', status: 404, jobId: null })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('failed')))
    await expect(getActiveDedupeJob()).rejects.toThrow('The backend is not reachable.')
  })
})
