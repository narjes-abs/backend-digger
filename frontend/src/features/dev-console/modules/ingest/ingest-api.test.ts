import { afterEach, describe, expect, it, vi } from 'vitest'
import { feedMock, getMockFile, openMockFolder } from './ingest-api'

afterEach(() => vi.unstubAllGlobals())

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
