/**
 * Claude 로그인 전체 흐름 — 가짜 CLI로 성공, 저장 안 된 성공, 코드 거절을 본다. 모델 호출 0.
 * 가짜 CLI는 미로그인일 때 진짜처럼 답을 출력하고 종료 코드 1로 끝난다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

if (process.platform === "win32") {
  console.log("claude_login_verify: 건너뜀(가짜 CLI가 셸 스크립트)");
  process.exit(0);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-login-"));
const bin = path.join(dir, "claude");
fs.writeFileSync(bin, `#!/bin/sh
if [ "$2" = status ]; then
  if [ -f "${dir}/saved" ]; then echo '{"loggedIn":true}'; exit 0; fi
  echo '{"loggedIn":false}'; exit 1
fi
echo 'visit: https://claude.ai/oauth/authorize?state=x'
read code
if [ "$code" = bad ]; then echo "Couldn't log in: That code wasn't accepted."; exit 1; fi
[ "$code" = good ] && touch "${dir}/saved"
echo 'Login successful.'
`, { mode: 0o755 });
process.env.AETHER_CLAUDE_BIN = bin;

const { claudeLogin } = await import("../auth/claudeLogin");
const { st } = await import("../i18n");

let fail = 0;
const check = (c: boolean, n: string, detail?: unknown) => {
  console.log(`  ${c ? "✅" : "❌"} ${n}${c ? "" : ` — ${JSON.stringify(detail)}`}`);
  if (!c) fail++;
};
const login = async (code: string) => {
  const { loginId } = await claudeLogin.start();
  return claudeLogin.submitCode(loginId, code);
};

const unsaved = await login("unsaved");
check(unsaved.status === "error" && unsaved.message === st("routes.claudeAuth.verifyFailed"), "성공 문구가 나와도 저장 안 됐으면 실패다", unsaved);
const bad = await login("bad");
check(bad.status === "error" && bad.message === st("routes.claudeAuth.codeRejected"), "거절된 코드는 다시 시작하라고 알린다", bad);
const good = await login("good");
check(good.status === "success", "저장된 로그인은 성공이다", good);

fs.rmSync(dir, { recursive: true, force: true });
console.log(`claude_login_verify: ${fail ? "FAIL" : "PASS"}`);
process.exit(fail ? 1 : 0);
