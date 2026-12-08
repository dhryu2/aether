/**
 * Grok 인증 상태 조회 계약 테스트 — 모델 호출 0, 사용량 0.
 *
 * 인증 파일만 읽어 상태를 답하고(프로세스를 띄우지 않는다), 잠시 기억해 두는지 반증한다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.AETHER_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "aether-grokauth-"));

const SOURCE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "aether-grokhome-src-"));
const AUTH_FILE = path.join(SOURCE_HOME, "auth.json");
process.env.GROK_HOME = SOURCE_HOME;

const { grokAuth, __resetGrokAuthForTest } = await import("../providers/grok/auth");

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  cond ? pass++ : fail++;
}

check((await grokAuth.status()).loggedIn === false, "인증 파일이 없으면 로그아웃으로 답한다");

__resetGrokAuthForTest();
fs.writeFileSync(AUTH_FILE, JSON.stringify({ email: "fake-grok@example.invalid" }), { mode: 0o600 });
const st1 = await grokAuth.status();
check(st1.loggedIn === true && st1.email === "fake-grok@example.invalid", "인증 파일을 읽어 상태를 답한다", st1);

fs.rmSync(AUTH_FILE);
check((await grokAuth.status()).loggedIn === true, "곧바로 다시 물으면 기억해 둔 답을 준다");

__resetGrokAuthForTest();
check((await grokAuth.status()).loggedIn === false, "기억을 비우면 파일을 다시 읽는다");

__resetGrokAuthForTest();
fs.writeFileSync(AUTH_FILE, "{깨진 JSON");
check((await grokAuth.status()).loggedIn === false, "파일이 깨져 있으면 로그아웃으로 답한다");

fs.rmSync(SOURCE_HOME, { recursive: true, force: true });
fs.rmSync(process.env.AETHER_DATA_DIR, { recursive: true, force: true });

console.log(`\n${fail === 0 ? "✅" : "❌"} grok_auth: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
