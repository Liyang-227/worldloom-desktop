import { useMemo } from 'react'
import type { DiffRow } from '../../lib/diff'

interface DiffViewProps {
  rows: DiffRow[]
}

export function DiffView({ rows }: DiffViewProps) {
  const numbered = useMemo(
    () => rows.map((row, index) => ({ row, key: `${index}-${row.type}-${row.oldNo ?? 'x'}-${row.newNo ?? 'x'}` })),
    [rows]
  )

  if (rows.length === 1 && rows[0].type === 'ctx' && rows[0].text === '') {
    return <div className="diff-empty">文件目前为空，这份提案会写入第一段内容。</div>
  }

  return (
    <div className="diff" role="table" aria-label="修改差异">
      {numbered.map(({ row, key }) => (
        <div className={`diff-row is-${row.type}`} role="row" key={key}>
          <span className="diff-no" aria-hidden="true">
            {row.oldNo ?? ''}
          </span>
          <span className="diff-no" aria-hidden="true">
            {row.newNo ?? ''}
          </span>
          <span className="diff-sign" aria-label={row.type === 'add' ? '新增' : row.type === 'del' ? '删除' : '未修改'}>
            {row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' '}
          </span>
          <span className="diff-text">{row.text || ' '}</span>
        </div>
      ))}
    </div>
  )
}

export default DiffView
