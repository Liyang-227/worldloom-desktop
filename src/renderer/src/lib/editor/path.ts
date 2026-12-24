/**
 * 显示用路径辅助：同时兼容工作区相对路径（POSIX 分隔符）与 Windows 绝对路径。
 * 只用于界面展示，不参与任何文件读写。
 */

function lastSeparator(path: string): number {
  return Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
}

/** 去掉末尾的斜杠后取最后一段；空串或仅斜杠时返回空串。 */
export function fileNameOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  if (!trimmed) return path
  const index = lastSeparator(trimmed)
  return index < 0 ? trimmed : trimmed.slice(index + 1)
}

/** 取目录部分；没有目录时返回空串。 */
export function directoryOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  const index = lastSeparator(trimmed)
  if (index < 0) return ''
  if (index === 0) return trimmed[0]
  const dir = trimmed.slice(0, index)
  // Windows 盘符根（C:\ 或 C:/）保留分隔符
  if (/^[A-Za-z]:$/.test(dir)) return `${dir}${trimmed[index]}`
  return dir
}
