// 설정 > 서버의 「백업」 칸. DB 백업을 만들고, 복원을 예약한다(실제 교체는 다음 서버 시작 때).
// 결과는 토스트가 아니라 칸 안에 남긴다. 종류와 상태는 색이 아니라 글자로 표시한다.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArchiveRestore, DatabaseZap } from 'lucide-react'
import type { BackupItem, BackupListResponse, DbStats } from '@shared/http'
import { resolveApiUrl } from '../../lib/remoteTarget'
import { actions } from '../../lib/store'
import { api } from '../../lib/api'
import { bytes, fmtShortDateTime } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { C } from '../../design/tokens'
import { Button, EmptyState, Notice, NOTICE_TONE, Skeleton } from '../ui'
import { Group, GroupNote, GroupTitle, LoadFailed, Sep, SkeletonRows, ValueRow } from './parts'
import { rowMin, useNarrow } from './settingsLayout'

type State = { phase: 'loading' | 'failed' | 'ready'; data: BackupListResponse | null }
const at = (b: BackupItem) => fmtShortDateTime(Date.parse(b.createdAt))

export function BackupView() {
  const t = useT()
  const narrow = useNarrow()
  const [state, setState] = useState<State>({ phase: 'loading', data: null })
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [canceling, setCanceling] = useState(false)
  const [message, setMessage] = useState('')
  // 늦게 도착한 응답을 버리기 위한 번호(req()는 취소 신호를 받지 않는다).
  const seq = useRef(0)

  useEffect(() => {
    const mine = ++seq.current
    api.backups().then(
      (data) => { if (mine === seq.current) setState({ phase: 'ready', data }) },
      () => { if (mine === seq.current) setState({ phase: 'failed', data: null }) },
    )
  }, [attempt])

  const apply = useCallback((data: BackupListResponse) => { ++seq.current; setState({ phase: 'ready', data }) }, [])

  const create = async () => {
    setBusy(true)
    setMessage('')
    try {
      await api.createBackup()
      apply(await api.backups())
      setMessage(t('settings.backup.created'))
    } catch (e) {
      setMessage((e as { status?: number }).status === 409 ? t('settings.backup.busy') : t('settings.backup.createFailed'))
    } finally {
      setBusy(false)
    }
  }

  const askRestore = (b: BackupItem) => {
    actions.showConfirm({
      tone: 'danger',
      icon: ArchiveRestore,
      title: t('settings.backup.confirmTitle'),
      message: t('settings.backup.confirmMsg', { at: at(b) }),
      confirmLabel: t('settings.backup.confirmLabel'),
      onConfirm: async () => {
        setMessage('')
        // 실패는 확인 창이 받아 창 안에 보인다.
        apply(await api.scheduleRestore(b.id))
      },
    })
  }

  const cancel = async () => {
    if (canceling) return
    setCanceling(true)
    setMessage('')
    try {
      apply(await api.cancelRestore())
    } catch {
      setMessage(t('settings.backup.cancelFailed'))
    } finally {
      setCanceling(false)
    }
  }

  const data = state.data
  const pendingItem = data?.pending ? data.items.find((b) => b.id === data.pending!.id) : undefined
  const last = data?.last

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 }}>
      {/* 알릴 것이 없어도 낭독 자리는 남겨 두되, 묶음 간격만큼 되당겨 빈 틈이 보이지 않게 한다. */}
      <div role="status" aria-live="polite" style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: data?.pending || last ? 0 : -20 }}>
      {data?.pending && (
        <Notice {...NOTICE_TONE.info} fontSize={13}>
          <span className="flex items-center" style={{ gap: 12 }}>
            <span style={{ flex: 1, minWidth: 0 }}>{t('settings.backup.pending', { at: pendingItem ? at(pendingItem) : data.pending.id })}</span>
            <Button height={36} className="hit-44" busy={canceling} onClick={() => void cancel()} style={{ flexShrink: 0 }}>{t('settings.backup.cancel')}</Button>
          </span>
        </Notice>
      )}
      {last && (
        <Notice {...(last.ok ? NOTICE_TONE.info : NOTICE_TONE.warn)} fontSize={13}>
          {last.ok ? t('settings.backup.result.ok', { safety: last.safetyId ?? '' }) : t(`settings.backup.result.${last.code ?? 'io'}`)}
        </Notice>
      )}
      </div>

      <section>
        <Button
          tone="primary"
          height={44}
          onClick={create}
          busy={busy}
          disabled={!!data?.running}
          style={{ width: '100%' }}
        >
          {t('settings.backup.create')}
        </Button>
        <GroupNote>{t('settings.backup.note')}</GroupNote>
        <div role="status" aria-live="polite" style={{ fontSize: 13, color: C.label2, padding: message ? '8px 16px 0' : 0 }}>{message}</div>
      </section>

      <ExportAll />

      <DbSize blocked={busy || !!data?.running} />

      {state.phase === 'loading' && (
        <div aria-busy="true">
          <Group>
            {[0, 1, 2].map((i) => (
              <div key={i}>
                {i > 0 && <Sep />}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '14px 16px' }}>
                  <Skeleton width="60%" height={14} />
                  <Skeleton width="30%" height={12} />
                </div>
              </div>
            ))}
          </Group>
        </div>
      )}

      {state.phase === 'failed' && (
        <LoadFailed text={t('settings.backup.failed')} retryLabel={t('settings.backup.retry')} onRetry={() => { setState({ phase: 'loading', data: null }); setAttempt((n) => n + 1) }} />
      )}

      {data && data.items.length === 0 && <EmptyState title={t('settings.backup.empty')} color={C.label2} />}

      {data && data.items.length > 0 && (
        <section>
        <GroupTitle trailing={<span className="tabular-nums" style={{ fontSize: 13, color: C.label3 }}>{t('settings.backup.count', { n: data.items.length })}</span>}>
          {t('settings.backup.listTitle')}
        </GroupTitle>
        <Group>
          {data.items.map((b, i) => (
            <div key={b.id}>
              {i > 0 && <Sep />}
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '4px 16px' }}>
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2, padding: '8px 0' }}>
                  <span className="tabular-nums" style={{ fontSize: 15, color: C.label }}>{at(b)}</span>
                  <span className="tabular-nums" style={{ fontSize: 13, color: C.label2 }}>{t(`settings.backup.kind.${b.kind}`)} · {bytes(b.sizeBytes)}</span>
                </span>
                {data.pending?.id === b.id
                  ? <span style={{ fontSize: 13, fontWeight: 600, color: C.tint }}>{t('settings.backup.scheduled')}</span>
                  : <Button tone="gray" height={44} onClick={() => askRestore(b)}>{t('settings.backup.restore')}</Button>}
              </div>
            </div>
          ))}
        </Group>
        </section>
      )}
    </div>
  )
}

/** 모든 대화 기록 내보내기. 먼저 재확인을 받고, 파일은 브라우저가 링크로 직접 받는다(메모리에 올리지 않는다). */
function ExportAll() {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const download = async () => {
    setBusy(true)
    setError('')
    try {
      await api.checkExportAll()
      const link = document.createElement('a')
      link.href = resolveApiUrl('/api/system/export-all')
      link.download = ''
      document.body.appendChild(link)
      link.click()
      link.remove()
    } catch (e) {
      setError(t((e as { code?: string }).code === 'reauth_required' ? 'settings.backup.export.reauth' : 'settings.backup.export.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <Button tone="gray" height={44} onClick={download} busy={busy} style={{ width: '100%' }}>
        {t('settings.backup.export')}
      </Button>
      {error && <div role="alert" style={{ fontSize: 13, color: C.del, padding: '8px 16px 0' }}>{error}</div>}
      <GroupNote>{t('settings.backup.export.note')}</GroupNote>
    </section>
  )
}

/** DB 파일 크기와 수동 정리. 백업이 도는 동안(blocked)에는 정리하지 않는다. */
function DbSize({ blocked }: { blocked: boolean }) {
  const t = useT()
  const [stats, setStats] = useState<DbStats | 'failed' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    api.dbStats().then(
      (s) => { if (alive) setStats(s) },
      () => { if (alive) setStats('failed') },
    )
    return () => { alive = false }
  }, [attempt])

  const vacuum = async () => {
    setBusy(true)
    setResult(null)
    try {
      const r = await api.vacuumDb()
      setStats(r.stats)
      setResult({ ok: true, text: t('settings.backup.db.done', { before: bytes(r.beforeBytes), after: bytes(r.afterBytes) }) })
    } catch (e) {
      setResult({ ok: false, text: t((e as { status?: number }).status === 409 ? 'settings.backup.busy' : 'settings.backup.db.failed') })
    } finally {
      setBusy(false)
    }
  }

  const ask = () => actions.showConfirm({
    tone: 'warn',
    icon: DatabaseZap,
    title: t('settings.backup.db.confirmTitle'),
    message: t('settings.backup.db.confirmMsg'),
    confirmLabel: t('settings.backup.db.vacuum'),
    onConfirm: vacuum,
  })

  return (
    <section>
      <GroupTitle>{t('settings.backup.db.title')}</GroupTitle>
      {stats === null && <SkeletonRows count={3} />}
      {stats === 'failed' && (
        <LoadFailed text={t('settings.backup.db.loadFailed')} retryLabel={t('settings.backup.retry')} onRetry={() => { setStats(null); setAttempt((n) => n + 1) }} />
      )}
      {stats !== null && stats !== 'failed' && (
        <>
          <Group>
            <ValueRow label={t('settings.backup.db.size')} value={bytes(stats.dbBytes)} />
            <Sep />
            <ValueRow label={t('settings.backup.db.wal')} value={bytes(stats.walBytes)} />
            <Sep />
            <ValueRow label={t('settings.backup.db.free')} value={bytes(stats.freelistBytes)} />
          </Group>
          <Button tone="gray" height={44} onClick={ask} busy={busy} disabled={blocked} style={{ width: '100%', marginTop: 8 }}>
            {t('settings.backup.db.vacuum')}
          </Button>
          <GroupNote>{t('settings.backup.db.note')}</GroupNote>
          <div role={result && !result.ok ? 'alert' : 'status'} aria-live="polite" style={{ fontSize: 13, color: C.label2, padding: result ? '8px 16px 0' : 0 }}>{result?.text}</div>
        </>
      )}
    </section>
  )
}
