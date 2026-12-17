import { FailureTracker } from "../failureTracking";
/**
 * Grok ACP 이벤트의 디스크 축소 (Phase 10c · D2.3).
 *
 * 라이브는 받은 그대로, 디스크에는 자른·가린 것만. 청크는 codec이 라이브 전용으로 걸러 여기까지 안 온다.
 */
import { config } from "../../config";
import { st } from "../../i18n";
import { isControlEvent, type AetherEvent } from "../../types";
import { clampString } from "../../sessions/persistFilter";
import { isSecretPath, touchesSecret } from "../../sessions/secretPaths";
import type { ProviderPersistFilter } from "../../sessions/codec/types";

const jsonFailures = new FailureTracker();

const redactedResult = () => st("notice.persist.redactedResult");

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

/** 이 도구 인자(레코드)에서 경로 칸, glob 칸, 명령을 뽑아 비밀 판정에 넘긴다. */
const BODY_KEYS = ["content", "new_string", "old_string", "new_source", "blob", "data", "diff"];
function argsTouchSecret(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const a = input as Record<string, unknown>;
  return touchesSecret({ paths: [a.file_path, a.notebook_path, a.path, a.target_file], globs: [a.glob], command: a.command });
}

function looksSecretPath(v: unknown): boolean {
  return typeof v === "string" && isSecretPath(v);
}

/** ACP diff 블록의 본문을 가린다. 블록 자신의 경로, 입력 경로, 알림의 locations 중 하나라도 비밀이면 대상이다. */
function redactSecretDiffs(update: Record<string, unknown>, secretCall: boolean): unknown {
  const content = update.content;
  if (!Array.isArray(content)) return content;
  const raw = update.rawInput as Record<string, unknown> | undefined;
  const locations = Array.isArray(update.locations) ? update.locations.map((l) => (l as { path?: unknown } | null)?.path) : [];
  const updateSecret = secretCall || [raw?.file_path, raw?.path, raw?.target_file, ...locations].some(looksSecretPath);
  let changed = false;
  const next = content.map((block) => {
    const b = block as { type?: unknown; path?: unknown; oldText?: unknown; newText?: unknown } | null;
    if (b?.type !== "diff" || !(updateSecret || looksSecretPath(b.path))) return block;
    changed = true;
    // oldText가 null이면 새 파일이라는 뜻이므로 그대로 둔다.
    return { ...b, ...(typeof b.oldText === "string" ? { oldText: redactedResult() } : {}), newText: redactedResult() };
  });
  return changed ? next : content;
}

function shrinkUpdate(update: Record<string, unknown>, max: number, secretCall: boolean): Record<string, unknown> {
  const next: Record<string, unknown> = { ...update };
  let changed = false;
  for (const key of ["title", "kind", "status"] as const) {
    if (typeof next[key] !== "string") continue;
    const clamped = clampString(next[key] as string, max);
    if (clamped !== next[key]) {
      next[key] = clamped;
      changed = true;
    }
  }
  // 호출 인자는 rawInput 또는 input 칸으로 온다. 둘 다 같은 축소·가림을 받는다.
  for (const field of ["rawInput", "input"] as const) {
    if (!next[field] || typeof next[field] !== "object") continue;
    const raw = { ...(next[field] as Record<string, unknown>) };
    if (secretCall) {
      for (const k of BODY_KEYS) if (k in raw) raw[k] = redactedResult();
      changed = true;
    }
    if (typeof raw.command === "string") {
      const cmd = clampString(raw.command, max);
      if (cmd !== raw.command) {
        raw.command = cmd;
        changed = true;
      }
    }
    for (const k of ["content", "blob", "data", "diff"]) {
      if (typeof raw[k] !== "string") continue;
      const v = clampString(raw[k] as string, max);
      if (v !== raw[k]) {
        raw[k] = v;
        changed = true;
      }
    }
    next[field] = raw;
  }
  if ("content" in next) {
    // 비밀 호출이면 diff 아닌 블록(읽은 파일 본문)도 통째로 가린다.
    const blocks = redactSecretDiffs(next, secretCall);
    const c = clampJson(secretCall && Array.isArray(blocks) ? blocks.map((b) => ((b as { type?: unknown } | null)?.type === "diff" ? b : redactedResult())) : blocks, max);
    if (c !== next.content) {
      next.content = c;
      changed = true;
    }
  }
  if ("rawOutput" in next) {
    const o = secretCall && next.rawOutput != null ? redactedResult() : clampJson(next.rawOutput, max);
    if (o !== next.rawOutput) {
      next.rawOutput = o;
      changed = true;
    }
  }
  return changed ? next : update;
}

function updateOf(ev: AetherEvent): Record<string, unknown> | undefined {
  if (ev.kind !== "grok") return undefined;
  const msg = ev.msg as { method?: unknown; params?: { update?: unknown } };
  const u = msg?.method === "session/update" ? msg.params?.update : undefined;
  return u && typeof u === "object" ? (u as Record<string, unknown>) : undefined;
}

export class GrokPersistFilter implements ProviderPersistFilter {
  /** 비밀 파일을 가리킨 호출의 id. 결과(tool_call_update)는 호출과 다른 사건으로 오므로 기억해 둔다. */
  private readonly secretCalls = new Set<string>();

  /** 재시작 때 저장본의 호출 사건으로 상태를 되살린다(저장본의 rawInput은 경로와 명령을 남긴다). */
  restore(ev: AetherEvent): void {
    const u = updateOf(ev);
    if (!u || (u.sessionUpdate !== "tool_call" && u.sessionUpdate !== "tool_call_update")) return;
    const id = u.toolCallId ?? u.id;
    const locations = Array.isArray(u.locations) ? u.locations.map((l) => (l as { path?: unknown } | null)?.path) : [];
    if (typeof id === "string" && (argsTouchSecret(u.rawInput ?? u.input) || touchesSecret({ paths: locations }))) this.secretCalls.add(id);
  }

  apply(ev: AetherEvent): AetherEvent | null {
    this.restore(ev);
    if (isControlEvent(ev, "permission_request")) {
      const input = ev.req.input ?? {};
      const next = { ...input };
      let changed = false;
      if (typeof next.command === "string") {
        const cmd = clampString(next.command, config.persistMaxFieldChars);
        if (cmd !== next.command) {
          next.command = cmd;
          changed = true;
        }
      }
      const path = next.path ?? next.file_path;
      if (looksSecretPath(path)) {
        for (const k of ["content", "new_string", "old_string", "diff"]) {
          if (k in next) {
            next[k] = redactedResult();
            changed = true;
          }
        }
      }
      return changed ? { ...ev, req: { ...ev.req, input: next } } : ev;
    }
    if (ev.kind !== "grok") return ev;
    const msg = ev.msg as { method?: unknown; params?: unknown };
    if (typeof msg?.method === "string" && (msg.method.startsWith("_x.ai/") || msg.method.startsWith("x.ai/"))) return null;
    if (msg?.method !== "session/update") return ev;
    const params = msg.params as { update?: Record<string, unknown> } | undefined;
    const update = params?.update;
    if (!update || typeof update !== "object") return ev;
    const id = update.toolCallId ?? update.id;
    const shrunk = shrinkUpdate(update, config.persistMaxFieldChars, typeof id === "string" && this.secretCalls.has(id));
    if (shrunk === update) return ev;
    return { ...ev, msg: { ...msg, params: { ...params, update: shrunk } } } as AetherEvent;
  }
}
