import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ExternalGrant, FileKind } from '@shared/types'
import { writeFileAtomic } from './fs-utils'

const MAX_GRANTS = 60

/**
 * Persistent store of files outside the workspace that the author explicitly
 * granted the agent read access to. Grants are per-file and can be revoked at
 * any time; nothing is read until the grant is used.
 */
export class ExternalGrantStore {
  private readonly filePath: string
  private cache: ExternalGrant[] | null = null

  constructor(filePath: string) {
    this.filePath = filePath
  }

  private async load(): Promise<ExternalGrant[]> {
    if (this.cache) return this.cache
    try {
      const raw = await fs.readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as { grants?: unknown }
      this.cache = Array.isArray(parsed.grants)
        ? parsed.grants.filter((item): item is ExternalGrant => {
            if (!item || typeof item !== 'object') return false
            const grant = item as ExternalGrant
            return typeof grant.id === 'string' && typeof grant.path === 'string' && typeof grant.name === 'string'
          })
        : []
    } catch {
      this.cache = []
    }
    return this.cache
  }

  private clone(grants: ExternalGrant[]): ExternalGrant[] {
    return grants.map((grant) => ({ ...grant }))
  }

  /**
   * Persist the full grant list before publishing it to the in-memory cache.
   * A failed write must never look like a successful revoke/grant: callers
   * (and the renderer) rely on the in-memory state matching disk.
   */
  private async persist(grants: ExternalGrant[]): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    await writeFileAtomic(
      this.filePath,
      JSON.stringify({ version: 1, grants: this.clone(grants) }, null, 2)
    )
    this.cache = this.clone(grants)
  }

  async list(): Promise<ExternalGrant[]> {
    return this.clone(await this.load())
  }

  async find(id: string): Promise<ExternalGrant | undefined> {
    if (typeof id !== 'string') return undefined
    const grant = (await this.load()).find((item) => item.id === id)
    return grant ? { ...grant } : undefined
  }

  async add(input: {
    path: string
    name: string
    size: number
    mtime: number
    fileKind: FileKind
  }): Promise<ExternalGrant> {
    const grants = this.clone(await this.load())
    const existing = grants.find(
      (grant) =>
        (process.platform === 'win32'
          ? grant.path.toLowerCase() === input.path.toLowerCase()
          : grant.path === input.path)
    )
    if (existing) {
      const updated: ExternalGrant = {
        ...existing,
        ...input,
        grantedAt: new Date().toISOString()
      }
      const next = grants.map((grant) => (grant.id === existing.id ? updated : grant))
      await this.persist(next)
      return { ...updated }
    }
    const grant: ExternalGrant = {
      id: randomUUID(),
      ...input,
      grantedAt: new Date().toISOString()
    }
    const next = [...grants, grant].slice(-MAX_GRANTS)
    await this.persist(next)
    return { ...grant }
  }

  async revoke(id: string): Promise<ExternalGrant[]> {
    const grants = await this.load()
    const next = grants.filter((grant) => grant.id !== id)
    await this.persist(next)
    return this.clone(next)
  }
}
