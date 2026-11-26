/**
 * 브라우저 요청 검사(Host 허용 이름, 같은 출처 확인) 시험. 더미 라우트만 붙인 express 앱으로 http 요청을 보낸다.
 */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { browserRequestGuard } from "../middleware/hardening";

function serve(checkHost: boolean, trustProxy = false) {
  const app = express();
  if (trustProxy) app.set("trust proxy", "loopback");
  app.use("/api", browserRequestGuard({ checkHost }));
  app.all("/api/x", (_req, res) => res.json({ ok: true }));
  return new Promise<http.Server>((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
}

// fetch는 Host·Origin 헤더를 못 바꾸므로 http.request를 쓴다.
const call = (port: number, method: string, headers: Record<string, string>) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/api/x", method, headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });

const strict = await serve(true);
const sp = (strict.address() as AddressInfo).port;
const loose = await serve(false);
const lp = (loose.address() as AddressInfo).port;
const proxied = await serve(false, true);
const pp = (proxied.address() as AddressInfo).port;

try {
  // Host 검사
  const g = (host: string) => call(sp, "GET", { host });
  assert.equal((await g("rebind.example:8787")).status, 403, "낯선 이름은 거절");
  assert.equal((await g("rebind.example:8787")).body.includes("forbidden_host"), true);
  for (const h of ["127.0.0.1:8787", "localhost:8787", "[::1]:8787", "192.0.2.1:8787", "[2001:db8::1]:8787", "box:8787", "device.example.ts.net:8787", "device.example.ts.net"]) {
    assert.equal((await g(h)).status, 200, `${h}는 통과`);
  }
  assert.equal((await call(lp, "GET", { host: "rebind.example:8787" })).status, 200, "checkHost가 거짓이면 Host를 보지 않는다");

  // Origin 검사
  const post = (port: number, headers: Record<string, string>) => call(port, "POST", headers);
  assert.equal((await post(sp, { host: "127.0.0.1:8787", origin: "http://evil.example" })).status, 403);
  assert.equal((await post(sp, { host: "127.0.0.1:8787", origin: "http://evil.example" })).body.includes("forbidden_origin"), true);
  assert.equal((await post(sp, { host: "127.0.0.1:8787", origin: "http://127.0.0.1:8787" })).status, 200, "같은 출처");
  assert.equal((await post(sp, { host: "127.0.0.1:8787", origin: "http://127.0.0.1:9999" })).status, 403, "포트가 다른 출처");
  assert.equal((await post(sp, { host: "127.0.0.1:8787", origin: "null" })).status, 403);
  assert.equal((await post(lp, { host: "rebind.example:8787", origin: "http://rebind.example:8787" })).status, 200, "Host 검사가 없으면 이름이 같을 때 통과");
  assert.equal((await post(lp, { host: "a.example", origin: "http://evil.example" })).status, 403, "Host 검사가 없어도 Origin은 본다");
  for (const [site, want] of [["cross-site", 403], ["same-site", 403], ["same-origin", 200], ["none", 200]] as const) {
    assert.equal((await post(sp, { host: "127.0.0.1:8787", "sec-fetch-site": site })).status, want, `Sec-Fetch-Site ${site}`);
  }
  assert.equal((await post(sp, { host: "127.0.0.1:8787" })).status, 200, "헤더가 없는 비브라우저 요청은 통과");
  assert.equal((await call(sp, "PUT", { host: "127.0.0.1:8787", origin: "http://evil.example" })).status, 403, "PUT도 검사");
  assert.equal((await call(sp, "GET", { host: "127.0.0.1:8787", origin: "http://evil.example" })).status, 200, "GET은 Origin을 보지 않는다");

  // 앞단이 Host를 루프백으로 바꾸고 X-Forwarded-Host를 붙이는 경우
  assert.equal((await post(pp, { host: `127.0.0.1:${pp}`, "x-forwarded-host": "device.example.ts.net:8787", origin: "https://device.example.ts.net:8787" })).status, 200, "넘겨받은 호스트와 같으면 통과");
  assert.equal((await post(pp, { host: `127.0.0.1:${pp}`, "x-forwarded-host": "device.example.ts.net:8787", origin: "https://evil.example" })).status, 403);
  console.log("✅ 요청 출처 검사");
} finally {
  for (const s of [strict, loose, proxied]) s.close();
}
