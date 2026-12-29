/**
 * 다른 Aether 서버로 나가는 HTTP(확인, 로그인, 로그아웃, Bearer 요청과 토큰 회전).
 * 모든 요청은 redirect를 따라가지 않는다(Bearer·비밀번호가 다른 주소로 새지 않게).
 * 토큰·비밀번호·원격 응답 본문은 오류에도 로그에도 싣지 않는다.
 */
import os from "node:os";
import { REFRESH_TOKEN_HEADER, TOKEN_RESPONSE_HEADER } from "../../shared/http";
import type { RemoteRecord, RemoteStore } from "./store";

const TIMEOUT_MS = 5_000;
const LOGIN_TIMEOUT_MS = 15_000; // 원격의 bcrypt 비교 시간
// 중계 요청의 응답이 시작되기까지 기다리는 한도. 웹의 조회는 길어야 60초고, 변경 요청은 5분까지 기다린다.
const READ_START_MS = 65_000;
const WRITE_START_MS = 300_000;
const MAX_JSON_BYTES = 64 * 1024;
const USER_AGENT = `Aether-Hub/${os.hostname().replace(/[^\x20-\x7e]/g, "")}`;

export type RemoteErrorCode =
  | "invalid_url" | "duplicate" | "limit" | "self_server" | "not_aether" | "password_required"
  | "login_failed" | "login_locked" | "access_denied" | "unreachable" | "auth_required" | "not_found";

export class RemoteError extends Error {
  constructor(readonly code: RemoteErrorCode, readonly retryAfter?: string) {
    super(code);
  }
}

export type RemoteTokens = Pick<RemoteRecord, "accessToken" | "refreshToken">;

/** 본문을 상한까지만 읽어 JSON으로. 너무 크거나 JSON이 아니면 undefined. */
export async function readJson(res: Response, max = MAX_JSON_BYTES): Promise<any> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body ?? []) {
      size += chunk.byteLength;
      if (size > max) return undefined;
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

export function createRemoteClient(store: RemoteStore, fetchImpl: typeof fetch = fetch, readStartMs = READ_START_MS) {
  const refreshing = new Map<string, Promise<string>>();

  /** 연결 실패·시간 초과는 unreachable. */
  async function call(url: string, init: RequestInit = {}, timeoutMs = TIMEOUT_MS): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      return await fetchImpl(url, {
        ...init,
        redirect: "manual",
        headers: { "user-agent": USER_AGENT, ...(init.headers as Record<string, string> | undefined) },
        signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      });
    } catch {
      throw new RemoteError("unreachable");
    }
  }

  const reject = (res: Response): never => {
    void res.body?.cancel().catch(() => {});
    throw new RemoteError(res.status >= 500 ? "unreachable" : "not_aether");
  };

  /** 주소가 Aether 서버인지 확인한다. */
  async function probe(url: string, signal?: AbortSignal) {
    const res = await call(`${url}/api/health`, { signal });
    if (res.status !== 200) reject(res);
    const body = await readJson(res);
    if (body?.ok !== true || typeof body.serverVersion !== "string" || body.setup === true || !["off", "tailscale", "password"].includes(body.auth)) {
      throw new RemoteError("not_aether");
    }
    return {
      auth: body.auth as NonNullable<RemoteRecord["authMode"]>,
      version: typeof body.version === "string" ? body.version : body.serverVersion as string,
      instanceId: typeof body.instanceId === "string" ? body.instanceId as string : undefined,
    };
  }

  async function login(url: string, password: string): Promise<RemoteTokens> {
    const res = await call(`${url}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", [TOKEN_RESPONSE_HEADER]: "1" },
      body: JSON.stringify({ password }),
    }, LOGIN_TIMEOUT_MS);
    if (res.status === 200) {
      const body = await readJson(res);
      if (typeof body?.token !== "string" || typeof body.refreshToken !== "string") throw new RemoteError("login_failed");
      return { accessToken: body.token, refreshToken: body.refreshToken };
    }
    void res.body?.cancel().catch(() => {});
    if (res.status === 429) throw new RemoteError("login_locked", res.headers.get("retry-after") ?? undefined);
    if (res.status === 401 || res.status === 400) throw new RemoteError("login_failed");
    if (res.status === 403) throw new RemoteError("access_denied");
    return reject(res);
  }

  /** 비밀번호가 없는 모드에서 이 서버의 접근이 받아들여지는지 본다. */
  async function checkAccess(url: string): Promise<void> {
    const res = await call(`${url}/api/system/info`);
    if (res.status === 401 || res.status === 403) {
      void res.body?.cancel().catch(() => {});
      throw new RemoteError("access_denied");
    }
    if (res.status !== 200) reject(res);
    void res.body?.cancel().catch(() => {});
  }

  /** 원격의 로그인 기기 목록에서 지운다. 실패해도 조용히 넘어간다. */
  async function logout(url: string, tokens: RemoteTokens): Promise<void> {
    if (!tokens.accessToken && !tokens.refreshToken) return;
    try {
      const res = await call(`${url}/api/auth/logout`, {
        method: "POST",
        headers: {
          ...(tokens.accessToken ? { authorization: `Bearer ${tokens.accessToken}` } : {}),
          ...(tokens.refreshToken ? { [REFRESH_TOKEN_HEADER]: tokens.refreshToken } : {}),
        },
      });
      void res.body?.cancel().catch(() => {});
    } catch { /* 원격이 꺼져 있다 */ }
  }

  /** 주소가 같은 등록만 돌려준다. 그 사이 지워졌거나 주소가 바뀌었으면 not_found. */
  function current(id: string, url: string): RemoteRecord {
    const record = store.get(id);
    if (!record || record.url !== url) throw new RemoteError("not_found");
    return record;
  }

  /** 401을 받은 토큰을 새 토큰으로 바꾼다. 같은 서버의 동시 요청은 한 번의 회전을 함께 기다린다(refresh 토큰 재사용 탐지 방지). */
  function rotate(id: string, url: string, failed: string | undefined): Promise<string> {
    const running = refreshing.get(id);
    if (running) return running;
    const record = current(id, url);
    // 다른 요청이 이미 회전을 끝냈으면 그 토큰을 그대로 쓴다.
    if (record.accessToken && record.accessToken !== failed) return Promise.resolve(record.accessToken);
    const submitted = record.refreshToken;
    if (!submitted) {
      if (record.accessToken) store.update(id, { accessToken: undefined });
      return Promise.reject(new RemoteError("auth_required"));
    }
    const task = (async () => {
      const res = await call(`${url}/api/auth/refresh`, {
        method: "POST",
        headers: { [TOKEN_RESPONSE_HEADER]: "1", [REFRESH_TOKEN_HEADER]: submitted },
      });
      const body = res.ok ? await readJson(res) : void res.body?.cancel().catch(() => {});
      const now = current(id, url);
      // 그 사이 다시 로그인했으면 저장도 비우기도 하지 않는다.
      if (now.refreshToken !== submitted) {
        if (now.accessToken) return now.accessToken;
        throw new RemoteError("auth_required");
      }
      if ([401, 403, 404].includes(res.status)) {
        store.update(id, { accessToken: undefined, refreshToken: undefined });
        throw new RemoteError("auth_required");
      }
      if (typeof body?.token !== "string") throw new RemoteError("unreachable");
      store.update(id, { accessToken: body.token, refreshToken: typeof body.refreshToken === "string" ? body.refreshToken : submitted });
      return body.token as string;
    })().finally(() => refreshing.delete(id));
    refreshing.set(id, task);
    return task;
  }

  /**
   * 저장한 토큰을 붙여 보낸다. code 없는 401만 토큰 만료로 보고 회전한 뒤 한 번 더 보낸다
   * (code가 있는 401은 "틀린 비밀번호" 같은 답이라 그대로 돌려준다). 연결 실패는 unreachable.
   */
  async function send(id: string, path: string, init: { method: string; headers?: Record<string, string>; body?: Buffer; signal?: AbortSignal }): Promise<Response> {
    const record = store.get(id);
    if (!record) throw new RemoteError("not_found");
    const attempt = async (token: string | undefined): Promise<{ res: Response; expired: boolean }> => {
      let res: Response;
      // 머리글이 올 때까지만 잰다. 본문(SSE, 큰 다운로드)은 끊지 않는다.
      const start = new AbortController();
      const timer = setTimeout(() => start.abort(), init.method === "GET" || init.method === "HEAD" ? readStartMs : WRITE_START_MS);
      try {
        res = await fetchImpl(record.url + path, {
          ...init,
          signal: init.signal ? AbortSignal.any([init.signal, start.signal]) : start.signal,
          body: init.body as BodyInit | undefined,
          redirect: "manual",
          headers: { ...init.headers, ...(token ? { authorization: `Bearer ${token}` } : {}) },
        });
      } catch {
        throw new RemoteError("unreachable");
      } finally {
        clearTimeout(timer);
      }
      if (res.status !== 401) return { res, expired: false };
      const body = await readJson(res);
      if (typeof body?.code !== "string") return { res, expired: true };
      return { res: new Response(JSON.stringify(body), { status: 401, headers: res.headers }), expired: false };
    };
    const first = await attempt(record.accessToken);
    if (!first.expired) return first.res;
    const second = await attempt(await rotate(id, record.url, record.accessToken));
    if (second.expired) throw new RemoteError("auth_required");
    return second.res;
  }

  return { probe, login, checkAccess, logout, send };
}

export type RemoteClient = ReturnType<typeof createRemoteClient>;
