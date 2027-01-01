/**
 * agy가 `available_commands_update`로 알려 준 명령 → Aether 메뉴에 올릴 목록.
 *
 * `compact`는 모델 턴이 아닌 압축 작업으로 실행하므로 `startsTurn: false`로 노출한다.
 * `session/resume` 직후에는 명령 목록 알림이 늦게 오거나 생략될 수 있어 내장 `compact`를 항상 보강한다.
 */
import type { RuntimeCommand } from "../types";

const ANTIGRAVITY_LOCAL_COMMANDS = new Set(["compact"]);

export const ANTIGRAVITY_COMPACT_COMMAND: RuntimeCommand = {
  name: "compact",
  description: { byLocale: { ko: "대화 기록 압축", en: "Compact conversation history" } },
  argumentHint: {},
  startsTurn: false,
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function antigravityMenuCommands(raw: unknown): RuntimeCommand[] {
  const out: RuntimeCommand[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw) ? raw : []) {
    const rec = asRecord(item);
    const name = typeof rec?.name === "string" ? rec.name.replace(/^\//, "").trim().toLowerCase() : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const description = typeof rec?.description === "string" && rec.description.trim() ? rec.description.trim() : name;
    out.push({ name, description: { text: description }, argumentHint: {}, startsTurn: !ANTIGRAVITY_LOCAL_COMMANDS.has(name) });
  }
  return out;
}

/** 동적 알림에 아직 없어도 내장 `/compact`를 보강한다. 동적 목록이 이미 있으면 그 설명과 순서를 유지한다. */
export function withAntigravityBuiltins(cmds: readonly RuntimeCommand[]): RuntimeCommand[] {
  const out: RuntimeCommand[] = cmds.map((c) => ({ ...c, aliases: c.aliases ? [...c.aliases] : undefined }));
  if (!out.some((c) => c.name === "compact")) out.push({ ...ANTIGRAVITY_COMPACT_COMMAND });
  return out;
}
