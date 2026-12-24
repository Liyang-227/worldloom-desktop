/** Strip Electron IPC boilerplate from an error so the dialog shows the real cause. */
export function errorMessage(cause: unknown, fallback = '操作没有完成，请稍后重试。'): string {
  let raw = ''
  if (cause instanceof Error) raw = cause.message
  else if (typeof cause === 'string') raw = cause
  if (!raw) return fallback
  raw = raw
    .replace(/^Error invoking remote method '[^']*':\s*/i, '')
    .replace(/^(?:Error:\s*)+/i, '')
    .trim()
  return raw || fallback
}

export function isErrorWithMessage(cause: unknown): cause is Error {
  return cause instanceof Error && Boolean(cause.message)
}
