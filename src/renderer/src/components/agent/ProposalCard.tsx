import { useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronRight, FileText, TriangleAlert } from 'lucide-react'
import type { FileProposal } from '@shared/types'
import { computeLineDiff, diffStats } from '../../lib/diff'
import DiffView from './DiffView'

interface ProposalCardProps {
  proposal: FileProposal
  busy?: boolean
  onApply: (proposal: FileProposal) => void
  onDiscard: (proposal: FileProposal) => void
}

const MODE_LABEL: Record<FileProposal['mode'], string> = {
  create: '新建',
  replace: '替换',
  append: '追加'
}

const STATUS_LABEL: Record<FileProposal['status'], string> = {
  pending: '待确认',
  applied: '已写入',
  discarded: '已放弃',
  conflict: '有冲突'
}

const DIFF_COLLAPSE_THRESHOLD = 22

export function ProposalCard({ proposal, busy = false, onApply, onDiscard }: ProposalCardProps) {
  const rows = useMemo(
    () => computeLineDiff(proposal.baseContent ?? '', proposal.content ?? ''),
    [proposal.baseContent, proposal.content]
  )
  const stats = useMemo(() => diffStats(rows), [rows])
  const [expanded, setExpanded] = useState(proposal.status === 'pending')
  const pending = proposal.status === 'pending'
  const conflict = proposal.status === 'conflict'
  const collapsible = rows.length > DIFF_COLLAPSE_THRESHOLD
  const showDiff = !collapsible || expanded

  return (
    <section
      className={`proposal ef-cut is-${proposal.status}`}
      aria-label={`文件修改提案 ${proposal.path}`}
    >
      <header className="proposal-head">
        <div className="proposal-kicker ef-eyebrow">PROPOSAL</div>
        <span className={`proposal-status is-${proposal.status}`}>{STATUS_LABEL[proposal.status]}</span>
      </header>

      <div className="proposal-file">
        <FileText size={15} aria-hidden="true" />
        <span className="proposal-path" title={proposal.path}>
          {proposal.path}
        </span>
        <span className="proposal-mode">{MODE_LABEL[proposal.mode] ?? proposal.mode}</span>
      </div>

      {proposal.summary && <p className="proposal-summary">{proposal.summary}</p>}
      {proposal.rationale && <p className="proposal-rationale">{proposal.rationale}</p>}

      <div className="proposal-diffbar">
        <span className="proposal-legend">
          <i className="is-add" aria-hidden="true">+</i> {stats.added}
          <i className="is-del" aria-hidden="true">−</i> {stats.removed}
        </span>
        {collapsible ? (
          <button
            type="button"
            className="proposal-toggle"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
          >
            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            {expanded ? '收起差异' : `查看全部 ${rows.length} 行差异`}
          </button>
        ) : (
          <span className="proposal-rows num">{rows.length} 行</span>
        )}
      </div>

      {showDiff && (
        <div className="proposal-diffwrap">
          <DiffView rows={rows} />
        </div>
      )}

      {proposal.status === 'conflict' && (
        <div className="proposal-conflict" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          <div>
            <strong>目标文件在你审阅期间发生了改动。</strong>
            <p>
              {proposal.error ||
                '为避免覆盖他人的修改，这次提案没有被写入。重新检查差异后，可以选择再次采纳以覆盖磁盘上的内容。'}
            </p>
          </div>
        </div>
      )}

      {proposal.status === 'applied' && (
        <div className="proposal-done">
          <Check size={14} aria-hidden="true" /> 已写入项目文件
        </div>
      )}
      {proposal.status === 'discarded' && <div className="proposal-discarded">提案已放弃，项目文件未改动。</div>}

      {(pending || conflict) && (
        <footer className="proposal-actions">
          <button
            type="button"
            className="btn btn-primary btn-small"
            disabled={busy}
            onClick={() => onApply(proposal)}
          >
            {busy ? '正在写入…' : conflict ? '再次采纳（覆盖）' : '采纳修改'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            disabled={busy}
            onClick={() => onDiscard(proposal)}
          >
            {conflict ? '放弃这次提案' : '放弃'}
          </button>
        </footer>
      )}
    </section>
  )
}

export default ProposalCard
