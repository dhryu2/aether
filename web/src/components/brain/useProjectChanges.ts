// 프로젝트 패널이 보는 대상(세션 또는 폴더)의 변경 사항을 읽는다. 헤더(프로젝트 이름, 브랜치)와 「변경」 탭이 한 번만 읽고 나눠 쓴다.
//   대상이 바뀌면 바로, 연결된 세션의 마지막 활동이나 확인 상태가 바뀌면 800ms 디바운스로 다시 읽는다.
//   요청마다 순번을 매겨, 대상을 옮긴 뒤에 도착한 이전 대상의 응답은 버린다.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectChangesResponse } from '@shared/project'
import { projectTargetApi, targetKey, type ProjectTarget } from '../../lib/projectTarget'
import { chromeRoomId, chromeSessionId, useStore } from '../../lib/store'

const DEBOUNCE_MS = 800

export type ProjectChanges = {
  /** 현재 패널이 보고 있는 대상(세션 또는 폴더). 없으면 null. */
  target: ProjectTarget | null
  /** 대상 식별 키(하위 뷰 리마운트 키로 쓴다). */
  key: string
  /** 입력창 채우기에 쓰는 방 id. */
  roomId: string | null
  /** 연결된 실행 세션 id. 세션이 없는 폴더면 null. */
  execId: string | null
  /** 이 대상의 마지막 응답. 다른 대상의 응답은 들어오지 않는다. */
  data: ProjectChangesResponse | null
  /** 응답을 기다리는 중(첫 읽기 포함). */
  loading: boolean
  /** 마지막 읽기가 실패했다. 이전 응답이 있으면 data는 그대로 남는다. */
  failed: boolean
  /** 응답이 올 때마다 오른다. diff 본문이 다시 읽을 때를 알아챈다. */
  rev: number
  reload: () => Promise<void>
}

export function useProjectChanges(overrideTarget?: ProjectTarget | null): ProjectChanges {
  const s = useStore()
  const chromeRoom = chromeRoomId(s)
  const chromeExec = chromeSessionId(s)

  const target = useMemo<ProjectTarget | null>(() => {
    if (overrideTarget !== undefined) return overrideTarget
    if (!chromeExec) return null
    const sess = s.sessions.find((x) => x.id === chromeExec)
    return { kind: 'session', execId: chromeExec, roomId: chromeRoom, folderPath: sess?.cwd }
  }, [overrideTarget, chromeExec, chromeRoom, s.sessions])

  const key = targetKey(target)
  const execId = target?.execId ?? null
  const roomId = target?.roomId ?? null
  const sess = execId ? s.sessions.find((x) => x.id === execId) : undefined
  const stamp = `${sess?.lastActivityAt ?? 0}:${sess?.attention ?? ''}`

  const [got, setGot] = useState<{ key: string; res: ProjectChangesResponse } | null>(null)
  const [loading, setLoading] = useState(false)
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const [rev, setRev] = useState(0)
  const seq = useRef(0)
  const lastKey = useRef<string>('')
  const targetRef = useRef(target)
  useEffect(() => { targetRef.current = target }, [target])

  const reload = useCallback(async () => {
    const cur = targetRef.current
    if (!cur) return
    const curKey = targetKey(cur)
    const n = ++seq.current
    setLoading(true)
    try {
      const res = await projectTargetApi.changes(cur)
      if (n !== seq.current) return
      setGot({ key: curKey, res })
      setFailedKey(null)
      setRev((v) => v + 1)
    } catch {
      if (n === seq.current) setFailedKey(curKey)
    } finally {
      if (n === seq.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!key) {
      seq.current++ // 날아가는 응답을 버린다
      lastKey.current = ''
      return
    }
    // 대상이 바뀐 첫 읽기는 바로, 그 뒤 활동 변화는 디바운스로 읽는다.
    const first = lastKey.current !== key
    lastKey.current = key
    const timer = setTimeout(() => void reload(), first ? 0 : DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [key, stamp, reload])

  const data = got && got.key === key ? got.res : null
  const failed = !!key && failedKey === key
  return { target, key, roomId, execId, data, loading: !!key && (loading || (!data && !failed)), failed, rev, reload }
}
