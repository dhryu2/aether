// 검색 결과. 세션마다 머리 아래 묶음 목록 하나.
import { ChevronRight } from 'lucide-react'
import { C, FONT, R } from '../../design/tokens'
import { fmtDate } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { splitHighlight, type SearchHit } from '../../lib/brain'
import { hitKey, hitOptionId } from '../../lib/searchPalette'
import { useStore } from '../../lib/store'
import { sessionWorkTitle } from '../../lib/workTitle'
import { findRoom } from '../../lib/workspaceRooms'
import { Group, RowLine } from './Bits'
import { projName } from './helpers'
import { MenuItem } from '../WorkMenu'
import { copyItem, menuOf, onContextMenuFor } from '../contextMenuFor'

export function SearchHits({
  groups,
  onSelectHit,
  onOpenHit,
  activeKey,
  listboxId,
  compact,
}: {
  groups: ReadonlyArray<readonly [string, SearchHit[]]>
  /** 행 1클릭. 데스크톱 2단에서는 미리보기 선택, 모바일에서는 바로 열기. */
  onSelectHit: (hit: SearchHit) => void
  /** 행 더블클릭 또는 우클릭 '열기'. 실제 세션 진입(정리된 세션이면 상세 보기). */
  onOpenHit: (hit: SearchHit) => void
  activeKey?: string
  listboxId: string
  /** 데스크톱 2단 좌측 좁은 목록용 콤팩트 밀도. */
  compact?: boolean
}) {
  const t = useT()
  return (
    <div id={listboxId} role="listbox" aria-label={t('nav.sidebar.searchPast')} style={{ display: 'flex', flexDirection: 'column', gap: compact ? 14 : 18, marginTop: 4 }}>
      {groups.map(([sid, hits]) => (
        <SessionGroup
          key={sid}
          hits={hits}
          onSelectHit={onSelectHit}
          onOpenHit={onOpenHit}
          activeKey={activeKey}
          compact={compact}
        />
      ))}
    </div>
  )
}

function SessionGroup({
  hits,
  onSelectHit,
  onOpenHit,
  activeKey,
  compact,
}: {
  hits: readonly SearchHit[]
  onSelectHit: (hit: SearchHit) => void
  onOpenHit: (hit: SearchHit) => void
  activeKey?: string
  compact?: boolean
}) {
  const t = useT()
  const rooms = useStore().rooms
  const archived = !hits[0].deleted && (!!hits[0].archived || !!findRoom(rooms, hits[0].sessionId)?.archivedAt)
  const sess = hits[0].session
  const folder = projName(sess.cwd ?? undefined)
  const sub = [folder, sess.model].filter(Boolean).join(' · ')
  const title = sessionWorkTitle(sess, t('nav.session.untitled'))
  const hasTitleMatch = hits.some((h) => h.matchedTitle)
  return (
    <div role="group" aria-label={title}>
      <div className="flex items-center" style={{ gap: 6, marginBottom: 6, minWidth: 0 }}>
        <span className="truncate" style={{ fontSize: compact ? 13.5 : 15, fontWeight: 600, color: C.label }}>{title}</span>
        {hasTitleMatch && <SessionBadge kind="title" />}
        {hits[0].deleted && <SessionBadge kind="deleted" />}
        {archived && <SessionBadge kind="archived" />}
        {!compact && sub && <span className="truncate" style={{ flex: 1, fontSize: 12.5, color: C.label3 }}>{sub}</span>}
        <span className="tabular-nums" style={{ marginLeft: 'auto', fontSize: 12, color: C.label3, flexShrink: 0 }}>{t('brain.search.hitCount', { n: hits.length })}</span>
      </div>
      {compact && sub && (
        <div className="truncate" style={{ fontSize: 11.5, color: C.label3, marginBottom: 6 }}>{sub}</div>
      )}
      <Group>
        {hits.map((hit, i) => {
          const k = hitKey(hit)
          return (
            <div key={k}>
              <RowLine index={i} />
              <HitRow
                hit={hit}
                rowKey={k}
                onSelect={() => onSelectHit(hit)}
                onOpen={() => onOpenHit(hit)}
                active={k === activeKey}
                archived={archived}
                compact={compact}
              />
            </div>
          )
        })}
      </Group>
    </div>
  )
}

export function SessionBadge({ kind }: { kind: 'deleted' | 'archived' | 'title' }) {
  const t = useT()
  const isTitle = kind === 'title'
  return (
    <span
      style={{
        flexShrink: 0,
        fontSize: 11,
        fontWeight: 500,
        color: isTitle ? C.tint : C.label2,
        background: isTitle ? C.tintSoft : C.fill,
        borderRadius: R.full,
        padding: '1px 7px',
      }}
    >
      {t(
        kind === 'deleted'
          ? 'brain.search.deletedBadge'
          : kind === 'archived'
            ? 'brain.search.archivedBadge'
            : 'brain.search.titleMatchBadge',
      )}
    </span>
  )
}

function HitRow({
  hit,
  rowKey,
  onSelect,
  onOpen,
  active,
  archived,
  compact,
}: {
  hit: SearchHit
  rowKey: string
  onSelect: () => void
  onOpen: () => void
  active: boolean
  archived: boolean
  compact?: boolean
}) {
  const t = useT()
  const tool = hit.role === 'tool'
  const who = hit.matchedTitle && hit.id === 0
    ? t('brain.search.titleMatchBadge')
    : t(hit.role === 'user' ? 'brain.role.user' : hit.role === 'tool' ? 'brain.role.tool' : 'brain.role.assistant')
  return (
    <button
      type="button"
      id={hitOptionId(rowKey)}
      role="option"
      aria-selected={active}
      tabIndex={-1}
      className="press-row key-active"
      onClick={onSelect}
      onDoubleClick={onOpen}
      onContextMenu={onContextMenuFor(() => menuOf(
        <MenuItem onClick={onOpen}>{t('menu.openHere')}</MenuItem>,
        copyItem(splitHighlight(hit.snippet).map((seg) => seg.text).join(''), t('menu.copyPreview')),
      ))}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 8,
        width: '100%',
        minHeight: 44,
        padding: compact ? '9px 10px 10px 12px' : '10px 12px 12px 16px',
        border: 'none',
        background: active ? C.tintSoft : 'transparent',
        cursor: 'pointer',
        textAlign: 'left',
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="flex items-center" style={{ gap: 6, fontSize: 12, color: C.label3, marginBottom: 4 }}>
          <span>{who} · {fmtDate(hit.ts)}</span>
          {(hit.deleted || archived) && <span className="brain-sr"> · {t(hit.deleted ? 'brain.search.deletedBadge' : 'brain.search.archivedBadge')}</span>}
        </div>
        <div
          className={compact ? 'line-clamp-2' : 'line-clamp-3'}
          style={tool
            ? { fontFamily: FONT.mono, fontSize: 12.5, lineHeight: 1.45, color: C.label, background: C.cell2, borderRadius: R.field, padding: '6px 8px' }
            : { fontSize: compact ? 13.5 : 15, lineHeight: 1.45, color: C.label }}
        >
          {splitHighlight(hit.snippet).map((seg, i) => seg.mark
            ? <mark key={i} style={{ background: C.tintSoft, color: C.label, borderRadius: 3, padding: '0 1px' }}>{seg.text}</mark>
            : <span key={i}>{seg.text}</span>)}
        </div>
      </div>
      <ChevronRight size={15} style={{ flexShrink: 0, marginTop: 14, color: active ? C.tint : C.label3 }} />
    </button>
  )
}
