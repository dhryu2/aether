// 대화 내 턴 목차(Turn Outline) 팝오버 — 긴 대화에서 원하는 사용자 지시 지점으로 한 번에 이동한다.
import { useMemo, useRef, useState } from 'react'
import { ListOrdered } from 'lucide-react'
import { actions, useStoreSelector } from '../../lib/store'
import { buildTurnOutline } from '../../lib/turnOutline'
import { relTime } from '../../lib/format'
import { useDismiss } from '../../lib/hooks'
import { useT } from '../../lib/i18n'
import { C, R } from '../../design/tokens'
import { PopoverSurface } from '../ui'

export function TurnOutlinePopover({ roomId, execId }: { roomId: string; execId: string }) {
  const t = useT()
  const convo = useStoreSelector((s) => s.convos[execId])
  const narrow = useStoreSelector((s) => s.isNarrow)
  const turns = useMemo(() => buildTurnOutline(convo), [convo])
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(ref, () => setOpen(false), open)

  if (turns.length < 2) return null

  return (
    <div ref={ref} style={{ position: 'relative', flexShrink: 0 }}>
      <button
        type="button"
        data-turn-outline=""
        aria-haspopup="listbox"
        aria-expanded={open}
        title={t('nav.outline.label')}
        onClick={() => setOpen((v) => !v)}
        className="press hit-44 inline-flex items-center"
        style={{
          height: narrow ? 28 : 26,
          padding: '0 8px',
          gap: 4,
          border: 'none',
          borderRadius: R.full,
          background: open ? C.tintSoft : C.fill,
          color: open ? C.tint : C.label2,
          fontSize: 12,
          fontWeight: 500,
          cursor: 'pointer',
        }}
      >
        <ListOrdered size={13} aria-hidden />
        <span>{t('nav.outline.button', { n: turns.length })}</span>
      </button>

      {open && (
        <PopoverSurface
          role="listbox"
          direction="down"
          align="right"
          minWidth={280}
          style={{ width: 320, maxHeight: 'min(58vh, 400px)', overflowY: 'auto', padding: 6 }}
        >
          <div style={{ padding: '4px 8px 6px', fontSize: 11.5, fontWeight: 600, color: C.label3 }}>
            {t('nav.outline.label')}
          </div>
          <div className="flex flex-col" style={{ gap: 2 }}>
            {turns.map((item) => (
              <button
                key={`${item.turnNo}-${item.seq}`}
                type="button"
                role="option"
                onClick={() => {
                  setOpen(false)
                  actions.openSessionAt(roomId, item.seq)
                }}
                className="menu-row flex w-full flex-col text-left"
                style={{
                  gap: 3,
                  padding: '8px 10px',
                  minHeight: narrow ? 44 : 36,
                  borderRadius: R.chip,
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                }}
              >
                <div className="flex w-full items-baseline justify-between" style={{ gap: 8 }}>
                  <span className="truncate" style={{ fontSize: 13, fontWeight: 500, color: C.label }}>
                    <span className="font-mono" style={{ color: C.label3, marginRight: 6, fontSize: 11.5 }}>#{item.turnNo}</span>
                    {item.preview}
                  </span>
                </div>
                <div className="flex items-center" style={{ gap: 8, fontSize: 11, color: C.label3 }}>
                  <span>{relTime(item.ts)}</span>
                  {item.fileEdits > 0 && <span style={{ color: C.ok }}>{t('nav.outline.edits', { n: item.fileEdits })}</span>}
                  {item.hasError && <span style={{ color: C.del }}>{t('nav.outline.error')}</span>}
                </div>
              </button>
            ))}
          </div>
        </PopoverSurface>
      )}
    </div>
  )
}
