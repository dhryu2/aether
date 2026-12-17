// 패스키(WebAuthn) 브라우저 쪽 변환. 서버는 바이너리를 base64url 문자열로 주고받고, 브라우저 API는 ArrayBuffer를 쓴다.
import type {
  PasskeyAssertionCredentialJSON,
  PasskeyCreationOptionsJSON,
  PasskeyDescriptorJSON,
  PasskeyRegistrationCredentialJSON,
  PasskeyRequestOptionsJSON,
} from '@shared/http'

/** 보안 연결이고 브라우저가 WebAuthn을 지원할 때만 true. */
export function passkeySupported(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && typeof window.PublicKeyCredential === 'function'
}

/** 사용자가 인증 창을 닫거나 거절했는지. 이 경우는 오류 문구 없이 조용히 끝낸다. */
export function isPasskeyCancel(e: unknown): boolean {
  const name = (e as { name?: unknown } | null)?.name
  return name === 'NotAllowedError' || name === 'AbortError'
}

export function b64urlEncode(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function b64urlDecode(s: string): ArrayBuffer {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out.buffer
}

const descriptors = (list?: PasskeyDescriptorJSON[]): PublicKeyCredentialDescriptor[] | undefined =>
  list?.map((d) => ({ type: d.type, id: b64urlDecode(d.id), ...(d.transports ? { transports: d.transports as AuthenticatorTransport[] } : {}) }))

/** 등록 옵션(JSON) → navigator.credentials.create에 넣을 객체. */
export function toCreationOptions(o: PasskeyCreationOptionsJSON): PublicKeyCredentialCreationOptions {
  return {
    ...o,
    challenge: b64urlDecode(o.challenge),
    user: { ...o.user, id: b64urlDecode(o.user.id) },
    excludeCredentials: descriptors(o.excludeCredentials),
  } as PublicKeyCredentialCreationOptions
}

/** 인증 옵션(JSON) → navigator.credentials.get에 넣을 객체. */
export function toRequestOptions(o: PasskeyRequestOptionsJSON): PublicKeyCredentialRequestOptions {
  return {
    ...o,
    challenge: b64urlDecode(o.challenge),
    allowCredentials: descriptors(o.allowCredentials),
  } as PublicKeyCredentialRequestOptions
}

/** create() 결과 → 서버로 보낼 JSON. */
export function registrationToJSON(cred: PublicKeyCredential): PasskeyRegistrationCredentialJSON {
  const r = cred.response as AuthenticatorAttestationResponse
  const transports = typeof r.getTransports === 'function' ? r.getTransports() : undefined
  return {
    id: cred.id,
    rawId: b64urlEncode(cred.rawId),
    type: 'public-key',
    response: {
      clientDataJSON: b64urlEncode(r.clientDataJSON),
      attestationObject: b64urlEncode(r.attestationObject),
      ...(transports ? { transports } : {}),
    },
    clientExtensionResults: cred.getClientExtensionResults() as Record<string, unknown>,
    ...(cred.authenticatorAttachment ? { authenticatorAttachment: cred.authenticatorAttachment } : {}),
  }
}

/** get() 결과 → 서버로 보낼 JSON. */
export function assertionToJSON(cred: PublicKeyCredential): PasskeyAssertionCredentialJSON {
  const r = cred.response as AuthenticatorAssertionResponse
  return {
    id: cred.id,
    rawId: b64urlEncode(cred.rawId),
    type: 'public-key',
    response: {
      clientDataJSON: b64urlEncode(r.clientDataJSON),
      authenticatorData: b64urlEncode(r.authenticatorData),
      signature: b64urlEncode(r.signature),
      ...(r.userHandle ? { userHandle: b64urlEncode(r.userHandle) } : {}),
    },
    clientExtensionResults: cred.getClientExtensionResults() as Record<string, unknown>,
    ...(cred.authenticatorAttachment ? { authenticatorAttachment: cred.authenticatorAttachment } : {}),
  }
}

/** 옵션으로 패스키를 만든다. 취소하면 isPasskeyCancel이 true인 오류를 던진다. */
export async function createPasskey(options: PasskeyCreationOptionsJSON): Promise<PasskeyRegistrationCredentialJSON> {
  const cred = await navigator.credentials.create({ publicKey: toCreationOptions(options) })
  if (!cred) throw new DOMException('no credential', 'NotAllowedError')
  return registrationToJSON(cred as PublicKeyCredential)
}

/** 옵션으로 패스키 서명을 받는다. 취소하면 isPasskeyCancel이 true인 오류를 던진다. */
export async function getPasskey(options: PasskeyRequestOptionsJSON): Promise<PasskeyAssertionCredentialJSON> {
  const cred = await navigator.credentials.get({ publicKey: toRequestOptions(options) })
  if (!cred) throw new DOMException('no credential', 'NotAllowedError')
  return assertionToJSON(cred as PublicKeyCredential)
}
