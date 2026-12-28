// W18. 빈 세션 히어로 — 참딩 마스코트 + 헤드라인.
//   인사(콕콕)는 처음 그릴 때 한 번. 덮개가 걷힌 뒤에 그리므로, 덮개 아래에서 미리 인사를 소모하지 않는다.
import type { ReactNode } from 'react'
import { useT } from '../lib/i18n'
import { actions, showLoadMask, useStoreSelector } from '../lib/store'
import { C } from '../design/tokens'
import { ChamdingMascot } from './ChamdingMascot'
import { chamdingWidth } from './chamdingWidth'
import { Button } from './ui'

const EMPTY_H = 76

/** below: 히어로 아래에 붙는 것(같은 폴더의 최근 작업 요약). 길어지면 이 영역만 스크롤된다. */
export function EmptyHero({ name, onStartBrief, below }: { name: string; onStartBrief: () => void; below?: ReactNode }) {
  const t = useT()
  const masked = useStoreSelector(showLoadMask)
  return (
    <div className="flex h-full flex-col items-center overflow-y-auto" style={{ padding: 24 }}>
      <div className="flex flex-col items-center" style={{ gap: 18, margin: 'auto', width: '100%' }}>
        {masked ? (
          <div style={{ width: chamdingWidth(EMPTY_H), height: EMPTY_H }} aria-hidden />
        ) : (
          <ChamdingMascot state="empty" size={EMPTY_H} interactive playOnMount priority={2} />
        )}
        <div className="text-center">
          <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em', color: C.label }}>{t('nav.emptyHero.title', { name })}</div>
          <div style={{ fontSize: 13, color: C.label3, marginTop: 6 }}>{t('nav.emptyHero.desc')}</div>
        </div>
        <div className="flex flex-wrap justify-center" style={{ gap: 12 }}>
          <Button type="button" height={32} paddingX={14} className="hit-44 relative" onClick={onStartBrief}>
            {t('nav.emptyHero.startBrief')}
          </Button>
          <Button type="button" height={32} paddingX={14} className="hit-44 relative" onClick={() => actions.openShortcuts('guide')}>
            {t('nav.emptyHero.guide')}
          </Button>
        </div>
        {below}
      </div>
    </div>
  )
}
