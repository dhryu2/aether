/**
 * Claude 인증 방식(구독 또는 API 키).
 *
 * - 현재 방식은 데이터 폴더의 작은 JSON 파일에 둔다(없거나 깨졌으면 구독). 새 세션을 열 때마다 읽는다.
 * - API 키는 서버 설정 폴더의 `.env`에 `AETHER_CLAUDE_API_KEY`로 저장하고 `process.env`에도 바로 반영한다.
 *   `isAetherSecretName`이 이 이름을 걸러 모델 프로세스로 새지 않는다. 일부러 줄 때만 `claudeModelEnv`가 얹는다.
 * - 방식을 구독으로 바꿔도 키는 지우지 않는다. 지우는 것은 `setApiKey(null)`뿐이다.
 */
import fs from "node:fs";
import path from "node:path";
import { config } from "../../config";
import { reportError } from "../../observability/report";
import { writeAtomic } from "../../setup/save";
import { modelEnv } from "../modelEnv";
import { CredentialInputError, type CredentialMode, type CredentialState, type ProviderCredentials } from "../types";

const KEY_ENV = "AETHER_CLAUDE_API_KEY";
// 줄바꿈·`=`·공백이 들어갈 수 없는 형식이라 .env 줄 주입이 불가능하다.
const KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,200}$/;

type Files = { modeFile: string; envFile: string };

/** 설치본은 서버가 읽은 설정 파일 옆의 .env, 개발 실행은 서버 폴더의 .env(`--env-file`과 같은 곳)다. */
function defaultFiles(): Files {
  const cfg = process.env.AETHER_CONFIG?.trim();
  return {
    modeFile: path.join(config.dataDir, "claude-credential-mode.json"),
    envFile: cfg ? path.join(path.dirname(cfg), ".env") : path.resolve(".env"),
  };
}

export function createClaudeCredentials(files: () => Files = defaultFiles): ProviderCredentials & { currentKey(): string | undefined } {
  const storedKey = () => process.env[KEY_ENV]?.trim() || undefined;
  const readMode = (): CredentialMode => {
    try {
      const raw = JSON.parse(fs.readFileSync(files().modeFile, "utf8")) as { mode?: unknown };
      if (raw.mode === "api_key" || raw.mode === "subscription") return raw.mode;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") void reportError(e, { component: "providers", operation: "claude_credential_mode.load" });
    }
    return "subscription";
  };
  const writeMode = (mode: CredentialMode) => {
    const f = files().modeFile;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    writeAtomic(f, JSON.stringify({ mode }), 0o600);
  };
  // 키 줄만 바꾸고 다른 줄은 보존한다. key가 null이면 줄을 지운다.
  const writeKeyLine = (key: string | null) => {
    const f = files().envFile;
    let kept = "";
    try { kept = fs.readFileSync(f, "utf8"); } catch (e) {
      // 파일이 없을 때만 새로 만든다. 읽지 못한 기존 파일을 빈 값으로 덮어쓰면 다른 줄이 사라진다.
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
    }
    kept = kept.split(/\r?\n/).filter((l) => l.trim() && !new RegExp(`^\\s*${KEY_ENV}\\s*=`).test(l)).map((l) => `${l}\n`).join("");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    writeAtomic(f, key ? `${kept}${KEY_ENV}=${key}\n` : kept, 0o600);
    if (key) process.env[KEY_ENV] = key;
    else delete process.env[KEY_ENV];
  };
  return {
    currentKey: () => (readMode() === "api_key" ? storedKey() : undefined),
    state(): CredentialState {
      const key = storedKey();
      return { modes: ["subscription", "api_key"], current: readMode(), ...(key ? { apiKeyHint: key.slice(-4) } : {}) };
    },
    setMode(mode) {
      if (mode === "api_key" && !storedKey()) throw new CredentialInputError("key_missing");
      writeMode(mode);
    },
    setApiKey(key) {
      if (key !== null && !KEY_RE.test(key)) throw new CredentialInputError("invalid_key");
      writeKeyLine(key);
      writeMode(key ? "api_key" : "subscription");
    },
  };
}

export const claudeCredentials = createClaudeCredentials();

/** 부모 Claude Code 세션이 자식에게 물려주는 신원·연결 값. 사용자가 일부러 넣는 Claude 설정 값은 여기 넣지 않는다. */
const INHERITED_CLAUDE_SESSION_VARS = [
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
];

/**
 * 모델 프로세스에 넘길 환경. API 키 방식이면 저장한 키를 얹고, 구독이면 부모 환경에서 온 키·토큰을 지운다
 * (남아 있으면 CLI가 구독 대신 그 키로 요금을 낸다).
 */
export function claudeModelEnv(
  creds: { currentKey(): string | undefined } = claudeCredentials,
  tagAsAether: boolean = config.claudeEntrypointAether,
): NodeJS.ProcessEnv {
  const key = creds.currentKey();
  const env = modelEnv();
  // 서버를 띄운 터미널 Claude 세션의 신원 값이 대물림되면 이 세션이 그 클라이언트인 척하게 된다.
  for (const name of INHERITED_CLAUDE_SESSION_VARS) delete env[name];
  // 비워 두면 SDK가 자기 이름(sdk-ts)을 넣는다. 켜면 Aether라고 밝힌다. 다른 값은 받지 않는다.
  if (tagAsAether) env.CLAUDE_CODE_ENTRYPOINT = "aether";
  delete env.ANTHROPIC_AUTH_TOKEN; // 토큰이 키보다 먼저 쓰일 수 있어 두 방식 모두 지운다
  if (key) env.ANTHROPIC_API_KEY = key;
  else delete env.ANTHROPIC_API_KEY;
  return env;
}
