import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

/** Create a unique temp sibling path used for atomic replacement writes. */
function tempSibling(filePath: string): string {
  const dir = path.dirname(filePath)
  const base = path.basename(filePath)
  return path.join(dir, `.${base}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
}

function isReplaceRetryable(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
}

/** Synchronous atomic text write (temp file + rename), creating parent folders. */
export function writeFileAtomicSync(filePath: string, data: string): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = tempSibling(filePath)
  try {
    fs.writeFileSync(tmp, data, 'utf8')
    fs.renameSync(tmp, filePath)
  } catch (err) {
    try {
      // Node 24 on Windows can abort the process when rmSync touches a non-ASCII path;
      // unlinkSync is safe and temp siblings are always plain files.
      fs.unlinkSync(tmp)
    } catch {
      /* ignore cleanup failures */
    }
    if (isReplaceRetryable(err)) {
      // Windows may refuse to rename over a briefly locked destination; fall back to a direct write.
      fs.writeFileSync(filePath, data, 'utf8')
      return
    }
    throw err
  }
}

/** Asynchronous atomic text write (temp file + rename), creating parent folders. */
export async function writeFileAtomic(filePath: string, data: string): Promise<void> {
  const dir = path.dirname(filePath)
  await fsp.mkdir(dir, { recursive: true })
  const tmp = tempSibling(filePath)
  try {
    await fsp.writeFile(tmp, data, 'utf8')
    await fsp.rename(tmp, filePath)
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined)
    if (isReplaceRetryable(err)) {
      // Windows may refuse to rename over a briefly locked destination; fall back to a direct write.
      await fsp.writeFile(filePath, data, 'utf8')
      return
    }
    throw err
  }
}

/** Human readable size label for error messages. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/** Extract a short, readable description from an unknown thrown value. */
export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name
  return String(err)
}
