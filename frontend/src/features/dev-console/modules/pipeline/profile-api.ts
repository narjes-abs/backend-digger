import { request } from '../../../../api/dev-real'
import type { DevClient, PipelineSchema, Profile, SettingValue } from '../../../../api/dev-types'
import { newProfileId } from './profile-logic'

const json = { 'Content-Type': 'application/json' }
const enc = encodeURIComponent

/** What the Pipeline page needs. The real one talks to /profiles; the mock one wraps the demo DevClient. */
export interface PipelineApi {
  real: boolean
  getSchema(): Promise<PipelineSchema>
  list(): Promise<Profile[]>
  /** change the values and/or the name of an existing profile */
  update(id: string, patch: { name?: string; values?: Record<string, SettingValue> }): Promise<Profile[]>
  /** new profile from the given values; returns the whole list and the new profile */
  create(name: string, values: Record<string, SettingValue>, fromId: string): Promise<{ profiles: Profile[]; created: Profile }>
  remove(id: string): Promise<Profile[]>
  activate?(id: string): Promise<Profile[]>
}

export const realPipelineApi: PipelineApi = {
  real: true,
  getSchema: () => request<PipelineSchema>('/profiles/schema'),
  list: () => request<Profile[]>('/profiles'),
  async update(id, patch) {
    await request<Profile>(`/profiles/${enc(id)}`, { method: 'PUT', headers: json, body: JSON.stringify(patch) })
    return request<Profile[]>('/profiles')
  },
  async create(name, values, fromId) {
    const created = await request<Profile>('/profiles', { method: 'POST', headers: json, body: JSON.stringify({ name, values, from_id: fromId }) })
    return { profiles: await request<Profile[]>('/profiles'), created }
  },
  async remove(id) {
    await request<unknown>(`/profiles/${enc(id)}`, { method: 'DELETE' })
    return request<Profile[]>('/profiles')
  },
  async activate(id) {
    await request<Profile>(`/profiles/${enc(id)}/activate`, { method: 'POST' })
    return request<Profile[]>('/profiles')
  },
}

/** Offline fallback: the demo profiles of the mock client (kept in the browser only). */
export function mockPipelineApi(client: DevClient): PipelineApi {
  return {
    real: false,
    getSchema: () => client.getPipelineSchema(),
    list: () => client.listProfiles(),
    async update(id, patch) {
      const cur = (await client.listProfiles()).find((p) => p.id === id)
      if (!cur) throw new Error('Profile not found')
      return client.saveProfile({ ...cur, name: patch.name ?? cur.name, values: patch.values ?? cur.values })
    },
    async create(name, values) {
      const all = await client.listProfiles()
      const created: Profile = { id: newProfileId(name, all.map((p) => p.id)), name, values, updated_at: new Date().toISOString() }
      return { profiles: await client.saveProfile(created), created }
    },
    remove: (id) => client.deleteProfile(id),
  }
}

/** Labels of the real settings, by key (empty when the backend cannot be reached). */
export async function realSettingLabels(): Promise<Map<string, string>> {
  try {
    const s = await request<PipelineSchema>('/profiles/schema')
    return new Map(s.steps.flatMap((st) => st.settings.map((x) => [x.key, x.label] as [string, string])))
  } catch {
    return new Map()
  }
}
export const listRealProfiles = () => request<Profile[]>('/profiles')
