/**
 * 다른 Aether 서버 관리와 중계(인증 게이트 뒤 mount).
 *   GET /api/remotes · POST /api/remotes · PATCH·DELETE /api/remotes/:id · POST /api/remotes/:id/check → crudRouter(전역 json 뒤)
 *   ALL /api/remotes/:id/proxy/api/...  → proxyRouter(전역 json 앞. 본문을 바이트 그대로 넘긴다)
 * 원격의 401은 그대로 내지 않는다. 브라우저가 이 서버의 로그인 만료로 착각하기 때문이다.
 */
import { randomUUID } from "node:crypto";
import os from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import express, { Router, type Request, type Response as ExpressResponse } from "express";
import { config } from "../config";
import { registerLiveStream } from "../auth/liveStreams";
import { endIfRevoked } from "../middleware/auth";
import { rejectRequest } from "../observability/http";
import { st } from "../i18n";
import { TOKEN_RESPONSE_HEADER, type RemoteServersResponse } from "../../shared/http";
import { RemoteError, readJson, type RemoteClient, type RemoteErrorCode, type RemoteTokens } from "../remotes/client";
import type { RemoteMonitor } from "../remotes/monitor";
import { MAX_REMOTES, normalizeRemoteUrl, type RemoteRecord, type RemoteStore } from "../remotes/store";

const NAME_MAX = 60;
const STATUS: Record<RemoteErrorCode, number> = {
  invalid_url: 400, duplicate: 409, limit: 409, self_server: 400, not_aether: 400, password_required: 400,
  login_failed: 400, login_locked: 429, access_denied: 400, unreachable: 502, auth_required: 502, not_found: 404,
};

/** 원격으로 넘기는 요청 머리글. 쿠키·출처·홉별 머리글은 넘기지 않는다. */
const REQUEST_HEADERS = ["content-type", "accept", "accept-language", "user-agent", "range", "if-none-match", "if-modified-since", "if-range", "last-event-id"];
/** 브라우저로 돌려주는 응답 머리글. set-cookie·location·CSP 같은 것은 버린다. */
const RESPONSE_HEADERS = ["content-type", "content-disposition", "cache-control", "etag", "last-modified", "retry-after", "content-range", "accept-ranges"];
/** 응답에 새 토큰이 실리는 요청. 이 서버가 토큰을 받아 저장하고 브라우저에는 빼고 준다. */
const TOKEN_PATHS = ["/api/auth/password", "/api/auth/devices/sign-out-others"];

/** 응답 본문은 { error, code }. 5xx는 원격 쪽 사정이라 이 서버의 오류 기록에 넣지 않는다. */
function fail(res: ExpressResponse, status: number, code: string, message = st(`routes.remotes.${code}`)): void {
  const body = { error: message, code };
  if (status < 500) return void rejectRequest(res, status, body);
  res.locals.errorOrigin = "external_environment";
  res.status(status).json(body);
}

function failWith(res: ExpressResponse, error: unknown): void {
  if (!(error instanceof RemoteError)) throw error;
  if (error.retryAfter) res.set("Retry-After", error.retryAfter);
  fail(res, STATUS[error.code], error.code);
}

/**
 * /proxy 뒤의 원문을 원격 경로와 질의로 나눈다. 원격의 Express는 대소문자를 가리지 않고 디코딩 전 경로로 찾으므로,
 * 정규화한 경로를 다시 디코딩한 값으로도 검사한다.
 */
export function remotePath(rest: string): { path: string; query: string; route: string } | "invalid_remote_path" | "nested_remote_blocked" {
  const at = rest.indexOf("?");
  const raw = at < 0 ? rest : rest.slice(0, at);
  if (!raw.startsWith("/") || raw.includes("\\")) return "invalid_remote_path";
  let path: string;
  let decoded: string;
  try {
    path = new URL(`http://remote.invalid${raw}`).pathname;
    decoded = decodeURIComponent(path).toLowerCase();
  } catch {
    return "invalid_remote_path";
  }
  if (decoded.includes("\\") || decoded.split("/").includes("..")) return "invalid_remote_path";
  const route = decoded.replace(/\/{2,}/g, "/").replace(/(?!^)\/$/, "");
  if (!decoded.startsWith("/api/")) return "invalid_remote_path";
  if (route === "/api/remotes" || route.startsWith("/api/remotes/")) return "nested_remote_blocked";
  return { path, query: at < 0 ? "" : rest.slice(at), route };
}

export function createRemotesRouters(deps: { store: RemoteStore; client: RemoteClient; monitor: RemoteMonitor; selfInstanceId: string }) {
  const { store, client, monitor, selfInstanceId } = deps;

  // ── 중계 ──
  async function proxy(req: Request, res: ExpressResponse): Promise<void> {
    const id = String(req.params.id);
    const target = remotePath(req.originalUrl.replace(/^\/api\/remotes\/[^/?]+\/proxy/i, ""));
    if (typeof target === "string") return fail(res, 400, target);
    const record = store.get(id);
    if (!record) return fail(res, 404, "not_found");
    const url = record.url + target.path + target.query;
    if (new URL(url).origin !== new URL(record.url).origin) return fail(res, 400, "invalid_remote_path");

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      // 토큰 머리글은 브라우저가 보낸 값을 넘기지 않는다(페이지 스크립트가 원격 토큰을 얻는 길).
      if (name === TOKEN_RESPONSE_HEADER.toLowerCase() || name === "x-aether-refresh-token") continue;
      if ((REQUEST_HEADERS.includes(name) || name.startsWith("x-aether-")) && typeof value === "string") headers[name] = value;
    }
    const takesTokens = req.method === "POST" && TOKEN_PATHS.includes(target.route);
    // 원격은 이 요청으로 옛 토큰을 무효로 만든다. 브라우저가 도중에 끊겨도 끝까지 기다려 새 토큰을 저장한다.
    if (takesTokens) headers[TOKEN_RESPONSE_HEADER.toLowerCase()] = "1";
    const body = req.method !== "GET" && req.method !== "HEAD" && Buffer.isBuffer(req.body) && req.body.length ? req.body : undefined;

    // 본문을 읽은 요청은 req의 close가 먼저 나므로 응답 쪽으로 끊김을 본다.
    const controller = new AbortController();
    res.on("close", () => { if (!res.writableFinished) controller.abort(); });
    if (res.destroyed) return;

    let upstream: Response;
    try {
      upstream = await client.send(id, target.path + target.query, { method: req.method, headers, body, signal: takesTokens ? undefined : controller.signal });
    } catch (error) {
      if (controller.signal.aborted || res.destroyed) return;
      if (!(error instanceof RemoteError) || error.code === "not_found") return failWith(res, error);
      monitor.mark(id, error.code === "auth_required" ? "auth_required" : "offline");
      return fail(res, 502, error.code === "auth_required" ? "remote_auth_required" : "remote_unreachable");
    }
    let answer: { token?: unknown; refreshToken?: unknown } | undefined;
    if (takesTokens && upstream.ok) {
      answer = (await readJson(upstream)) ?? {};
      if (typeof answer?.token === "string" && store.get(id)?.url === record.url) {
        store.update(id, { accessToken: answer.token, ...(typeof answer.refreshToken === "string" ? { refreshToken: answer.refreshToken } : {}) });
      }
    }
    if (res.destroyed) return;
    if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) {
      void upstream.body?.cancel().catch(() => {});
      return fail(res, 502, "remote_unreachable");
    }
    if (upstream.status < 500) monitor.mark(id, "online");
    else res.locals.errorOrigin = "external_environment"; // 원격의 5xx는 원격이 기록한다

    res.status(upstream.status);
    for (const [name, value] of upstream.headers) {
      if (RESPONSE_HEADERS.includes(name) || name.startsWith("x-aether-")) res.setHeader(name, value);
    }
    // 원격 문서가 이 서버의 출처에서 실행되지 않게 한다.
    res.setHeader("X-Content-Type-Options", "nosniff");
    const type = upstream.headers.get("content-type")?.toLowerCase() ?? "";
    if (/html|xml|svg/.test(type)) res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");

    if (answer) {
      const { token: _token, refreshToken: _refresh, ...rest } = answer;
      return void res.send(JSON.stringify(rest));
    }
    if (!upstream.body) return void res.end();

    let cleanup = () => {};
    if (type.includes("text/event-stream")) {
      res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
      res.flushHeaders?.();
      const stop = () => controller.abort();
      // 로그인 토큰이 폐기되면 심장박동을 기다리지 않고 바로 닫는다.
      const unregister = registerLiveStream(req.auth?.tokenId, () => { res.end(); stop(); });
      const heartbeat = setInterval(() => endIfRevoked(req, res, stop), config.heartbeatMs);
      cleanup = () => { unregister(); clearInterval(heartbeat); };
    }
    try {
      // 원격이 중간에 끊기면 pipeline이 응답을 destroy한다(반쪽 다운로드가 성공으로 보이지 않게).
      await pipeline(Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream), res);
    } catch {
      /* 어느 한쪽이 끊겼다 */
    } finally {
      cleanup();
    }
  }

  const proxyRouter = Router();
  proxyRouter.use("/:id/proxy", express.raw({ type: () => true, limit: config.imageBodyLimit, inflate: false }), proxy);

  // ── 등록 관리 ──
  const displayName = (name: unknown, url: string) => (typeof name === "string" && name.trim().slice(0, NAME_MAX)) || new URL(url).host;
  const assertFree = (url: string, exceptId?: string) => {
    const others = store.list().filter((r) => r.id !== exceptId);
    if (others.some((r) => r.url === url)) throw new RemoteError("duplicate");
    if (!exceptId && others.length >= MAX_REMOTES) throw new RemoteError("limit");
  };
  /** 새 주소(또는 새 비밀번호)를 확인하고 로그인한다. */
  async function connect(url: string, password: string): Promise<Pick<RemoteRecord, "authMode"> & RemoteTokens> {
    const health = await client.probe(url);
    if (health.instanceId === selfInstanceId) throw new RemoteError("self_server");
    if (health.auth !== "password") {
      await client.checkAccess(url);
      return { authMode: health.auth, accessToken: undefined, refreshToken: undefined };
    }
    if (!password) throw new RemoteError("password_required");
    return { authMode: health.auth, ...(await client.login(url, password)) };
  }
  const passwordOf = (value: unknown) => (typeof value === "string" ? value : "");

  const crudRouter = Router();

  crudRouter.get("/", (_req, res) => {
    const body: RemoteServersResponse = { selfName: os.hostname().replace(/\.local$/i, ""), servers: store.list().map(monitor.view) };
    res.json(body);
  });

  crudRouter.post("/", async (req, res) => {
    try {
      const url = normalizeRemoteUrl(req.body?.url);
      if (!url) throw new RemoteError("invalid_url");
      assertFree(url);
      const login = await connect(url, passwordOf(req.body.password));
      // 네트워크를 기다리는 사이 목록이 바뀔 수 있어 저장 직전에 다시 본다.
      try {
        assertFree(url);
      } catch (error) {
        void client.logout(url, login);
        throw error;
      }
      const record: RemoteRecord = { id: randomUUID(), name: displayName(req.body.name, url), url, ...login, createdAt: Date.now() };
      store.add(record);
      monitor.sync();
      await monitor.check(record.id);
      res.status(201).json(monitor.view(store.get(record.id) ?? record));
    } catch (error) {
      failWith(res, error);
    }
  });

  crudRouter.patch("/:id", async (req, res) => {
    try {
      const id = String(req.params.id);
      const before = store.get(id);
      if (!before) throw new RemoteError("not_found");
      const { name, url: rawUrl, password } = req.body ?? {};
      const url = rawUrl === undefined ? before.url : normalizeRemoteUrl(rawUrl);
      if (!url) throw new RemoteError("invalid_url");
      const moved = url !== before.url;
      const patch: Partial<RemoteRecord> = typeof name === "string" ? { name: displayName(name, url) } : {};
      // 이름만 바꾸면 원격을 확인하지 않는다(꺼진 서버도 이름은 바꿀 수 있다).
      const reconnect = moved || !!passwordOf(password);
      if (reconnect) {
        assertFree(url, id);
        // 옛 토큰은 새 주소로 보내지 않는다. 새로 로그인한 값으로 덮는다.
        const login = await connect(url, passwordOf(password));
        try {
          if (!store.get(id)) throw new RemoteError("not_found");
          assertFree(url, id);
        } catch (error) {
          void client.logout(url, login);
          throw error;
        }
        Object.assign(patch, login, { url });
      }
      const old = store.get(id);
      const after = store.update(id, patch);
      if (!old || !after) throw new RemoteError("not_found");
      if (reconnect) {
        void client.logout(old.url, old);
        monitor.forget(id);
        await monitor.check(id);
      }
      res.json(monitor.view(store.get(id) ?? after));
    } catch (error) {
      failWith(res, error);
    }
  });

  crudRouter.delete("/:id", async (req, res) => {
    const record = store.get(String(req.params.id));
    if (!record) return fail(res, 404, "not_found");
    store.remove(record.id);
    monitor.forget(record.id);
    monitor.sync();
    await client.logout(record.url, record);
    res.json({ ok: true });
  });

  crudRouter.post("/:id/check", async (req, res) => {
    const id = String(req.params.id);
    await monitor.check(id);
    const record = store.get(id);
    if (!record) return fail(res, 404, "not_found");
    res.json(monitor.view(record));
  });

  return { proxyRouter, crudRouter };
}
