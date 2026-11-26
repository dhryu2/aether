/**
 * clientAuth — Bearer 헤더 모양. 토큰 없으면 빈 헤더. 질의에 token 없음.
 *   실행: npx tsx web/test/clientAuth.test.ts
 */
import { authHeaders, clearSetupToken, getClientToken, rememberSetupToken, setClientToken } from '../src/lib/clientAuth'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}

setClientToken(undefined)
check('토큰 없으면 getClientToken undefined', getClientToken() === undefined)
check('토큰 없으면 authHeaders 빈 객체', Object.keys(authHeaders()).length === 0)

setClientToken('abc.def.ghi')
check('토큰 있으면 getClientToken', getClientToken() === 'abc.def.ghi')
const h = authHeaders()
check('Authorization Bearer 접두', h.Authorization === 'Bearer abc.def.ghi')
check('헤더 칸은 Authorization 하나', Object.keys(h).length === 1)
check('질의 문자열에 token을 넣지 않는다(헤더만)', !('token' in h) && !String(h.Authorization).includes('?'))

setClientToken('')
check('빈 문자열 setClientToken은 헤더 없음', Object.keys(authHeaders()).length === 0)

// 첫 설정 일회용 값: 주소의 ?setup=값을 세션 저장소로 옮기고, 요청 헤더에 붙인다
const mem = new Map<string, string>()
const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) }
check('값이 없는 주소는 null을 돌려주고 헤더도 없다', rememberSetupToken('?a=1', storage) === null && !('X-Aether-Setup-Token' in authHeaders()))
check('값이 있으면 저장하고 나머지 질의를 남긴 주소를 돌려준다', rememberSetupToken('?setup=abc123&a=1', storage) === '?a=1')
check('저장된 값이 X-Aether-Setup-Token 헤더로 붙는다', authHeaders()['X-Aether-Setup-Token'] === 'abc123')
check('새로 고쳐 주소에 값이 없어도 저장된 값이 남는다', rememberSetupToken('', storage) === null && authHeaders()['X-Aether-Setup-Token'] === 'abc123')
setClientToken('jwt')
check('로그인 토큰과 함께 있어도 둘 다 붙는다', authHeaders().Authorization === 'Bearer jwt' && authHeaders()['X-Aether-Setup-Token'] === 'abc123')
clearSetupToken(storage)
check('지우면 헤더가 없다', !('X-Aether-Setup-Token' in authHeaders()))

setClientToken(undefined)
console.log(`\n${fail === 0 ? '✅' : '❌'} clientAuth: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
