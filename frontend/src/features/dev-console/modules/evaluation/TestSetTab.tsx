import { useEffect, useMemo, useRef, useState } from 'react'
import { usePageContext } from '../../assistant/page-context'
import type { ChangeEvent } from 'react'
import { ConfirmDialog, ScrollList, useShown } from '../../../../design-system'
import { toolsSummary } from './eval-logic'
import { exportTestsetJson, fromForm, nextId, parseTestsetJson, parseToolsText, toForm, validateTestset } from './testset-form'
import type { FormQuestion } from './testset-form'
import { getTestset, putTestset } from './eval-api'

const toolsOf = (text: string) => { const p = parseToolsText(text); return 'value' in p ? p.value : null }

export function TestSetTab() {
  const [saved, setSaved] = useState<FormQuestion[]>()
  const [rows, setRows] = useState<FormQuestion[]>([])
  const [loadError, setLoadError] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>()
  const [saving, setSaving] = useState(false)
  const [removeAt, setRemoveAt] = useState<number | null>(null)
  const file = useRef<HTMLInputElement>(null)

  const load = () => {
    setLoadError('')
    getTestset().then((q) => { const f = q.map(toForm); setSaved(f); setRows(f) }, (e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)))
  }
  useEffect(load, [])

  const problems = useMemo(() => validateTestset(rows), [rows])
  const page = useShown(rows.length, 25)
  const dirty = saved !== undefined && JSON.stringify(saved) !== JSON.stringify(rows)

  usePageContext({
    tab: 'testset',
    title: 'Test set',
    context: { questions: rows.length, unsaved_changes: dirty, invalid_rows: problems.size, load_error: loadError || undefined },
  })

  const patch = (i: number, p: Partial<FormQuestion>) => setRows((r) => r.map((x, k) => (k === i ? { ...x, ...p } : x)))

  async function save() {
    if (problems.size > 0) return
    setSaving(true)
    setMsg(undefined)
    try {
      await putTestset(rows.map(fromForm))
      setSaved(rows)
      setMsg({ ok: true, text: `Saved ${rows.length} questions.` })
    } catch (e) {
      setMsg({ ok: false, text: `Could not save: ${e instanceof Error ? e.message : String(e)}` })
    } finally {
      setSaving(false)
    }
  }

  function exportJson() {
    const url = URL.createObjectURL(new Blob([exportTestsetJson(rows.map(fromForm))], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'testset.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  function importJson(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    f.text().then((t) => {
      try {
        const list = parseTestsetJson(t)
        setRows(list.map(toForm))
        setMsg({ ok: true, text: `Imported ${list.length} questions. Save to keep them.` })
      } catch (err) {
        setMsg({ ok: false, text: `Import failed: ${err instanceof Error ? err.message : String(err)}` })
      }
    }, () => setMsg({ ok: false, text: 'Import failed: the file could not be read.' }))
  }

  if (loadError) return <div className="dc-card dc-error" role="alert">Could not load the test set: {loadError} <button type="button" className="dc-btn dc-btn--sm" onClick={load}>Retry</button></div>
  if (!saved) return <div className="dc-card dc-empty" role="status">Loading...</div>

  return (
    <>
      <p className="eval-note">Questions the runs are measured on. Expected APIs and expected sources (file names) feed the retrieval metrics (leave both empty for a question with no answer in the corpus); the reference answer feeds the RAGAs context metrics. Expected tools feed the agent's tool metrics: a list of tool names with optional partial arguments (a text value means "contains"); an empty list means no tool should be called (greeting, joke, off-domain); leave it empty to not check tools. A missing value makes that metric "not measured", never 0.</p>
      <div className="eval-toolbar">
        <button type="button" className="dc-btn dc-btn--primary" disabled={!dirty || problems.size > 0 || saving} onClick={() => { void save() }}>{saving ? 'Saving...' : 'Save'}</button>
        <button type="button" className="dc-btn" disabled={!dirty || saving} onClick={() => { setRows(saved); setMsg(undefined) }}>Discard changes</button>
        <button type="button" className="dc-btn" onClick={() => { for (let k = Math.ceil((rows.length + 1 - page.shown) / 25); k > 0; k--) page.more(); setRows((r) => [...r, { id: nextId(r), question: '', apis: '', sources: '', reference: '', tags: '', expected_tool: null, tools: '' }]) }}>Add question</button>
        <button type="button" className="dc-btn" onClick={() => file.current?.click()}>Import JSON</button>
        <input ref={file} type="file" accept="application/json,.json" hidden aria-label="Import test set JSON file" onChange={importJson} />
        <button type="button" className="dc-btn" disabled={rows.length === 0} onClick={exportJson}>Export JSON</button>
        <span className="dc-faint">{rows.length} questions{dirty ? ', unsaved changes' : ''}{problems.size > 0 ? `, ${problems.size} with problems` : ''}</span>
      </div>
      <div role="status" aria-live="polite">{msg && <p className={`eval-msg ${msg.ok ? 'eval-msg--ok' : 'eval-msg--bad'}`}>{msg.text}</p>}</div>

      {rows.length === 0 ? <p className="dc-empty">The test set is empty. Add a question or import a JSON file.</p> : (
        <ScrollList label="Test set questions" height={560} moreCount={page.moreCount} onMore={page.more}>
          <table className="dc-table eval-ts" data-assist-id="eval-testset-table">
            <thead><tr><th scope="col">Id</th><th scope="col">Question</th><th scope="col">Expected APIs</th><th scope="col">Expected sources</th><th scope="col">Expected tools</th><th scope="col">Tags</th><th scope="col"><span className="testlab-sr">Remove</span></th></tr></thead>
            <tbody>
              {rows.slice(0, page.shown).map((r, i) => {
                const errs = problems.get(i)
                return (
                  <tr key={i} data-invalid={errs ? 'true' : undefined}>
                    <td><input className="dc-input eval-ts__id" aria-label={`Id of row ${i + 1}`} value={r.id} aria-invalid={!!errs} onChange={(e) => patch(i, { id: e.target.value })} /></td>
                    <td className="eval-ts__q">
                      <textarea className="dc-input" aria-label={`Question of row ${i + 1}`} value={r.question} aria-invalid={!!errs} onChange={(e) => patch(i, { question: e.target.value })} />
                      <details className="eval-ts__ref">
                        <summary>Reference answer{r.reference ? '' : ' (empty)'}</summary>
                        <textarea className="dc-input" aria-label={`Reference answer of row ${i + 1}`} value={r.reference} onChange={(e) => patch(i, { reference: e.target.value })} />
                      </details>
                      {errs && <p className="eval-ts__err" role="alert">{errs.join(', ')}</p>}
                    </td>
                    <td className="eval-ts__apis"><input className="dc-input eval-mono" aria-label={`Expected APIs of row ${i + 1}, comma separated`} placeholder="POST /v2/checkout/orders, ..." value={r.apis} onChange={(e) => patch(i, { apis: e.target.value })} /></td>
                    <td><input className="dc-input eval-mono" aria-label={`Expected sources of row ${i + 1}, comma separated`} placeholder="webhooks.md, ..." value={r.sources} onChange={(e) => patch(i, { sources: e.target.value })} /></td>
                    <td className="eval-ts__tools">
                      <details>
                        <summary aria-label={`Expected tools of row ${i + 1}: ${toolsSummary(toolsOf(r.tools))}`}>{toolsSummary(toolsOf(r.tools))}</summary>
                        <textarea className="dc-input eval-mono" aria-label={`Expected tools of row ${i + 1}, JSON`} spellCheck={false} rows={5}
                          placeholder={'empty = not checked\n[] = no tool expected\n[{"name": "find_api", "args": {"method_or_path": "/v2/checkout/orders"}}]'}
                          value={r.tools} onChange={(e) => patch(i, { tools: e.target.value })} />
                      </details>
                    </td>
                    <td><input className="dc-input" aria-label={`Tags of row ${i + 1}, comma separated`} value={r.tags} onChange={(e) => patch(i, { tags: e.target.value })} /></td>
                    <td><button type="button" className="dc-btn dc-btn--sm" aria-label={`Remove row ${i + 1}`} onClick={() => setRemoveAt(i)}>Remove</button></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </ScrollList>
      )}
      <ConfirmDialog open={removeAt !== null} title="Remove this question?" danger confirmLabel="Remove"
        onCancel={() => setRemoveAt(null)} onConfirm={() => { setRows((r) => r.filter((_, k) => k !== removeAt)); setRemoveAt(null) }}>
        {removeAt !== null && rows[removeAt] ? `"${rows[removeAt].question || rows[removeAt].id}" leaves the list when you save.` : ''}
      </ConfirmDialog>
    </>
  )
}
