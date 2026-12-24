const pad = (value: number): string => String(value).padStart(2, '0')

/**
 * 文件头保存状态时间：当天显示 `已保存于 HH:mm`，跨天显示 `已保存于 MM-DD HH:mm`。
 * 没有 mtime 时退回安静的 `已保存`。
 */
export function formatSavedAt(mtime: number | null | undefined, now: Date = new Date()): string {
  if (mtime === null || mtime === undefined || !Number.isFinite(mtime)) return '已保存'
  const date = new Date(mtime)
  if (Number.isNaN(date.getTime())) return '已保存'
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) return `已保存于 ${clock}`
  return `已保存于 ${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}
