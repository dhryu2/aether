/**
 * 사용자가 등록한 외부 ACP 에이전트 목록 — `<dataDir>/acp-providers.json`(0600).
 *
 * 명령은 셸을 거치지 않고 실행 파일과 인자 배열로만 띄운다. 그래서 이름이나 절대 경로만 받고,
 * 제어문자처럼 화면과 기록을 속일 수 있는 글자는 저장 전에 거절한다. 손으로 고친 파일도 같은 검사를 지난다.
 */
import fs from "node:fs";
import path from "node:path";
import type { CustomAcpAgent } from "../../../shared/http";
import { config } from "../../config";
import { writeAtomic } from "../../setup/save";
import { FailureTracker } from "../failureTracking";

export const MAX_ACP_AGENTS = 20;
const ID_RE = /^acp:[a-z0-9][a-z0-9-]{0,31}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export type AcpConfigError = "idInvalid" | "nameInvalid" | "commandInvalid" | "argsInvalid" | "duplicate" | "limit";

export const isAcpProviderId = (id: string): boolean => ID_RE.test(id);

const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max && !CONTROL_RE.test(v);
const isArgs = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 32 && v.every((a) => text(a, 256));

/** 실행 파일 이름이거나 절대 경로만. 상대 경로는 서버의 작업 폴더에 따라 다른 파일을 가리키므로 받지 않는다. */
function isCommand(command: string): boolean {
  if (!command || command.startsWith("-") || command === "." || command === "..") return false;
  return !/[\\/]/.test(command) || path.isAbsolute(command);
}

export function parseAcpAgent(raw: unknown): { value: CustomAcpAgent } | { error: AcpConfigError } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (typeof r.id !== "string" || !isAcpProviderId(r.id)) return { error: "idInvalid" };
  if (!text(r.displayName, 60) || !r.displayName.trim()) return { error: "nameInvalid" };
  if (!text(r.command, 256) || !isCommand(r.command.trim())) return { error: "commandInvalid" };
  const args = r.args ?? [];
  if (!isArgs(args) || (r.terminalArgs != null && !isArgs(r.terminalArgs))) return { error: "argsInvalid" };
  return {
    value: {
      id: r.id,
      displayName: r.displayName.trim(),
      command: r.command.trim(),
      args: [...args],
      ...(r.terminalArgs != null ? { terminalArgs: [...(r.terminalArgs as string[])] } : {}),
    },
  };
}

const file = () => path.join(config.dataDir, "acp-providers.json");
const failures = new FailureTracker();

function load(): CustomAcpAgent[] {
  const raw: unknown = JSON.parse(fs.readFileSync(file(), "utf8"));
  if (!Array.isArray(raw)) throw new Error("외부 ACP 에이전트 설정이 배열이 아니다");
  const out: CustomAcpAgent[] = [];
  for (const item of raw) {
    const parsed = parseAcpAgent(item);
    if ("error" in parsed || out.some((a) => a.id === parsed.value.id) || out.length >= MAX_ACP_AGENTS) throw new Error("외부 ACP 에이전트 설정에 잘못된 항목이 있다");
    out.push(parsed.value);
  }
  return out;
}

/** 부팅 때 읽는다. 파일이 없으면 빈 목록이고, 깨졌으면 오류를 남기고 빈 목록으로 시작한다(파일은 그대로 둔다). */
export function readAcpAgents(): CustomAcpAgent[] {
  try {
    return load();
  } catch (error) {
    failures.file(error, { component: "providers", operation: "acp.config.load" }, file());
    return [];
  }
}

/** 저장 전용 읽기. 깨진 파일을 빈 목록으로 보고 덮으면 등록이 사라지므로, 파일이 없을 때만 빈 목록이다. */
function loadForWrite(): CustomAcpAgent[] {
  try {
    return load();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function save(agents: CustomAcpAgent[]): void {
  fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  writeAtomic(file(), JSON.stringify(agents, null, 2), 0o600);
}

export function addAcpAgent(raw: unknown): { value: CustomAcpAgent } | { error: AcpConfigError } {
  const parsed = parseAcpAgent(raw);
  if ("error" in parsed) return parsed;
  const agents = loadForWrite();
  if (agents.some((a) => a.id === parsed.value.id)) return { error: "duplicate" };
  if (agents.length >= MAX_ACP_AGENTS) return { error: "limit" };
  save([...agents, parsed.value]);
  return parsed;
}

export function removeAcpAgent(id: string): void {
  save(loadForWrite().filter((a) => a.id !== id));
}
