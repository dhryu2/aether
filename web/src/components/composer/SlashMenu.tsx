import { C, FONT, Z } from '../../design/tokens'
import { useStore } from '../../lib/store'
import { PopoverSurface } from '../ui'
import type { SlashCmd } from '../../lib/slashCommands'

type Row = Pick<SlashCmd, 'name' | 'cmd' | 'arg' | 'desc'> & { /** 마우스를 올리면 뜨는 전체 글. 없으면 줄의 글을 이어 붙인다. */ title?: string }

// 슬래시 명령 메뉴 — 입력 위로 떠서 표시(높이 변동 없음). onMouseDown으로 포커스 유지하며 선택.
//   @ 파일 고르기도 같은 부품을 쓴다(name=경로, cmd=파일 이름, arg=폴더 경로). key는 name이라 파일 이름이 겹쳐도 겹치지 않는다.
export function SlashMenu<T extends Row>({ id, label, cmds, sel, onHover, onPick }: {
  /** 목록의 id. 줄의 id는 `${id}-${순번}`이고 입력칸이 이것을 가리킨다. */
  id: string
  /** 화면 낭독기가 읽는 목록 이름. */
  label: string
  cmds: T[]
  /** 키보드·마우스로 고른 항목의 인덱스. */
  sel: number
  onHover: (i: number) => void
  onPick: (c: T) => void
}) {
  const narrow = useStore().isNarrow
  return (
    <PopoverSurface
      id={id}
      role="listbox"
      aria-label={label}
      direction="up"
      align="left"
      zIndex={Z.inApp.slashMenu}
      style={{
        // 기존 위치·스크롤 규칙 유지: 좌우로 꽉 채우고, 명령이 많으면 화면 위로 넘치지 않게 세로 스크롤.
        bottom: 'calc(100% + 8px)',
        right: 0,
        overflowX: 'hidden',
        overflowY: 'auto',
        maxHeight: 'min(46vh, 360px, calc(var(--pane-h, 100vh) - var(--composer-h, 0px) - var(--bar-h, 0px) - 16px))',
      }}
    >
      {cmds.map((c, i) => (
        <button
          key={c.name}
          type="button"
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === sel}
          title={c.title ?? [c.cmd, c.arg, c.desc].filter(Boolean).join(' ')}
          data-slash-name={c.name}
          ref={i === sel ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
          onMouseDown={(e) => e.preventDefault()} // textarea blur 방지(포커스 유지)
          onClick={() => onPick(c)}
          onMouseEnter={() => onHover(i)}
          className="press-row flex w-full items-baseline text-left"
          style={{ gap: 8, padding: '9px 12px', minHeight: narrow ? 44 : undefined, alignItems: narrow ? 'center' : undefined, background: i === sel ? C.tintSoft : 'transparent', cursor: 'pointer' }}
        >
          <code className="truncate" style={{ maxWidth: '100%', fontFamily: FONT.mono, fontSize: 12.5, fontWeight: 600, color: C.tint, flexShrink: 0 }}>{c.cmd}</code>
          {/* 자리가 모자라면 설명보다 인자·폴더 쪽이 먼저 줄어든다. */}
          <span className="truncate" style={{ minWidth: 0, flexShrink: 100, fontFamily: FONT.mono, fontSize: 11, color: C.label3 }}>{c.arg}</span>
          {c.desc && <span className="truncate" style={{ minWidth: 0, fontSize: 11.5, color: C.label2, marginLeft: 'auto' }}>{c.desc}</span>}
        </button>
      ))}
    </PopoverSurface>
  )
}
