/**
 * 다른 Aether 서버 연동 시험. 가짜 원격(express)과 허브 라우터를 실제 미들웨어로 조립하고,
 * 끝에 실제 index.ts 두 대(원격은 password 모드)를 띄워 로그인·중계를 확인한다. 임시 폴더만 쓴다.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import cookieParser from "cookie-parser";
import express from "express";
import { browserRequestGuard, errorHandler } from "../middleware/hardening";
import { createAuthMiddleware, createOffStrategy } from "../middleware/auth";
import { wantsToken } from "../auth/sessionHttp";
import { errorRequestContext } from "../observability/http";
import { createRemoteClient } from "../remotes/client";
import { createRemoteMonitor } from "../remotes/monitor";
import { createRemoteStore, normalizeRemoteUrl, RemoteStoreUnreadable } from "../remotes/store";
import { createRemotesRouters, remotePath } from "../routes/remotes";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-remotes-"));
const listen = (app: express.Express) => new Promise<http.Server>((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
const urlOf = (s: http.Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(cond: () => boolean, label: string, ms = 5000) {
  for (const end = Date.now() + ms; !cond(); await delay(20)) assert.ok(Date.now() < end, `시간 초과: ${label}`);
}

// ── 가짜 원격 ──
const remote = { auth: "password", instanceId: "remote-1", access: "a1", refresh: "r1", n: 1, refreshCalls: 0, refreshStatus: 200, logouts: [] as string[], seen: [] as { method: string; url: string; headers: http.IncomingHttpHeaders; body: Buffer }[], sseClosed: false };
const rotate = () => { remote.n++; remote.access = `a${remote.n}`; remote.refresh = `r${remote.n}`; return { ok: true, token: remote.access, refreshToken: remote.refresh }; };
const fake = express();
fake.use(cookieParser());
fake.use("/api", browserRequestGuard({ checkHost: true }));
fake.use(express.raw({ type: () => true, limit: "5mb" }));
fake.use((req, _res, next) => { remote.seen.push({ method: req.method, url: req.originalUrl, headers: req.headers, body: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0) }); next(); });
fake.get("/api/health", (_q, res) => res.json({ ok: true, version: "9.9.9", serverVersion: "1.0.0", auth: remote.auth, instanceId: remote.instanceId }));
fake.post("/api/auth/login", (req, res) => {
  if (JSON.parse(req.body.toString()).password !== "pw") return void res.status(401).json({ error: "no" });
  assert.ok(wantsToken(req), "로그인 요청은 토큰을 받을 수 있는 모양이어야 한다");
  res.json({ ok: true, token: remote.access, refreshToken: remote.refresh });
});
fake.post("/api/auth/refresh", async (req, res) => {
  remote.refreshCalls++;
  await delay(50);
  if (remote.refreshStatus !== 200 || req.get("x-aether-refresh-token") !== remote.refresh) return void res.status(remote.refreshStatus === 200 ? 401 : remote.refreshStatus).json({ error: "no" });
  res.json(rotate());
});
fake.post("/api/auth/logout", (req, res) => { remote.logouts.push(req.get("authorization") ?? ""); res.json({ ok: true }); });
fake.use((req, res, next) => (remote.auth !== "password" || req.get("authorization") === `Bearer ${remote.access}` ? next() : void res.status(401).json({ error: "auth" })));
fake.post("/api/auth/password", (req, res) => { assert.ok(wantsToken(req)); res.cookie("aether_session", "x"); const body = rotate(); setTimeout(() => res.json(body), req.get("x-aether-slow") ? 200 : 0); });
fake.get("/api/silent", () => { /* 답하지 않는다 */ });
fake.get("/api/system/info", (_q, res) => res.json({ version: "9.9.9" }));
fake.get("/api/sessions", (_q, res) => res.json({ sessions: [{ attention: "waiting" }, { attention: "waiting" }, { attention: "waiting", archivedAt: 1 }, { attention: "running" }, { attention: "idle" }] }));
fake.all("/api/echo", (req, res) => {
  res.cookie("aether_session", "evil").set({ "X-Aether-Code": "hi", "Retry-After": "7", "Clear-Site-Data": "\"*\"" });
  res.status(Number(req.query.status ?? 200)).json({ method: req.method, url: req.originalUrl, size: Buffer.isBuffer(req.body) ? req.body.length : 0 });
});
fake.get("/api/html", (_q, res) => res.type("html").send("<script>1</script>"));
fake.get("/api/big", (_q, res) => res.type("text/plain").send("x".repeat(3_000_000)));
fake.get("/api/cut", (_q, res) => { res.type("application/octet-stream"); res.write("half"); setTimeout(() => res.destroy(), 30); });
fake.get("/api/wrong", (_q, res) => res.status(401).json({ error: "틀림", code: "reauth_failed" }));
fake.get("/api/sse", (req, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write("data: one\n\n");
  req.on("close", () => { remote.sseClosed = true; });
});
const fakeServer = await listen(fake);
const remoteUrl = urlOf(fakeServer);

// ── 허브 ──
const file = path.join(dir, "remotes.json");
const store = createRemoteStore(file);
let outbound = 0;
const client = createRemoteClient(store, (input, init) => { outbound++; return fetch(input, init); });
const monitor = createRemoteMonitor(store, client, 30);
const routers = createRemotesRouters({ store, client, monitor, selfInstanceId: "hub-1" });
const hub = express();
hub.use(errorRequestContext);
hub.use(cookieParser());
hub.use("/api", browserRequestGuard({ checkHost: true }));
hub.use("/api/remotes", createAuthMiddleware(createOffStrategy()), routers.proxyRouter);
hub.use(express.json({ limit: "256kb" }));
hub.use("/api/remotes", routers.crudRouter);
hub.use(errorHandler);
const hubServer = await listen(hub);
const base = urlOf(hubServer);

const api = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { /* 본문이 JSON이 아니다 */ }
  return { status: res.status, headers: res.headers, text, json };
};
const code = async (method: string, p: string, status: number, want: string, body?: unknown) => {
  const r = await api(method, p, body);
  assert.deepEqual([r.status, r.json?.code], [status, want], `${method} ${p} → ${r.text}`);
  return r;
};

try {
  // ── 주소·저장소 ──
  assert.equal(normalizeRemoteUrl(" https://Desk.Example.test:8787/base/?a=1#b "), "https://desk.example.test:8787/base");
  for (const bad of ["ftp://desk.example.test", "https://u:p@desk.example.test", "desk", "", 3]) assert.equal(normalizeRemoteUrl(bad), undefined, String(bad));

  const broken = path.join(dir, "broken.json");
  fs.writeFileSync(broken, "{secret-token");
  const bad = createRemoteStore(broken);
  assert.deepEqual(bad.list(), []);
  assert.throws(() => bad.add({ id: "1", name: "n", url: remoteUrl, createdAt: 1 }), RemoteStoreUnreadable);
  assert.equal(fs.readFileSync(broken, "utf8"), "{secret-token", "깨진 파일은 덮어쓰지 않는다");

  // 0대면 타이머도 요청도 없다
  monitor.start();
  await delay(100);
  assert.equal(outbound, 0);

  // ── 경로 검사 ──
  for (const p of ["/api/remotes", "/API/Remotes/x", "/api/%72emotes", "/api//remotes", "/api/./remotes", "/api/x/%2e%2e/remotes", "/api%2Fremotes"]) assert.equal(remotePath(p), "nested_remote_blocked", p);
  for (const p of ["", "/health", "//api/x", "/api/..%2f..%2fx", "/api/a%5cb", "/api/%zz", "/api/../x"]) assert.equal(remotePath(p), "invalid_remote_path", p);
  assert.deepEqual(remotePath("/api/files?path=%2E%2E"), { path: "/api/files", query: "?path=%2E%2E", route: "/api/files" });

  // ── 등록 ──
  await code("POST", "/api/remotes", 400, "invalid_url", { url: "ftp://x" });
  await code("POST", "/api/remotes", 400, "password_required", { url: remoteUrl });
  await code("POST", "/api/remotes", 400, "login_failed", { url: remoteUrl, password: "nope" });
  remote.instanceId = "hub-1";
  await code("POST", "/api/remotes", 400, "self_server", { url: remoteUrl, password: "pw" });
  remote.instanceId = "remote-1";
  await code("POST", "/api/remotes", 400, "not_aether", { url: `${remoteUrl}/nowhere` });

  const created = await api("POST", "/api/remotes", { url: `${remoteUrl}/`, password: "pw" });
  assert.equal(created.status, 201, created.text);
  const id = created.json.id as string;
  assert.deepEqual(
    [created.json.url, created.json.status, created.json.waitingCount, created.json.runningCount, created.json.version, created.json.hasToken, created.json.authMode],
    [remoteUrl, "online", 2, 1, "9.9.9", true, "password"],
  );
  assert.equal(created.json.name, new URL(remoteUrl).host);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(file, "utf8").includes('"pw"'), "비밀번호는 저장하지 않는다");
  const listed = await api("GET", "/api/remotes");
  assert.equal(typeof listed.json.selfName, "string");
  assert.ok(!/accessToken|refreshToken|a1|r1/.test(JSON.stringify(listed.json.servers[0]).replace(remoteUrl, "").replace(id, "")), "토큰은 응답에 없다");
  await code("POST", "/api/remotes", 409, "duplicate", { url: remoteUrl, password: "pw" });

  // 등록이 있으면 타이머가 돈다
  const before = outbound;
  await until(() => outbound > before, "주기 점검");
  monitor.stop();
  await delay(100);

  // 이름만 바꾸면 요청이 없다
  const count = outbound;
  const renamed = await api("PATCH", `/api/remotes/${id}`, { name: "  desk  ", url: remoteUrl });
  assert.equal(renamed.json.name, "desk");
  assert.equal(outbound, count);

  // ── 중계 ──
  const p = `/api/remotes/${id}/proxy`;
  for (const method of ["GET", "POST", "PUT", "DELETE"]) {
    const r = await api(method, `${p}/api/echo?a=1&b=%20x`, method === "GET" ? undefined : { v: 1 }, { "x-aether-token-response": "1", "x-aether-refresh-token": "evil", "x-aether-custom": "yes", authorization: "Bearer mine", cookie: "aether_session=mine", origin: base });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.method, r.json.url, r.json.size], [method, "/api/echo?a=1&b=%20x", method === "GET" ? 0 : 7]);
    assert.equal(r.headers.get("set-cookie"), null);
    assert.equal(r.headers.get("clear-site-data"), null);
    assert.equal(r.headers.get("x-aether-code"), "hi");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    const h = remote.seen.at(-1)!.headers;
    assert.deepEqual([h.authorization, h.cookie, h.origin, h["x-aether-token-response"], h["x-aether-refresh-token"], h["x-aether-custom"]], [`Bearer ${remote.access}`, undefined, undefined, undefined, undefined, "yes"]);
  }
  const limited = await api("GET", `${p}/api/echo?status=429`);
  assert.deepEqual([limited.status, limited.headers.get("retry-after")], [429, "7"]);
  const large = await api("POST", `${p}/api/echo`, "y".repeat(1_000_000));
  assert.equal(large.json.size, 1_000_000, "전역 256kb 한도에 걸리지 않는다");
  assert.equal((await api("GET", `${p}/api/big`)).text.length, 3_000_000);
  const head = await api("HEAD", `${p}/api/echo`);
  assert.deepEqual([head.status, head.text], [200, ""]);
  assert.match((await api("GET", `${p}/api/html`)).headers.get("content-security-policy") ?? "", /sandbox/);
  await assert.rejects(api("GET", `${p}/api/cut`), "중간에 끊긴 응답은 성공으로 끝나지 않는다");
  await code("GET", `${p}/api/remotes`, 400, "nested_remote_blocked");
  await code("GET", `${p}/API/%52emotes/x`, 400, "nested_remote_blocked");
  await code("GET", `${p}/api/..%2f..%2fx`, 400, "invalid_remote_path");
  await code("GET", "/api/remotes/none/proxy/api/echo", 404, "not_found");

  // code 있는 401은 그대로, 회전 없음
  let calls = remote.refreshCalls;
  await code("GET", `${p}/api/wrong`, 401, "reauth_failed");
  assert.equal(remote.refreshCalls, calls);

  // 만료: 동시 요청은 회전 한 번
  remote.access = "expired-1";
  calls = remote.refreshCalls;
  const many = await Promise.all([1, 2, 3, 4].map(() => api("POST", `${p}/api/echo`, { v: 1 })));
  assert.deepEqual(many.map((r) => [r.status, r.json.size]), Array(4).fill([200, 7]));
  assert.equal(remote.refreshCalls, calls + 1);
  assert.equal(store.get(id)!.accessToken, remote.access);
  assert.equal(store.get(id)!.refreshToken, remote.refresh);

  // 다른 요청이 이미 회전했으면 다시 회전하지 않는다
  let first = true;
  const late = createRemoteClient(store, async (input, init) => {
    if (!first) return fetch(input, init);
    first = false;
    Object.assign(remote, { access: "a100", refresh: "r100" });
    store.update(id, { accessToken: "a100", refreshToken: "r100" }); // 401이 돌아오기 전에 갱신이 끝났다
    return new Response("{}", { status: 401 });
  });
  calls = remote.refreshCalls;
  assert.equal((await late.send(id, "/api/echo", { method: "GET" })).status, 200);
  assert.equal(remote.refreshCalls, calls);

  // 원격 비밀번호 변경: 새 토큰을 저장하고 브라우저에는 빼고 준다
  const changed = await api("POST", `${p}/api/auth/password`, { current: "pw", next: "pw2" });
  assert.deepEqual([changed.status, changed.json], [200, { ok: true }]);
  assert.equal(changed.headers.get("set-cookie"), null);
  assert.equal(store.get(id)!.accessToken, remote.access);
  assert.equal(store.get(id)!.refreshToken, remote.refresh);

  // 답하지 않는 원격: 응답 시작 한도 뒤 unreachable
  const silent = createRemoteClient(store, fetch, 100);
  await assert.rejects(silent.send(id, "/api/silent", { method: "GET" }), { code: "unreachable" });

  // 비밀번호 변경 도중 브라우저가 끊겨도 새 토큰을 저장한다
  const prior = store.get(id)!.accessToken;
  const cut = new AbortController();
  const going = fetch(`${base}${p}/api/auth/password`, { method: "POST", signal: cut.signal, headers: { "content-type": "application/json", "x-aether-slow": "1" }, body: "{}" });
  await until(() => remote.access !== prior, "원격이 토큰을 바꿈");
  cut.abort();
  await assert.rejects(going);
  await until(() => store.get(id)!.accessToken === remote.access, "끊긴 뒤 토큰 저장");

  // ── SSE ──
  const abort = new AbortController();
  const stream = await fetch(`${base}${p}/api/sse`, { signal: abort.signal });
  assert.match(stream.headers.get("content-type") ?? "", /text\/event-stream/);
  const chunk = await stream.body!.getReader().read();
  assert.match(Buffer.from(chunk.value!).toString(), /data: one/);
  abort.abort();
  await until(() => remote.sseClosed, "원격 연결 abort");

  // ── 갱신 실패 ──
  remote.access = "expired-2";
  remote.refreshStatus = 500; // 원격 오류는 토큰을 지우지 않는다
  await code("GET", `${p}/api/echo`, 502, "remote_unreachable");
  assert.ok(store.get(id)!.refreshToken);
  remote.refreshStatus = 401;
  const expired = await code("GET", `${p}/api/echo`, 502, "remote_auth_required");
  assert.equal(expired.headers.get("x-aether-error-origin"), "external_environment");
  assert.deepEqual([store.get(id)!.accessToken, store.get(id)!.refreshToken], [undefined, undefined]);
  assert.equal((await api("GET", "/api/remotes")).json.servers[0].status, "auth_required");
  const checked = await api("POST", `/api/remotes/${id}/check`);
  assert.deepEqual([checked.status, checked.json.status, checked.json.hasToken, checked.json.waitingCount], [200, "auth_required", false, 0]);
  remote.refreshStatus = 200;

  // 다시 로그인
  const relogin = await api("PATCH", `/api/remotes/${id}`, { password: "pw" });
  assert.deepEqual([relogin.status, relogin.json.status], [200, "online"], relogin.text);

  // ── 주소 변경: 옛 토큰은 새 주소로 가지 않는다 ──
  const got: (string | undefined)[] = [];
  const other = express();
  other.use((req, res, next) => { got.push(req.headers.authorization, req.get("x-aether-refresh-token")); if (req.path === "/api/health") return void res.json({ ok: true, serverVersion: "1", auth: "off" }); next(); });
  other.use((_q, res) => res.json({ sessions: [] }));
  const otherServer = await listen(other);
  const oldToken = `Bearer ${store.get(id)!.accessToken}`;
  remote.logouts.length = 0;
  const moved = await api("PATCH", `/api/remotes/${id}`, { url: urlOf(otherServer) });
  assert.deepEqual([moved.status, moved.json.hasToken, moved.json.authMode], [200, false, "off"], moved.text);
  assert.ok(got.every((v) => v === undefined), "새 주소에는 토큰이 가지 않는다");
  await until(() => remote.logouts.includes(oldToken), "옛 주소 로그아웃");

  // 연결 실패: 토큰을 지우지 않는다
  otherServer.closeAllConnections();
  await new Promise((r) => otherServer.close(r));
  store.update(id, { accessToken: "keep", refreshToken: "keep-r" });
  await code("GET", `${p}/api/echo`, 502, "remote_unreachable");
  const down = await api("POST", `/api/remotes/${id}/check`);
  assert.deepEqual([down.status, down.json.status, down.json.hasToken], [200, "offline", true]);
  await code("PATCH", `/api/remotes/${id}`, 502, "unreachable", { password: "pw" });

  // ── 삭제 ──
  store.update(id, { url: remoteUrl, accessToken: remote.access, refreshToken: remote.refresh });
  remote.logouts.length = 0;
  assert.deepEqual((await api("DELETE", `/api/remotes/${id}`)).json, { ok: true });
  assert.deepEqual(remote.logouts, [`Bearer ${remote.access}`]);
  await code("DELETE", `/api/remotes/${id}`, 404, "not_found");

  // 상한 20
  for (let i = 0; i < 20; i++) store.add({ id: `n${i}`, name: "n", url: `https://desk${i}.example.test`, createdAt: 1 });
  await code("POST", "/api/remotes", 409, "limit", { url: remoteUrl, password: "pw" });
} finally {
  monitor.stop();
  for (const s of [fakeServer, hubServer]) { s.closeAllConnections(); s.close(); }
}

// ── 실제 서버 두 대 ──
const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const freePort = () => new Promise<number>((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as AddressInfo; s.close(() => r(port)); }); });
const children: ChildProcess[] = [];
async function boot(extra: Record<string, string>) {
  const port = await freePort();
  const data = fs.mkdtempSync(path.join(dir, "srv-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("AETHER_")));
  const child = spawn(process.execPath, ["--import", "tsx", "index.ts"], {
    cwd: SERVER_DIR,
    env: { ...env, AETHER_DATA_DIR: data, AETHER_PROJECT_ROOT: data, PORT: String(port), AETHER_HOST: "127.0.0.1", AETHER_SERVE_STATIC: "0", ...extra },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let logs = "";
  child.stdout!.on("data", (c) => (logs += c));
  child.stderr!.on("data", (c) => (logs += c));
  const url = `http://127.0.0.1:${port}`;
  for (const end = Date.now() + 30_000; Date.now() < end; await delay(200)) {
    try { if ((await fetch(`${url}/api/health`)).ok) return { url, data }; } catch { /* 아직 */ }
  }
  throw new Error(`서버가 뜨지 않았다\n${logs}`);
}
try {
  const password = "pw-".repeat(4); // 시험 픽스처
  const far = await boot({ AETHER_AUTH_MODE: "password", AETHER_JWT_SECRET: "test-only-mock-secret-do-not-use-in-prod-xxxxxxxx", AETHER_PASSWORD_HASH: bcrypt.hashSync(password, 4) });
  const near = await boot({ AETHER_AUTH_MODE: "off" });
  const health = await (await fetch(`${near.url}/api/health`)).json() as { instanceId?: string };
  assert.ok(health.instanceId);
  const post = (body: unknown) => fetch(`${near.url}/api/remotes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await (await post({ url: near.url })).json() as { code: string }).code, "self_server");
  const res = await post({ url: far.url, password });
  const view = await res.json() as { id: string; status: string; hasToken: boolean };
  assert.deepEqual([res.status, view.status, view.hasToken], [201, "online", true], JSON.stringify(view));
  const through = await fetch(`${near.url}/api/remotes/${view.id}/proxy/api/system/info`);
  assert.equal(through.status, 200);
  assert.equal((await through.json() as { dataDir: string }).dataDir, far.data, "원격 서버가 답한다");
  const policy = await (await fetch(`${near.url}/api/system/network-policy`)).json() as { remoteServers: unknown };
  assert.deepEqual(policy.remoteServers, { count: 1, hosts: [new URL(far.url).host] });
  const sse = new AbortController();
  const stream = await fetch(`${near.url}/api/remotes/${view.id}/proxy/api/presence/stream`, { signal: sse.signal, headers: { "accept-encoding": "gzip" } });
  assert.match(Buffer.from((await stream.body!.getReader().read()).value!).toString(), /snapshot/);
  sse.abort();
  assert.equal((await fetch(`${near.url}/api/remotes/${view.id}`, { method: "DELETE" })).status, 200);
} finally {
  for (const c of children) c.kill("SIGTERM");
}

console.log("✅ 다른 Aether 서버 연동 시험 통과");
process.exit(0);
