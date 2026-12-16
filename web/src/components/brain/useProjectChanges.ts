// 프로젝트 패널이 보는 세션의 변경 사항을 읽는다. 헤더(프로젝트 이름, 브랜치)와 「변경」 탭이 한 번만 읽고 나눠 쓴다.
//   세션이 바뀌면 바로, 세션의 마지막 활동이나 확인 상태가 바뀌면 800ms 디바운스로 다시 읽는다.
//   요청마다 순번을 매겨, 세션을 옮긴 뒤에 도착한 이전 세션의 응답은 버린다.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProjectChangesResponse } from '@shared/project'
import { api } from '../../lib/api'
import { chromeRoomId, chromeSessionId, useStore } from '../../lib/store'

const DEBOUNCE_MS = 800

export type ProjectChanges = {
  /** 지금 포커스된 칸의 방 id. 입력창 채우기가 이 id를 쓴다. */
  roomId: string | null
  /** 지금 포커스된 칸의 실행 세션 id. 세션이 없으면 null. */
  execId: string | null
  /** 이 세션의 마지막 응답. 다른 세션의 응답은 들어오지 않는다. */
  data: ProjectChangesResponse | null
  /** 응답을 기다리는 중(첫 읽기 포함). */
  loading: boolean
  /** 마지막 읽기가 실패했다. 이전 응답이 있으면 data는 그대로 남는다. */
  failed: boolean
  /** 응답이 올 때마다 오른다. diff 본문이 다시 읽을 때를 알아챈다. */
  rev: number
  reload: () => Promise<void>
}

export function useProjectChanges(): ProjectChanges {
  const s = useStore()
  const roomId = chromeRoomId(s)
  const execId = chromeSessionId(s)
  const sess = execId ? s.sessions.find((x) => x.id === execId) : undefined
  const stamp = `${sess?.lastActivityAt ?? 0}:${sess?.attention ?? ''}`

  const [got, setGot] = useState<{ id: string; res: ProjectChangesResponse } | null>(null)
  const [loading, setLoading] = useState(false)
  const [failedId, setFailedId] = useState<string | null>(null)
  const [rev, setRev] = useState(0)
  const seq = useRef(0)
  const lastId = useRef<string | null>(null)

  const reload = useCallback(async () => {
    if (!execId) return
    const n = ++seq.current
    setLoading(true)
    try {
      const res = await api.projectChanges(execId)
      if (n !== seq.current) return
      setGot({ id: execId, res })
      setFailedId(null)
      setRev((v) => v + 1)
    } catch {
      if (n === seq.current) setFailedId(execId)
    } finally {
      if (n === seq.current) setLoading(false)
    }
  }, [execId])

  useEffect(() => {
    if (!execId) {
      seq.current++ // 날아가는 응답을 버린다
      lastId.current = null
      return
    }
    // 세션이 바뀐 첫 읽기는 바로, 그 뒤 활동 변화는 디바운스로 읽는다.
    const first = lastId.current !== execId
    lastId.current = execId
    const timer = setTimeout(() => void reload(), first ? 0 : DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [execId, stamp, reload])

  const data = got && got.id === execId ? got.res : null
  const failed = failedId === execId
  return { roomId, execId, data, loading: !!execId && (loading || (!data && !failed)), failed, rev, reload }
}
