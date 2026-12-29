// 서버가 패스키를 받을 수 있고(status) 이 브라우저도 쓸 수 있을 때만 true. 조회 실패는 조용히 false.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { api } from './api'
import { passkeySupported } from './webauthn'
import { getActiveRemoteId, subscribeActiveRemote } from './remoteTarget'

/** 패스키는 접속 주소에 묶여 중계로는 못 쓴다. hub는 주 서버 로그인 화면처럼 보는 서버와 무관한 자리다. */
export function usePasskeyAvailable(enabled = true, hub = false): boolean {
  const [ok, setOk] = useState(false)
  const remote = useSyncExternalStore(subscribeActiveRemote, getActiveRemoteId)
  useEffect(() => {
    if (!enabled || !passkeySupported()) return
    let alive = true
    api.passkeyStatus().then((s) => alive && setOk(s.available && s.supportedOrigin), () => {})
    return () => { alive = false }
  }, [enabled])
  return ok && (hub || !remote)
}
