// 여러 AI 동시 실행 결과 비교 창 — 팬아웃 묶음이나 임의 2~4개 세션의 검토 요약을 나란히 비교한다.
import { useEffect, useMemo, useState } from 'react'
import { Columns2, X } from 'lucide-react'
import type { ReviewDetailResponse } from '@shared/brain'
import { api } from '../../lib/api'
import { loadFanoutGroups } from '../../lib/fanoutStart'
import { actions, providerName, useStore } from '../../lib/store'
import { useEscape, useScrimClose } from '../../lib/hooks'
import { useT } from '../../lib/i18n'
import { C, FONT, R, SH, Z, alpha } from '../../design/tokens'
import { Button, IconButton, Skeleton } from '../ui'

export function CompareSheet({ onClose }: { onClose: () => void }) {
  const s = useStore()
  const t = useT()
  useEscape(true, onClose)
  const scrim = useScrimClose(onClose)

  const fanoutGroups = useMemo(() => loadFanoutGroups(), [])
  const latestFanout = useMemo(() => {
    const valid = new Set(s.sessions.map((x) => x.id))
    for (const g of fanoutGroups) {
      const ids = g.sessionIds.filter((id) => valid.has(id))
      if (ids.length >= 2) return { ...g, sessionIds: ids.slice(0, 4) }
    }
    return null
  }, [fanoutGroups, s.sessions])

  // 후보 목록: 보관하지 않은 최근 세션 20개 + 최신 팬아웃 세션 합집합
  const candidates = useMemo(() => {
    const map = new Map<string, { id: string; title: string; provider: string }>()
    const recent = s.sessions
      .filter((x) => !x.archivedAt)
      .sort((a, b) => (b.lastActivityAt ?? b.createdAt) - (a.lastActivityAt ?? a.createdAt))
      .slice(0, 20)
    for (const sess of recent) {
      map.set(sess.id, { id: sess.id, title: sess.displayName || t('brain.review.untitled'), provider: sess.provider })
    }
    if (latestFanout) {
      for (const id of latestFanout.sessionIds) {
        if (map.has(id)) continue
        const sess = s.sessions.find((x) => x.id === id)
        if (sess) map.set(id, { id, title: sess.displayName || t('brain.review.untitled'), provider: sess.provider })
      }
    }
    return [...map.values()]
  }, [latestFanout, s.sessions, t])

  const [picked, setPicked] = useState<string[]>(() => {
    if (latestFanout) return latestFanout.sessionIds
    return candidates.slice(0, 2).map((c) => c.id)
  })
  const [details, setDetails] = useState<Record<string, ReviewDetailResponse | 'loading' | 'error'>>({})

  useEffect(() => {
    let alive = true
    for (const id of picked) {
      if (details[id] && details[id] !== 'error') continue
      setDetails((cur) => ({ ...cur, [id]: 'loading' }))
      api
        .reviewDetail(id, false)
        .then((res) => {
          if (alive) setDetails((cur) => ({ ...cur, [id]: res }))
        })
        .catch(() => {
          if (alive) setDetails((cur) => ({ ...cur, [id]: 'error' }))
        })
    }
    return () => {
      alive = false
    }
  }, [picked]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: string) => {
    setPicked((cur) => {
      if (cur.includes(id)) return cur.filter((x) => x !== id)
      if (cur.length >= 4) return [...cur.slice(1), id]
      return [...cur, id]
    })
  }

  // 둘 이상 세션이 공통으로 고친 파일 표시
  const sharedFiles = useMemo(() => {
    const counts = new Map<string, number>()
    for (const id of picked) {
      const d = details[id]
      if (!d || typeof d === 'string') continue
      const unique = new Set(d.changedFiles.map((f) => f.path))
      for (const p of unique) counts.set(p, (counts.get(p) ?? 0) + 1)
    }
    return new Set([...counts.entries()].filter(([, n]) => n >= 2).map(([p]) => p))
  }, [picked, details])

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: Z.root.brain + 10, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: s.isNarrow ? 8 : 24 }}>
      <div style={{ position: 'absolute', inset: 0, background: alpha.ink(0.4) }} {...scrim} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('brain.compare.title')}
        style={{
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          width: s.isNarrow ? '100%' : 'min(1120px, 94vw)',
          height: s.isNarrow ? '92vh' : 'min(84vh, 800px)',
          borderRadius: R.modal,
          background: C.bg,
          border: `0.5px solid ${C.sep}`,
          boxShadow: SH.sheet,
          overflow: 'hidden',
        }}
      >
        <header className="flex items-center justify-between" style={{ padding: '14px 16px', background: C.cell, borderBottom: `0.5px solid ${C.sep}`, gap: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: C.label }}>{t('brain.compare.title')}</h2>
            <div style={{ fontSize: 12, color: C.label3, marginTop: 2 }}>{t('brain.compare.pickHint')}</div>
          </div>
          <div className="flex items-center" style={{ gap: 8 }}>
            {latestFanout && (
              <Button tone="gray" height={32} paddingX={12} fontSize={12.5} onClick={() => setPicked(latestFanout.sessionIds)}>
                {t('brain.compare.fanoutPreset')}
              </Button>
            )}
            <IconButton type="button" label={t('common.close')} size={32} color={C.label} onClick={onClose} className="hit-44">
              <X size={16} />
            </IconButton>
          </div>
        </header>

        {/* 비교 대상 세션 칩 선택 줄 */}
        <div className="flex flex-wrap items-center" style={{ gap: 6, padding: '10px 16px', background: C.cell2, borderBottom: `0.5px solid ${C.sep}` }}>
          {candidates.map((c) => {
            const on = picked.includes(c.id)
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => toggle(c.id)}
                className="press"
                style={{
                  minHeight: 30,
                  padding: '0 10px',
                  borderRadius: R.full,
                  border: `0.5px solid ${on ? C.tintBorder : C.sep}`,
                  background: on ? C.tintSoft : C.cell,
                  color: on ? C.tint : C.label2,
                  fontSize: 12.5,
                  fontWeight: on ? 600 : 500,
                  cursor: 'pointer',
                }}
              >
                {c.provider ? `${providerName(s, c.provider)} · ` : ''}{c.title}
              </button>
            )
          })}
        </div>

        {/* 나란히 비교 그리드 */}
        <div className="scroll-area flex-1 overflow-auto" style={{ padding: 16 }}>
          {sharedFiles.size > 0 && (
            <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: R.field, background: C.tintSoft, border: `0.5px solid ${C.tintBorder}`, fontSize: 12.5, color: C.tint }}>
              <strong>{t('brain.compare.sharedFiles')}:</strong>{' '}
              <span className="font-mono">{[...sharedFiles].join(', ')}</span>
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.max(1, s.isNarrow ? 1 : picked.length)}, minmax(240px, 1fr))`, gap: 12 }}>
            {picked.map((id) => {
              const sess = s.sessions.find((x) => x.id === id)
              const d = details[id]
              const status = d && typeof d !== 'string' ? (d.turnFailed === 'failed' ? 'failed' : d.turnFailed === 'interrupted' ? 'interrupted' : 'ok') : null
              return (
                <section
                  key={id}
                  style={{
                    background: C.cell,
                    border: `0.5px solid ${C.sep}`,
                    borderRadius: 16,
                    padding: 14,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    minWidth: 0,
                  }}
                >
                  <div className="flex items-start justify-between" style={{ gap: 8 }}>
                    <div className="min-w-0 flex-1">
                      <div style={{ fontSize: 11.5, fontWeight: 600, color: C.tint }}>
                        {sess ? providerName(s, sess.provider) : ''}
                      </div>
                      <div className="truncate" style={{ fontSize: 15, fontWeight: 700, color: C.label }}>
                        {sess?.displayName || t('brain.review.untitled')}
                      </div>
                    </div>
                    {status && (
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 600,
                          padding: '2px 8px',
                          borderRadius: R.full,
                          background: status === 'ok' ? C.okSoft : C.delSoft,
                          color: status === 'ok' ? C.ok : C.del,
                          flexShrink: 0,
                        }}
                      >
                        {t(status === 'ok' ? 'brain.compare.statusOk' : status === 'failed' ? 'brain.compare.statusFailed' : 'brain.compare.statusInterrupted')}
                      </span>
                    )}
                  </div>

                  {!d || d === 'loading' ? (
                    <div className="flex flex-col" style={{ gap: 8 }}>
                      <Skeleton width="80%" height={16} />
                      <Skeleton width="100%" height={48} radius={R.field} />
                    </div>
                  ) : d === 'error' ? (
                    <div style={{ fontSize: 13, color: C.del }}>{t('brain.review.detailFailed')}</div>
                  ) : (
                    <>
                      <div className="flex flex-wrap" style={{ gap: 8, fontSize: 12.5, color: C.label2 }}>
                        <span>{t('brain.review.files', { n: d.changedFiles.length })}</span>
                        <span>·</span>
                        <span style={{ color: d.failedCommands.length > 0 ? C.del : C.label2 }}>{t('brain.review.failures', { n: d.failedCommands.length })}</span>
                        <span>·</span>
                        <span>{t('brain.review.todos', { n: d.openTodos.length })}</span>
                      </div>

                      <div className="flex flex-col" style={{ gap: 4 }}>
                        {d.changedFiles.length === 0 ? (
                          <div style={{ fontSize: 12.5, color: C.label3 }}>{t('brain.compare.noFiles')}</div>
                        ) : (
                          d.changedFiles.map((f) => {
                            const shared = sharedFiles.has(f.path)
                            return (
                              <div
                                key={f.path}
                                className="truncate font-mono"
                                title={f.path}
                                style={{
                                  fontSize: 12,
                                  padding: '5px 8px',
                                  borderRadius: 8,
                                  background: shared ? C.tintSoft : C.cell2,
                                  color: shared ? C.tint : C.label,
                                }}
                              >
                                {f.path}
                              </div>
                            )
                          })
                        )}
                      </div>

                      {d.failedCommands.length > 0 && (
                        <div style={{ fontSize: 12, color: C.del, background: C.delSoft, borderRadius: 8, padding: '6px 8px', fontFamily: FONT.mono, overflowWrap: 'anywhere' }}>
                          {d.failedCommands[0].text}
                        </div>
                      )}

                      <div className="flex" style={{ gap: 6, marginTop: 'auto', paddingTop: 6 }}>
                        <Button tone="gray" height={34} grow onClick={() => { onClose(); actions.selectSession(`dm:${id}`) }}>
                          {t('brain.review.openSession')}
                        </Button>
                        {!s.isNarrow && (
                          <IconButton
                            type="button"
                            label={t('nav.topbar.openBeside')}
                            title={t('nav.topbar.openBeside')}
                            size={34}
                            color={C.label2}
                            onClick={() => { onClose(); actions.openBeside(`dm:${id}`) }}
                          >
                            <Columns2 size={15} />
                          </IconButton>
                        )}
                      </div>
                    </>
                  )}
                </section>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
