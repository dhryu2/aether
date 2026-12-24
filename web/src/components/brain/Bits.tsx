// Agent Brain 안에서만 쓰는 작은 조각. 묶음 목록과 구분선.
import type { ReactNode } from 'react'
import { CircleAlert, type LucideIcon } from 'lucide-react'
import { C, R } from '../../design/tokens'
import { useT } from '../../lib/i18n'
import { actions, useStoreSelector } from '../../lib/store'
import { Button, IconTile, Skeleton } from '../ui'

/** 카드가 아니라 한 덩어리로 붙는 목록. 면은 창보다 한 단계 밝다. */
export function Group({ children }: { children: ReactNode }) {
  return <div style={{ background: C.cell, borderRadius: R.card, overflow: 'hidden' }}>{children}</div>
}

/** 묶음 목록의 구분선. 글이 시작하는 16px부터 긋고, 첫 줄 위에는 긋지 않는다. */
export function RowLine({ index }: { index: number }) {
  if (index === 0) return null
  return <div aria-hidden style={{ marginLeft: 16, borderTop: `0.5px solid ${C.sepSoft}` }} />
}

/** 보여 줄 것이 없을 때의 화면 — 가운데에 아이콘, 두 줄 글, 할 일 버튼. 네 탭이 같은 자리에 같은 모양으로 그린다. */
export function PanelState({ Icon, title, desc, action }: { Icon: LucideIcon; title: string; desc?: string; action?: ReactNode }) {
  return (
    <div className="setup-fade flex flex-1 flex-col items-center justify-center" style={{ minHeight: 240, gap: 14, padding: '24px 20px', textAlign: 'center' }}>
      <IconTile size={48} radius={24} background={C.fill} color={C.label2}><Icon size={22} strokeWidth={1.8} aria-hidden /></IconTile>
      <div className="flex flex-col" style={{ gap: 4 }}>
        <div style={{ fontSize: 16, fontWeight: 600, color: C.label, letterSpacing: '-0.01em' }}>{title}</div>
        {desc && <div style={{ maxWidth: 280, fontSize: 13.5, lineHeight: 1.5, color: C.label2 }}>{desc}</div>}
      </div>
      {action}
    </div>
  )
}

/** 불러오지 못했을 때. */
export function PanelFailed({ title, onRetry, busy }: { title: string; onRetry: () => void; busy?: boolean }) {
  const t = useT()
  return (
    <PanelState
      Icon={CircleAlert}
      title={title}
      desc={t('project.failedHint')}
      action={<Button tone="gray" height={44} paddingX={22} fontSize={14.5} busy={!!busy} onClick={onRetry}>{t('project.retry')}</Button>}
    />
  )
}

/** 연 세션이 없을 때. 폰은 세션 탭으로 보내 준다(컴퓨터는 목록이 왼쪽에 늘 보인다). */
export function PanelNoSession({ Icon, desc }: { Icon: LucideIcon; desc: string }) {
  const t = useT()
  const narrow = useStoreSelector((s) => s.isNarrow)
  return (
    <PanelState
      Icon={Icon}
      title={t('project.noSession')}
      desc={desc}
      action={narrow && <Button tone="gray" height={44} paddingX={22} fontSize={14.5} onClick={() => actions.setMobileTopTab('sessions')}>{t('project.pickSession')}</Button>}
    />
  )
}

/** 목록이 오기 전의 자리. 실제 줄과 같은 높이(44)라 내용이 와도 아래가 밀리지 않는다. */
export function RowsSkeleton({ rows = 5, field }: { rows?: number; /** 위에 입력칸이 있는 탭. */ field?: boolean }) {
  const t = useT()
  return (
    <div role="status" aria-label={t('brain.loading')} className="flex flex-col" style={{ gap: 12 }}>
      {field && <Skeleton width="100%" height={40} radius={R.field} />}
      <div style={{ background: C.cell, borderRadius: R.field, overflow: 'hidden' }}>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center" style={{ gap: 10, height: 44, padding: '0 12px' }}>
            <Skeleton width={18} height={18} radius={6} />
            <Skeleton width={`${[52, 38, 64, 45, 57][i % 5]}%`} height={12} radius={6} />
          </div>
        ))}
      </div>
    </div>
  )
}
