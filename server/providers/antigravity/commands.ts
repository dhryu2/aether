/**
 * agy가 `available_commands_update`로 알려 준 명령 → Aether 메뉴에 올릴 목록.
 *
 * agy ACP가 알려 주는 명령은 프롬프트로 보내면 실행되는 것들이라 그대로 올린다.
 */
import type { RuntimeCommand } from "../types";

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
    out.push({ name, description: { text: description }, argumentHint: {}, startsTurn: true });
  }
  return out;
}
