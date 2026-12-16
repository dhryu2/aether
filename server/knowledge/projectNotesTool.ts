/**
 * 프로젝트 메모·할 일 도구 `project_notes` — AI와 오른쪽 「프로젝트 > 메모」 탭의 양방향 통로.
 *
 * 정의는 provider 중립 서술자 하나다. 다섯 AI 제공자 모두가 같은 MCP 도구로 현재 프로젝트의
 * 체크리스트와 마크다운 메모를 읽고 쓸 수 있다. 프로젝트 기준 경로는 서버가 세션에서 해석해 넘기므로
 * 모델이 다른 프로젝트의 메모에 교차 접근할 수 없다.
 */
import { randomUUID } from "node:crypto";
import type { ProjectNotesResponse, ProjectTodoItem } from "../../shared/project";
import { pick } from "../i18n";
import { MAX_NOTES_CHARS, MAX_TODOS, readProjectNotes, writeProjectNotes } from "../sessions/projectNotes";
import { textResult, type KnowledgeToolDefinition, type KnowledgeToolResult } from "./types";

const ACTIONS = ["read", "add_todo", "toggle_todo", "remove_todo", "append_memo", "set_memo"] as const;
type Action = (typeof ACTIONS)[number];
const MAX_TODO_TEXT = 500;

/** 시스템 안내문에 붙는 프로젝트 메모 사용 안내. */
export function PROJECT_NOTES_NUDGE(): string {
  return pick({
    ko: [
      "[Aether 프로젝트 메모] 사용자가 '메모해줘', 'TODO에 추가해줘', '할 일에 넣어줘', '메모 확인해줘', 'TODO 확인해줘'처럼 프로젝트 메모나 할 일을 읽거나 기록해 달라고 하면 aether 도구 project_notes를 사용하라.",
      "이 메모와 할 일은 오른쪽 「프로젝트 > 메모」 탭과 실시간으로 공유된다(세션 작업 단계 표시용인 todo_update와는 별개다).",
    ].join("\n"),
    en: [
      "[Aether project notes] When the user asks to read or save project notes or to-dos (e.g. 'add to TODO', 'take a note', 'check my notes'), use the aether tool project_notes.",
      "These notes and to-dos are shared live with the right-hand Project > Notes panel (separate from todo_update, which shows your current turn steps).",
    ].join("\n"),
  });
}

function formatNotes(notes: ProjectNotesResponse): string {
  const todoLines = notes.todos.length
    ? notes.todos.map((item) => `- [${item.done ? "x" : " "}] (${item.id}) ${item.text}`).join("\n")
    : pick({ ko: "(할 일 없음)", en: "(no to-dos)" });
  const memoBody = notes.markdown.trim()
    ? notes.markdown
    : pick({ ko: "(메모 없음)", en: "(empty)" });
  return pick({
    ko: `## 할 일 (${notes.todos.length}개)\n${todoLines}\n\n## 프로젝트 메모\n${memoBody}`,
    en: `## To-dos (${notes.todos.length})\n${todoLines}\n\n## Project memo\n${memoBody}`,
  });
}

/** todo_id 정확 일치, 없으면 text 대소문자 무시 포함으로 유일한 항목 하나를 찾는다. */
function findTodoIndex(todos: readonly ProjectTodoItem[], todoId: string, text: string): { index: number } | { error: string } {
  if (todoId) {
    const exact = todos.findIndex((t) => t.id === todoId);
    if (exact >= 0) return { index: exact };
    return { error: pick({ ko: `id '${todoId}'에 해당하는 할 일을 찾지 못했다.`, en: `No to-do found with id '${todoId}'.` }) };
  }
  if (!text) {
    return { error: pick({ ko: "대상을 지정하려면 todo_id 또는 text가 필요하다.", en: "Provide todo_id or text to identify the to-do." }) };
  }
  const needle = text.toLowerCase();
  const exactText = todos.findIndex((t) => t.text.trim().toLowerCase() === needle);
  if (exactText >= 0) return { index: exactText };
  const matches = todos.map((t, i) => ({ t, i })).filter(({ t }) => t.text.toLowerCase().includes(needle));
  if (matches.length === 1) return { index: matches[0].i };
  if (matches.length > 1) {
    return {
      error: pick({
        ko: `'${text}'와 겹치는 할 일이 ${matches.length}개다. todo_id로 정확히 지정해 달라.`,
        en: `${matches.length} to-dos match '${text}'. Specify todo_id explicitly.`,
      }),
    };
  }
  return { error: pick({ ko: `'${text}'에 해당하는 할 일을 찾지 못했다.`, en: `No to-do matching '${text}'.` }) };
}

export function projectNotesToolDef(): KnowledgeToolDefinition {
  return {
    name: "project_notes",
    binding: "session",
    autoApprove: true,
    description: pick({
      ko:
        "현재 프로젝트의 「프로젝트 > 메모」 탭에 저장된 할 일(TODO)과 마크다운 메모를 읽거나 수정한다. " +
        "action: read(전체 읽기), add_todo(할 일 추가), toggle_todo(할 일 완료 토글), remove_todo(할 일 삭제), " +
        "append_memo(메모 끝에 문장 이어 붙이기), set_memo(메모 본문 전체 교체).",
      en:
        "Read or update the current project's to-do checklist and markdown memo shown in the Project > Notes panel. " +
        "action: read, add_todo, toggle_todo, remove_todo, append_memo, or set_memo.",
    }),
    parameters: {
      action: {
        kind: "enum",
        values: ACTIONS,
        description: pick({ ko: "수행할 동작.", en: "Action to perform." }),
      },
      text: {
        kind: "string",
        optional: true,
        description: pick({
          ko: "add_todo·append_memo·set_memo의 내용, 또는 toggle_todo·remove_todo에서 항목을 찾을 글자.",
          en: "Content for add_todo/append_memo/set_memo, or matching text for toggle_todo/remove_todo.",
        }),
      },
      todo_id: {
        kind: "string",
        optional: true,
        description: pick({
          ko: "toggle_todo·remove_todo 대상 할 일의 id(read 결과의 괄호 안 값).",
          en: "Target to-do id for toggle_todo/remove_todo (shown in parentheses by read).",
        }),
      },
    },
    async handler(args, ctx): Promise<KnowledgeToolResult> {
      const action = ACTIONS.find((a) => a === args.action) as Action | undefined;
      if (!action) return textResult(pick({ ko: "지원하지 않는 action이다.", en: "Unsupported action." }));
      const projectPath = ctx.projectPath || ctx.cwd;
      const text = typeof args.text === "string" ? args.text : "";
      const trimmed = text.trim();
      const todoId = typeof args.todo_id === "string" ? args.todo_id.trim() : "";

      const current = readProjectNotes(projectPath);

      if (action === "read") {
        return textResult(formatNotes(current));
      }

      if (action === "add_todo") {
        if (!trimmed) return textResult(pick({ ko: "추가할 할 일 text가 비어 있다.", en: "text is required for add_todo." }));
        if (current.todos.length >= MAX_TODOS) {
          return textResult(pick({ ko: `할 일은 최대 ${MAX_TODOS}개까지 저장할 수 있다.`, en: `At most ${MAX_TODOS} to-dos are allowed.` }));
        }
        const clipped = Array.from(trimmed).slice(0, MAX_TODO_TEXT).join("");
        const item: ProjectTodoItem = { id: randomUUID().slice(0, 8), text: clipped, done: false };
        writeProjectNotes(projectPath, { markdown: current.markdown, todos: [...current.todos, item] });
        return textResult(pick({ ko: `할 일을 추가했다: (${item.id}) ${item.text}`, en: `Added to-do: (${item.id}) ${item.text}` }));
      }

      if (action === "toggle_todo") {
        const found = findTodoIndex(current.todos, todoId, trimmed);
        if ("error" in found) return textResult(found.error);
        const target = current.todos[found.index];
        const nextTodos = current.todos.map((t, i) => (i === found.index ? { ...t, done: !t.done } : t));
        writeProjectNotes(projectPath, { markdown: current.markdown, todos: nextTodos });
        const state = !target.done ? pick({ ko: "완료", en: "done" }) : pick({ ko: "미완료", en: "open" });
        return textResult(pick({ ko: `할 일을 ${state}로 바꿨다: (${target.id}) ${target.text}`, en: `Marked to-do as ${state}: (${target.id}) ${target.text}` }));
      }

      if (action === "remove_todo") {
        const found = findTodoIndex(current.todos, todoId, trimmed);
        if ("error" in found) return textResult(found.error);
        const target = current.todos[found.index];
        const nextTodos = current.todos.filter((_, i) => i !== found.index);
        writeProjectNotes(projectPath, { markdown: current.markdown, todos: nextTodos });
        return textResult(pick({ ko: `할 일을 삭제했다: (${target.id}) ${target.text}`, en: `Removed to-do: (${target.id}) ${target.text}` }));
      }

      if (action === "append_memo") {
        if (!trimmed) return textResult(pick({ ko: "추가할 메모 text가 비어 있다.", en: "text is required for append_memo." }));
        const nextMarkdown = current.markdown.trimEnd() ? `${current.markdown.trimEnd()}\n\n${trimmed}` : trimmed;
        if (nextMarkdown.length > MAX_NOTES_CHARS) {
          return textResult(pick({ ko: `메모가 최대 길이(${MAX_NOTES_CHARS}자)를 넘는다.`, en: `Memo exceeds the ${MAX_NOTES_CHARS}-character limit.` }));
        }
        writeProjectNotes(projectPath, { markdown: nextMarkdown, todos: current.todos });
        return textResult(pick({ ko: "프로젝트 메모에 내용을 추가했다.", en: "Appended to the project memo." }));
      }

      // set_memo
      if (text.length > MAX_NOTES_CHARS) {
        return textResult(pick({ ko: `메모가 최대 길이(${MAX_NOTES_CHARS}자)를 넘는다.`, en: `Memo exceeds the ${MAX_NOTES_CHARS}-character limit.` }));
      }
      writeProjectNotes(projectPath, { markdown: text, todos: current.todos });
      return textResult(pick({ ko: "프로젝트 메모를 저장했다.", en: "Saved the project memo." }));
    },
  };
}
