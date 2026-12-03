import { FailureTracker } from "../failureTracking";
/**
 * Antigravity ACP 이벤트의 디스크 축소.
 *
 * 라이브는 받은 그대로, 디스크에는 자른·가린 것만. 청크는 codec이 라이브 전용으로 걸러 여기까지 안 온다.
 * agy는 도구 인자를 `args`와 `rawInput`에 같은 값으로 두 번 싣는다. 가릴 때는 둘을 함께 가린다.
 */
import { config } from "../../config";
import { st } from "../../i18n";
import { isControlEvent, type AetherEvent } from "../../types";
import { clampString } from "../../sessions/persistFilter";
import { isSecretPath, touchesSecret } from "../../sessions/secretPaths";
import type { ProviderPersistFilter } from "../../sessions/codec/types";

const jsonFailures = new FailureTracker();

const redactedResult = () => st("notice.persist.redactedResult");

/**
 * 인자 칸 이름 판정. 인자 이름은 도구마다 달라(Path, AbsolutePath, TargetFile …) 이름 모양으로 본다.
 * 경로 후보는 넓게 본다(과하게 가려도 안전하다). 값을 남겨도 되는 칸은 좁게 본다 — TargetContent처럼
 * 내용을 담은 칸이 "target"이라는 이름 때문에 남으면 비밀이 샌다.
 */
const PATH_KEY = /path|file|target|dir|uri|url/i;
const KEEP_KEY = /(path|file|dir|directory|uri|url)$/i;
const COMMAND_KEY = /^(commandline|command|cmd)$/i;
const GLOB_KEY = /glob|pattern|include/i;

function clampJson(value: unknown, max: number): unknown {
  if (value === undefined || value === null) return value;
  if (typeof value === "string") return clampString(value, max);
  let text: string;
  try {
    text = JSON.stringify(value);
    jsonFailures.clear("session.json.encode");
  } catch (error) {
    jsonFailures.report(error, { component: "session", operation: "session.json.encode", severity: "warning" });
    return value;
  }
  return text.length > max ? clampString(text, max) : value;
}

function looksSecretPath(v: unknown): boolean {
  return typeof v === "string" && isSecretPath(v);
}

/** 도구 인자(레코드)가 비밀 경로·명령을 가리키는가. 제목도 명령 자리로 같이 본다. */
function inputTouchesSecret(input: unknown, title?: unknown): boolean {
  const a = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const entries = Object.entries(a);
  return touchesSecret({
    // 경로를 배열에 담아 보내는 도구도 있다. 한 겹 펼쳐서 본다.
    paths: entries.filter(([k]) => PATH_KEY.test(k)).flatMap(([, v]) => (Array.isArray(v) ? v : [v])),
    globs: entries.filter(([k]) => GLOB_KEY.test(k)).map(([, v]) => v),
    command: entries.filter(([k]) => COMMAND_KEY.test(k)).map(([, v]) => v).find((v) => typeof v === "string") as string | undefined,
  }) || (typeof title === "string" && touchesSecret({ command: title }));
}

/** 인자 한 벌을 축소한다. 비밀 호출이면 문자열인 경로·명령 칸과 숫자·불리언 외에는 값을 가린다(경로 칸에 담긴 객체·배열도 가린다). */
function shrinkInput(input: Record<string, unknown>, secret: boolean, max: number): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    const keep = ((KEEP_KEY.test(k) || COMMAND_KEY.test(k)) && typeof v === "string") || typeof v === "number" || typeof v === "boolean";
    next[k] = secret && !keep ? redactedResult() : clampJson(v, max);
  }
  return next;
}

/** ACP diff 블록의 본문을 가린다. 블록 자신의 경로나 알림의 locations 중 하나라도 비밀이면 대상이다. */
function redactSecretDiffs(update: Record<string, unknown>, secretCall: boolean): unknown {
  const content = update.content;
  if (!Array.isArray(content)) return content;
  const locations = Array.isArray(update.locations) ? update.locations.map((l) => (l as { path?: unknown } | null)?.path) : [];
  const updateSecret = secretCall || locations.some(looksSecretPath);
  let changed = false;
  const next = content.map((block) => {
    const b = block as { type?: unknown; path?: unknown; oldText?: unknown; newText?: unknown } | null;
    if (b?.type !== "diff" || !(updateSecret || looksSecretPath(b.path))) return block;
    changed = true;
    // oldText가 없으면 새 파일이라는 뜻이므로 그대로 둔다.
    return { ...b, ...(typeof b.oldText === "string" ? { oldText: redactedResult() } : {}), newText: redactedResult() };
  });
  return changed ? next : content;
}

function shrinkUpdate(update: Record<string, unknown>, max: number, secretCall: boolean): Record<string, unknown> {
  const next: Record<string, unknown> = { ...update };
  for (const key of ["title", "kind", "status"] as const) {
    if (typeof next[key] === "string") next[key] = clampString(next[key] as string, max);
  }
  for (const key of ["args", "rawInput"] as const) {
    const v = next[key];
    if (v && typeof v === "object" && !Array.isArray(v)) next[key] = shrinkInput(v as Record<string, unknown>, secretCall, max);
  }
  if ("content" in next) {
    // 비밀 호출이면 diff 아닌 블록(읽은 파일 본문)도 통째로 가린다.
    const blocks = redactSecretDiffs(next, secretCall);
    next.content = clampJson(
      secretCall && Array.isArray(blocks) ? blocks.map((b) => ((b as { type?: unknown } | null)?.type === "diff" ? b : redactedResult())) : blocks,
      max,
    );
  }
  if ("rawOutput" in next) next.rawOutput = secretCall && next.rawOutput != null ? redactedResult() : clampJson(next.rawOutput, max);
  return next;
}

function updateOf(ev: AetherEvent): Record<string, unknown> | undefined {
  if (ev.kind !== "antigravity") return undefined;
  const msg = ev.msg as { method?: unknown; params?: { update?: unknown } };
  const u = msg?.method === "session/update" ? msg.params?.update : undefined;
  return u && typeof u === "object" ? (u as Record<string, unknown>) : undefined;
}

export class AntigravityPersistFilter implements ProviderPersistFilter {
  /** 비밀 파일을 가리킨 호출의 id. 결과(tool_call_update)는 호출과 다른 사건으로 오므로 기억해 둔다. */
  private readonly secretCalls = new Set<string>();

  /** 재시작 때 저장본의 호출 사건으로 상태를 되살린다(저장본의 인자는 경로와 명령을 남긴다). */
  restore(ev: AetherEvent): void {
    const u = updateOf(ev);
    if (!u || (u.sessionUpdate !== "tool_call" && u.sessionUpdate !== "tool_call_update")) return;
    const id = u.toolCallId;
    const locations = Array.isArray(u.locations) ? u.locations.map((l) => (l as { path?: unknown } | null)?.path) : [];
    if (typeof id === "string" && (inputTouchesSecret(u.rawInput, u.title) || inputTouchesSecret(u.args, u.title) || touchesSecret({ paths: locations }))) this.secretCalls.add(id);
  }

  apply(ev: AetherEvent): AetherEvent | null {
    this.restore(ev);
    if (isControlEvent(ev, "permission_request")) {
      const input = ev.req.input ?? {};
      const secret = inputTouchesSecret(input);
      const next = shrinkInput(input, secret, config.persistMaxFieldChars);
      return JSON.stringify(next) === JSON.stringify(input) ? ev : { ...ev, req: { ...ev.req, input: next } };
    }
    if (ev.kind !== "antigravity") return ev;
    const msg = ev.msg as { method?: unknown; params?: unknown };
    if (msg?.method !== "session/update") return ev;
    const params = msg.params as { update?: Record<string, unknown> } | undefined;
    const update = params?.update;
    if (!update || typeof update !== "object") return ev;
    const id = update.toolCallId;
    const shrunk = shrinkUpdate(update, config.persistMaxFieldChars, typeof id === "string" && this.secretCalls.has(id));
    return { ...ev, msg: { ...msg, params: { ...params, update: shrunk } } } as AetherEvent;
  }
}
