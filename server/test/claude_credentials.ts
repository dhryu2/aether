/**
 * Claude 인증 방식(구독/API 키) 시험. 임시 폴더만 쓰고 모델은 부르지 않는다.
 * 실행: npx tsx test/claude_credentials.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClaudeCredentials, claudeModelEnv } from "../providers/claude/credentials";
import { isAetherSecretName } from "../providers/modelEnv";
import { CredentialInputError } from "../providers/types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-cred-"));
const envFile = path.join(dir, ".env");
const modeFile = path.join(dir, "mode.json");
const creds = createClaudeCredentials(() => ({ modeFile, envFile }));
// 예시 키는 실행 때 이어 붙인다. 글자 그대로 두면 비밀값 검사가 진짜 키로 오인한다.
const PREFIX = ["sk", "ant"].join("-") + "-";
const KEY = `${PREFIX}example${"x".repeat(24)}wxyz`;

delete process.env.AETHER_CLAUDE_API_KEY;
process.env.ANTHROPIC_API_KEY = `${PREFIX}parent${"y".repeat(24)}`;
process.env.ANTHROPIC_AUTH_TOKEN = "parent-token";

assert.equal(isAetherSecretName("AETHER_CLAUDE_API_KEY"), true);
assert.equal(isAetherSecretName("AETHER_MODEL"), false);

// 기본값
assert.deepEqual(creds.state(), { modes: ["subscription", "api_key"], current: "subscription" });
// 키 없이 API 키 방식 거절
assert.throws(() => creds.setMode("api_key"), (e) => e instanceof CredentialInputError && e.code === "key_missing");
// 형식 거절(줄바꿈·공백·=·짧은 값)
for (const bad of [`${KEY}\nAETHER_JWT_SECRET=x`, `${KEY} `, `${PREFIX}a=b`, `${PREFIX}short`, ""]) {
  assert.throws(() => creds.setApiKey(bad), (e) => e instanceof CredentialInputError && e.code === "invalid_key");
}
assert.equal(fs.existsSync(envFile), false);

// 구독 모드 env: 부모 env의 키와 토큰을 지운다
let env = claudeModelEnv(creds);
assert.equal(env.ANTHROPIC_API_KEY, undefined);
assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);

// 부모 Claude Code 세션의 신원 값은 물려주지 않는다. 스위치를 켜면 aether만 붙는다.
const inherited = { CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ID: "s-1", CLAUDE_CODE_MESSAGING_TOKEN: "t", CLAUDE_EFFORT: "medium" };
Object.assign(process.env, inherited);
env = claudeModelEnv(creds, false);
for (const name of Object.keys(inherited)) assert.equal(env[name], undefined, name);
assert.equal(claudeModelEnv(creds, true).CLAUDE_CODE_ENTRYPOINT, "aether");
for (const name of Object.keys(inherited)) delete process.env[name];

// 다른 줄 보존 + 600 + 방식 전환
fs.writeFileSync(envFile, "AETHER_JWT_SECRET=keepme\nOTHER=1\nAETHER_CLAUDE_API_KEY=old\n");
creds.setApiKey(KEY);
const text = fs.readFileSync(envFile, "utf8");
assert.match(text, /^AETHER_JWT_SECRET=keepme\nOTHER=1\nAETHER_CLAUDE_API_KEY=sk-ant-examplex/);
assert.equal(text.match(/AETHER_CLAUDE_API_KEY=/g)?.length, 1);
assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
assert.equal(process.env.AETHER_CLAUDE_API_KEY, KEY);
assert.equal(creds.state().current, "api_key");

// 상태에 전체 키 없음
const stateJson = JSON.stringify(creds.state());
assert.equal(stateJson.includes(KEY), false);
assert.equal(creds.state().apiKeyHint, KEY.slice(-4));

// API 모드 env에는 저장한 키가 있고, AETHER_ 비밀은 새지 않는다
env = claudeModelEnv(creds);
assert.equal(env.ANTHROPIC_API_KEY, KEY);
assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
assert.equal(env.AETHER_CLAUDE_API_KEY, undefined);

// 구독으로 바꿔도 키는 남는다
creds.setMode("subscription");
assert.equal(creds.state().apiKeyHint, KEY.slice(-4));
assert.equal(claudeModelEnv(creds).ANTHROPIC_API_KEY, undefined);
creds.setMode("api_key");
assert.equal(creds.state().current, "api_key");

// 삭제: 줄 제거, 다른 줄 보존, 구독으로 복귀
creds.setApiKey(null);
assert.equal(fs.readFileSync(envFile, "utf8"), "AETHER_JWT_SECRET=keepme\nOTHER=1\n");
assert.equal(process.env.AETHER_CLAUDE_API_KEY, undefined);
assert.deepEqual(creds.state(), { modes: ["subscription", "api_key"], current: "subscription" });

// 읽을 수 없는 .env는 덮어쓰지 않고 던진다(디렉터리로 읽기 오류를 만든다)
const badEnv = path.join(dir, "bad");
fs.mkdirSync(path.join(badEnv, ".env"), { recursive: true });
const badCreds = createClaudeCredentials(() => ({ modeFile: path.join(badEnv, "m.json"), envFile: path.join(badEnv, ".env") }));
assert.throws(() => badCreds.setApiKey(KEY));
assert.equal(fs.statSync(path.join(badEnv, ".env")).isDirectory(), true);
delete process.env.AETHER_CLAUDE_API_KEY;

// 깨진 모드 파일은 구독
fs.writeFileSync(modeFile, "{깨짐");
assert.equal(creds.state().current, "subscription");

fs.rmSync(dir, { recursive: true, force: true });
console.log("claude_credentials: 통과");
