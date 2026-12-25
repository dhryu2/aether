// 「이 파일을 수정한 세션」 한 건 — 세션 이름, 지시 원문, 그때 사람이 고른 결정과 허용한 실행, 돌린 명령.
//   지시, 결정, 승인은 각각 눌러 그 세션의 그 자리로 간다. 파일 뷰어와 프로젝트 패널의 파일 탭이 함께 쓴다.
import { CornerDownRight, ShieldCheck } from 'lucide-react'
import type { FileTraceEntry } from '@shared/brain'
import { relTime } from '../lib/format'
import { useT } from '../lib/i18n'
import { C, FONT, R } from '../design/tokens'

const clamp = { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' } as const
const rowBtn = { width: '100%', border: 'none', borderRadius: R.sm, background: 'transparent', color: C.label, textAlign: 'left', cursor: 'pointer' } as const

export function TraceEntry({ entry: e, narrow, onOpen }: { entry: FileTraceEntry; narrow: boolean; onOpen: (seq: number) => void }) {
  const t = useT()
  const facts = [
    ...(e.decisions ?? []).map((d) => ({ seq: d.seq, Icon: CornerDownRight, label: t('fileViewer.traceDecision'), text: `${d.question} → ${d.answer}`, code: false })),
    ...(e.approvals ?? []).map((a) => ({ seq: a.seq, Icon: ShieldCheck, label: t('fileViewer.traceApproval'), text: `${a.tool}${a.redacted ? ` · ${t('fileViewer.traceSecret')}` : a.target ? ` · ${a.target}` : ''}`, code: true })),
  ]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, paddingBottom: facts.length ? 6 : 0 }}>
      <button
        type="button"
        className="press-row"
        onClick={() => onOpen(e.prompt?.seq ?? e.seq)}
        style={{ ...rowBtn, display: 'flex', flexDirection: 'column', gap: 3, minHeight: narrow ? 44 : 34, padding: '8px 12px' }}
      >
        <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, width: '100%' }}>
          <span className="truncate" style={{ minWidth: 0, flex: 1, fontSize: 14, fontWeight: 600 }}>{e.title || t('brain.review.untitled')}</span>
          <span style={{ flexShrink: 0, fontSize: 12, color: C.label3 }}>{relTime(e.at)}</span>
        </span>
        {e.prompt && <span style={{ ...clamp, fontSize: 13, lineHeight: 1.4, color: C.label2 }}>{e.prompt.text}</span>}
        {e.commands.slice(0, 3).map((c) => (
          <span key={c.seq} className="truncate" style={{ maxWidth: '100%', fontFamily: FONT.mono, fontVariantLigatures: 'none', fontSize: 12, color: C.label3 }}>{c.text}</span>
        ))}
      </button>
      {facts.map((f, i) => (
        <button
          key={`${f.seq}:${i}`}
          type="button"
          className="press-row"
          onClick={() => onOpen(f.seq)}
          style={{ ...rowBtn, display: 'flex', alignItems: 'flex-start', gap: 6, minHeight: narrow ? 44 : 28, padding: narrow ? '10px 12px' : '4px 12px', fontSize: 12.5, lineHeight: 1.45 }}
        >
          <f.Icon size={14} aria-hidden style={{ flexShrink: 0, marginTop: 2, color: C.label3 }} />
          <span style={{ flexShrink: 0, fontWeight: 600, color: C.label2 }}>{f.label}</span>
          <span style={{ ...clamp, minWidth: 0, ...(f.code && { fontFamily: FONT.mono, fontVariantLigatures: 'none' }) }}>{f.text}</span>
        </button>
      ))}
    </div>
  )
}
