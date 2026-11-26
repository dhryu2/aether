/**
 * 비밀 경로 판정. 파일을 열지 않는다. 모델 호출 0.
 * 실행: node --env-file=.env --import tsx test/secret_paths.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { commandTokens, isSecretPath, touchesSecret } from "../sessions/secretPaths";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "aether-secret-paths-"));
process.env.AETHER_DATA_DIR = data;

let pass = 0;
let fail = 0;
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  cond ? pass++ : fail++;
}

const secret = [
  ".env",
  ".ENV",
  "app/.env.local",
  "/tmp/project/.env",
  ".git/config",
  "repo/.ssh/id_ed25519",
  ".gnupg/pubring.kbx",
  ".aws/credentials",
  ".docker/config.json",
  ".npmrc",
  "home/.netrc",
  ".pgpass",
  ".htpasswd",
  ".dockercfg",
  "keys/id_rsa",
  "keys/id_ed25519.pub",
  "db/credentials.json",
  "MyCredentials",
  "tls/server.pem",
  "tls/server.KEY",
  "tls/client.p12",
  "tls/client.pfx",
  "tls/ca.crt",
  "android.keystore",
  "prod.tfvars",
];
for (const p of secret) check(isSecretPath(p) === true, `비밀로 본다 ${p}`);

const plain = [
  "src/index.ts",
  "notes/environment.md",
  "foo.env",
  "notgit/config",
  "readme.md",
  "",
];
for (const p of plain) check(isSecretPath(p) === false, `비밀이 아니다 ${p === "" ? "(빈 문자열)" : p}`);
check(isSecretPath(123 as unknown as string) === false, "문자열이 아니면 비밀이 아니다");

// 윈도우 경로
for (const p of ["C:\\p\\.env", "C:\\Users\\x\\.ssh\\id_rsa", "C:\\p\\.git\\config", "D:\\p\\.ssh\\known_hosts", "C:\\p\\server.key"]) check(isSecretPath(p), `윈도우 경로는 비밀이다 ${p}`);
for (const p of ["C:\\p\\src\\main.ts", "C:\\p\\env.txt"]) check(isSecretPath(p) === false, `윈도우 일반 경로는 비밀이 아니다 ${p}`);
// 명령 문자열 토큰: 드라이브 문자는 안 쪼개고, 그 밖의 콜론은 기존대로 자른다
check(JSON.stringify(commandTokens("cat C:\\p\\.env")) === JSON.stringify(["cat", "C:\\p\\.env"]), "드라이브 문자 경로가 한 토큰이다");
check(JSON.stringify(commandTokens("a=/x:/y/.env")) === JSON.stringify(["a", "/x", "/y/.env"]), "맥 PATH형 콜론은 기존대로 자른다");
check(commandTokens("cat C:\\p\\.env").some(isSecretPath), "명령 `cat C:\\p\\.env`는 비밀을 건드린다");
check(commandTokens("cat 'C:/p/.env'").some(isSecretPath), "슬래시 드라이브 경로도 비밀이다");
check(commandTokens("echo hi").some(isSecretPath) === false, "일반 명령은 비밀이 아니다");

// 셸 제어 기호가 붙은 명령도 비밀 판정한다
for (const cmd of [
  "cat .env; echo done",
  "cat .env;echo",
  "cat .env|head -1",
  "cat <.env",
  "cat `echo .env`",
  "source .env;",
  "base64 server.key>/tmp/x",
  ". ./.env&&env",
  "x=$(<.env)",
  "/bin/zsh -lc 'cat .env; echo done'",
  'bash -lc "grep KEY .env|cut -c1-3"',
]) check(commandTokens(cmd).some(isSecretPath), `셸 기호가 붙어도 비밀을 건드린다: ${cmd}`);
for (const cmd of ["echo a; ls | wc -l", "cat foo.env; echo done"]) check(commandTokens(cmd).some(isSecretPath) === false, `비밀이 아닌 명령: ${cmd}`);

// auth.json 은 provider 이름과 상관없이 비밀 경로다
for (const p of ["auth.json", "AUTH.JSON", "home/user/.codex/auth.json", "C:\\Users\\example\\.grok\\auth.json", "data/auth-password.json"]) check(isSecretPath(p) === true, `인증 파일은 비밀이다 ${p}`);
for (const p of ["src/auth.ts", "author.json", "oauth.json", "auth.json.bak", "myauth.json"]) check(isSecretPath(p) === false, `비슷한 이름은 비밀이 아니다 ${p}`);
check(commandTokens("cat home/user/.codex/auth.json;").some(isSecretPath), "셸 기호가 붙은 auth.json 명령도 비밀이다");

// 중립 값 판정(저장본 가림 전용)
for (const t of [
  { paths: [".env"] }, { paths: ["/repo/alpha"], globs: [".env*"] }, { globs: ["**/*.pem"] }, { globs: ["{.env,.env.local}"] }, { command: "cat .env; echo" },
]) check(touchesSecret(t) === true, `비밀을 가리킨다: ${JSON.stringify(t)}`);
for (const t of [{ globs: ["src/*.ts"] }, { paths: ["/repo/alpha/a.txt"] }, { paths: [undefined, 3] }, { command: 5 }, {}]) {
  check(touchesSecret(t) === false, `비밀이 아니다: ${JSON.stringify(t)}`);
}
check(isSecretPath(".env*") === false, "isSecretPath 자체는 glob 기호를 풀지 않는다(목록 불변)");

console.log(`\n${fail === 0 ? "✅" : "❌"} secret_paths: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
