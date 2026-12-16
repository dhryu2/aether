/**
 * 프로젝트별 메모장(마크다운 + 체크리스트) 저장.
 * 프로젝트 폴더에는 아무것도 쓰지 않고 Aether 데이터 폴더 `project-notes/<키>.json`에만 둔다.
 * 키는 정규화한 프로젝트 경로의 해시라서, 같은 폴더를 보는 세션(원본·작업 복사본)이 한 메모를 나눠 쓴다.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ProjectNotesResponse, ProjectNotesSaveBody, ProjectTodoItem } from "../../shared/project";
import { config } from "../config";
import { ProjectGitError } from "./projectGit";
import { canonPath } from "./workspaceFiles";

export const MAX_NOTES_CHARS = 50_000;
export const MAX_TODOS = 200;
const MAX_TODO_ID = 64;
const MAX_TODO_TEXT = 500;

export const projectNotesKey = (projectPath: string): string =>
  createHash("sha256").update(canonPath(projectPath)).digest("hex").slice(0, 24);

const fileOf = (key: string) => path.join(config.dataDir, "project-notes", `${key}.json`);

export function readProjectNotes(projectPath: string): ProjectNotesResponse {
  const key = projectNotesKey(projectPath);
  const empty: ProjectNotesResponse = { projectKey: key, markdown: "", todos: [], updatedAt: 0 };
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(key), "utf8")) as Partial<ProjectNotesResponse>;
    if (typeof raw.markdown !== "string" || !Array.isArray(raw.todos)) return empty;
    return { projectKey: key, markdown: raw.markdown, todos: raw.todos, updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0 };
  } catch {
    return empty; // 파일이 없거나 JSON이 깨졌으면 빈 메모로 본다.
  }
}

/** 본문을 검증해 정리한 값을 돌려준다. 잘못되면 400. */
export function parseNotesBody(body: unknown): ProjectNotesSaveBody {
  const bad = () => new ProjectGitError(400, "routes.project.bodyInvalid");
  if (!body || typeof body !== "object") throw bad();
  const { markdown, todos } = body as Record<string, unknown>;
  if (typeof markdown !== "string" || markdown.length > MAX_NOTES_CHARS) throw bad();
  if (!Array.isArray(todos) || todos.length > MAX_TODOS) throw bad();
  const clean: ProjectTodoItem[] = todos.map((t) => {
    if (!t || typeof t !== "object") throw bad();
    const { id, text, done } = t as Record<string, unknown>;
    if (typeof id !== "string" || id.length < 1 || id.length > MAX_TODO_ID) throw bad();
    if (typeof text !== "string" || !text.trim() || text.length > MAX_TODO_TEXT) throw bad();
    if (typeof done !== "boolean") throw bad();
    return { id, text, done };
  });
  return { markdown, todos: clean };
}

export function writeProjectNotes(projectPath: string, body: ProjectNotesSaveBody): ProjectNotesResponse {
  const key = projectNotesKey(projectPath);
  const out: ProjectNotesResponse = { projectKey: key, markdown: body.markdown, todos: body.todos, updatedAt: Date.now() };
  const dir = path.dirname(fileOf(key));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${key}.${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 });
  fs.renameSync(tmp, fileOf(key));
  return out;
}
