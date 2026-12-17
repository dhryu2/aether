/**
 * clientAuth — 로그인 토큰은 들고 있지 않고(쿠키 인증) 설정 일회용 값만 헤더로 붙인다.
 *   실행: npx tsx web/test/clientAuth.test.ts
 */
import { authHeaders, clearSetupToken, rememberSetupToken } from '../src/lib/clientAuth'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}

check('설정 값이 없으면 authHeaders 빈 객체', Object.keys(authHeaders()).length === 0)

// 첫 설정 일회용 값: 주소의 ?setup=값을 세션 저장소로 옮기고, 요청 헤더에 붙인다
const mem = new Map<string, string>()
const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) }
check('값이 없는 주소는 null을 돌려주고 헤더도 없다', rememberSetupToken('?a=1', storage) === null && !('X-Aether-Setup-Token' in authHeaders()))
check('값이 있으면 저장하고 나머지 질의를 남긴 주소를 돌려준다', rememberSetupToken('?setup=abc123&a=1', storage) === '?a=1')
check('저장된 값이 X-Aether-Setup-Token 헤더로 붙는다', authHeaders()['X-Aether-Setup-Token'] === 'abc123')
check('새로 고쳐 주소에 값이 없어도 저장된 값이 남는다', rememberSetupToken('', storage) === null && authHeaders()['X-Aether-Setup-Token'] === 'abc123')
check('로그인 Bearer 헤더는 없다(쿠키 인증)', !('Authorization' in authHeaders()))
clearSetupToken(storage)
check('지우면 헤더가 없다', !('X-Aether-Setup-Token' in authHeaders()))

console.log(`\n${fail === 0 ? '✅' : '❌'} clientAuth: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
