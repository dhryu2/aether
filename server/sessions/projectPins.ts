/**
 * 사용자가 프로젝트 목록에 직접 고정해 둔 폴더 저장.
 * 프로젝트 폴더에는 아무것도 쓰지 않고 Aether 데이터 폴더 `project-pins.json`에만 둔다.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config";
import { resolveWorkFolder } from "./safePath";
import { canonPath } from "./workspaceFiles";

export const MAX_PINNED_PROJECTS = 100;

export type PinnedProject = {
  path: string;
  addedAt: number;
};

const fileOf = () => path.join(config.dataDir, "project-pins.json");

export function readPinnedProjects(): PinnedProject[] {
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(), "utf8")) as { pins?: unknown };
    if (!Array.isArray(raw.pins)) return [];
    const seen = new Set<string>();
    const out: PinnedProject[] = [];
    for (const item of raw.pins) {
      if (!item || typeof item !== "object") continue;
      const p = (item as { path?: unknown }).path;
      const addedAt = (item as { addedAt?: unknown }).addedAt;
      if (typeof p !== "string" || !p.trim()) continue;
      const key = canonPath(p);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ path: p, addedAt: typeof addedAt === "number" && Number.isFinite(addedAt) ? addedAt : 0 });
      if (out.length >= MAX_PINNED_PROJECTS) break;
    }
    return out;
  } catch {
    return [];
  }
}

function writePinnedProjects(pins: PinnedProject[]): void {
  const file = fileOf();
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.project-pins.${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ pins }), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 폴더를 검증한 뒤 고정 목록에 추가한다. 이미 있으면 시각만 최신으로 올린다. */
export function addPinnedProject(rawPath: string): PinnedProject {
  const resolved = resolveWorkFolder(rawPath);
  const key = canonPath(resolved);
  const pins = readPinnedProjects().filter((p) => canonPath(p.path) !== key);
  const entry: PinnedProject = { path: resolved, addedAt: Date.now() };
  pins.unshift(entry);
  writePinnedProjects(pins.slice(0, MAX_PINNED_PROJECTS));
  return entry;
}

/** 고정 목록에서 해당 폴더를 뺀다. 실제로 지웠으면 true. */
export function removePinnedProject(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed) return false;
  const key = canonPath(trimmed);
  const prev = readPinnedProjects();
  const next = prev.filter((p) => canonPath(p.path) !== key);
  if (next.length === prev.length) return false;
  writePinnedProjects(next);
  return true;
}
