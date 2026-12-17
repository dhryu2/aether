/**
 * webauthn — base64url 왕복, 옵션 변환, 결과 JSON 변환(가짜 객체).
 *   실행: npx tsx web/test/webauthn.test.ts
 */
import { assertionToJSON, b64urlDecode, b64urlEncode, isPasskeyCancel, registrationToJSON, toCreationOptions, toRequestOptions } from '../src/lib/webauthn'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}
const buf = (...n: number[]) => new Uint8Array(n).buffer
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')

// base64url: 패딩·+·/ 없이 왕복
const raw = new Uint8Array([251, 255, 254, 0, 1, 2, 250])
const enc = b64urlEncode(raw)
check('인코딩에 + / = 없음', !/[+/=]/.test(enc), enc)
check('왕복', hex(b64urlDecode(enc)) === hex(raw.buffer))
check('빈 값 왕복', b64urlEncode(b64urlDecode('')) === '')

// 옵션 변환
const c = toCreationOptions({
  challenge: b64urlEncode(buf(1, 2, 3)),
  rp: { id: 'example.ts.net', name: 'Aether' },
  user: { id: b64urlEncode(buf(9, 8)), name: 'owner', displayName: 'owner' },
  pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  excludeCredentials: [{ id: b64urlEncode(buf(7)), type: 'public-key', transports: ['internal'] }],
})
check('등록: challenge가 바이너리', hex(c.challenge as ArrayBuffer) === '010203')
check('등록: user.id가 바이너리', hex(c.user.id as ArrayBuffer) === '0908')
check('등록: exclude id가 바이너리·transports 유지', hex(c.excludeCredentials![0].id as ArrayBuffer) === '07' && c.excludeCredentials![0].transports![0] === 'internal')
check('등록: 그 밖의 필드 유지', c.rp.id === 'example.ts.net' && c.pubKeyCredParams[0].alg === -7)
const g = toRequestOptions({ challenge: b64urlEncode(buf(5)), rpId: 'example.ts.net', allowCredentials: [{ id: b64urlEncode(buf(4, 4)), type: 'public-key' }], userVerification: 'preferred' })
check('인증: challenge·allow id가 바이너리', hex(g.challenge as ArrayBuffer) === '05' && hex(g.allowCredentials![0].id as ArrayBuffer) === '0404')
check('인증: allowCredentials 없으면 undefined', toRequestOptions({ challenge: b64urlEncode(buf(1)) }).allowCredentials === undefined)

// 결과 변환
const base = { id: 'abc', rawId: buf(1, 2), type: 'public-key', authenticatorAttachment: 'platform', getClientExtensionResults: () => ({ credProps: { rk: true } }) }
const reg = registrationToJSON({ ...base, response: { clientDataJSON: buf(3), attestationObject: buf(4), getTransports: () => ['internal', 'hybrid'] } } as unknown as PublicKeyCredential)
check('등록 결과: 바이너리가 base64url', reg.rawId === b64urlEncode(buf(1, 2)) && reg.response.clientDataJSON === b64urlEncode(buf(3)) && reg.response.attestationObject === b64urlEncode(buf(4)))
check('등록 결과: transports·attachment·extension', reg.response.transports?.join() === 'internal,hybrid' && reg.authenticatorAttachment === 'platform' && (reg.clientExtensionResults as { credProps: unknown }).credProps !== undefined)
const regNo = registrationToJSON({ ...base, authenticatorAttachment: null, response: { clientDataJSON: buf(3), attestationObject: buf(4) } } as unknown as PublicKeyCredential)
check('등록 결과: getTransports 없으면 transports 생략', !('transports' in regNo.response) && !('authenticatorAttachment' in regNo))
const as = assertionToJSON({ ...base, response: { clientDataJSON: buf(3), authenticatorData: buf(5), signature: buf(6), userHandle: buf(7) } } as unknown as PublicKeyCredential)
check('인증 결과: 모든 필드 변환', as.response.authenticatorData === b64urlEncode(buf(5)) && as.response.signature === b64urlEncode(buf(6)) && as.response.userHandle === b64urlEncode(buf(7)))
const asNo = assertionToJSON({ ...base, response: { clientDataJSON: buf(3), authenticatorData: buf(5), signature: buf(6), userHandle: null } } as unknown as PublicKeyCredential)
check('인증 결과: userHandle 없으면 생략', !('userHandle' in asNo.response))

// 취소 판별
check('NotAllowedError는 취소', isPasskeyCancel({ name: 'NotAllowedError' }))
check('AbortError는 취소', isPasskeyCancel({ name: 'AbortError' }))
check('다른 오류는 취소 아님', !isPasskeyCancel({ name: 'SecurityError' }) && !isPasskeyCancel(null))

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
