// 서버가 패스키를 받을 수 있고(status) 이 브라우저도 쓸 수 있을 때만 true. 조회 실패는 조용히 false.
import { useEffect, useState } from 'react'
import { api } from './api'
import { passkeySupported } from './webauthn'

export function usePasskeyAvailable(enabled = true): boolean {
  const [ok, setOk] = useState(false)
  useEffect(() => {
    if (!enabled || !passkeySupported()) return
    let alive = true
    api.passkeyStatus().then((s) => alive && setOk(s.available && s.supportedOrigin), () => {})
    return () => { alive = false }
  }, [enabled])
  return ok
}
