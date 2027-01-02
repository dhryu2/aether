import { failuresFor } from "../../providers/failureTracking";
import { reportError } from "../../observability/report";
/**
 * AntigravityRuntime — Antigravity 세션 1개의 실행부.
 *
 * 세션마다 `agy acp` 프로세스 하나(ACP v1 JSON-RPC stdio). 완료 전 다음 session/prompt를 보내지 않는다.
 * 지식 도구는 Codex와 같은 HTTP 창구를 헤더 토큰으로만 붙인다. 회상은 모델 입력에만 넣는다.
 * 권한 모드와 모델은 세션을 연 뒤 요청으로 정한다. 이어간 세션은 둘이 초기값으로 돌아오므로 열 때마다 다시 정한다.
 * 권한 무시(full)만 실행 인자라서 full을 오갈 때만 프로세스를 다시 띄운다.
 */
import { randomUUID } from "node:crypto";
import { isBlankAssistantText } from "../../../shared/blankAssistantText";
import { pathToFileURL } from "node:url";
import { st } from "../../i18n";
import { buildKnowledgeTools } from "../../knowledge/tools";
import { ANTIGRAVITY_MODE_ID, antigravityAcpArgs } from "../../providers/antigravity/args";
import { antigravityMenuCommands, withAntigravityBuiltins } from "../../providers/antigravity/commands";
import { antigravityChildEnv } from "../../providers/antigravity/env";
import { readAntigravityModels } from "../../providers/antigravity/models";
import { antigravityPermissionPolicy } from "../../providers/antigravity/permissionPolicy";
import { antigravityServices } from "../../providers/antigravity/services";
import {
  ANTIGRAVITY_CLIENT_CAPABILITIES,
  ANTIGRAVITY_CLIENT_INFO,
  AntigravityRpcError,
  AntigravityStdio,
  type AntigravityNotification,
  type AntigravityServerRequest,
} from "../../providers/antigravity/transport";
import { antigravityLimitLine, antigravityLimitResetsAt, isAntigravityRateLimit, readAntigravityAccountUsage } from "../../providers/antigravity/usage";
import { MCP_SERVER_NAME, openKnowledgeBridge, type KnowledgeBridge } from "../../providers/knowledgeBridge";

import { AttachmentStore, type MaterializedAttachment } from "../attachments";
import { previewFromDisk, previewFromUnifiedDiff, readBefore, type MutationPreview } from "../mutationPreview";
import { antigravityToolKind, toolKindOf } from "../normalize/antigravity";
import { resolveFileUnderCwd } from "../safePath";
import { isSecretPath } from "../secretPaths";
import type { AetherQuestion, PermissionMode } from "../../../shared/http";
import type { DocAttachment, ImageAttachment, RawProviderEventBody, SessionEffort } from "../../types";
import type {
  AgentRuntime,
  ContextUsage,
  NormalizedUserInput,
  PermissionAsk,
  PermissionPolicy,
  ProviderUsage,
  QuestionAsk,
  QuestionOutcome,
  RuntimeCommand,
  RuntimeCommandInvocation,
  RuntimeCommandOperation,
  RuntimeCommandResult,
  RuntimeCapabilities,
  RuntimeHandshake,
  RuntimeModel,
  RuntimeStartOptions,
} from "../../providers/types";

type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string }
  | { type: "resource"; resource: { uri: string; mimeType: string; blob?: string; text?: string; name?: string } };

/** 경로를 담은 인자 칸(Path, AbsolutePath, TargetFile …). 비밀 경로 카드에서도 문자열이면 값을 남겨도 되는 칸이다. 이 밖의 칸은 이름만 남기고 값을 가린다. */
const PATH_KEY = /(path|file|dir|directory|uri|url)$/i;
/** 비밀 경로인지 볼 후보 칸. 넓게 본다(과하게 가려도 안전하다). */
const CANDIDATE_KEY = /path|file|target|dir|uri|url/i;
const COMMAND_KEY = /^(commandline|command|cmd)$/i;
const SUMMARY_KEY = /^(toolsummary|description|summary)$/i;

type QueuedTurn = { prompt: ContentBlock[]; files: MaterializedAttachment[]; userText: string; compact?: boolean };

type AgyMsg = { method: string; params?: unknown };

const EXT_BY_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
};
function extOf(mediaType: string): string {
  return EXT_BY_MIME[mediaType] ?? ".bin";
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** 삭제 카드의 미리보기. 지워질 내용을 읽을 수 있으면 보여 주고, 비밀·폴더 밖·읽기 실패면 내용 없는 삭제 카드로 낸다. */
function deletePreview(filePath: string, cwd: string): MutationPreview {
  const bare = () => previewFromUnifiedDiff([{ path: filePath, diff: "", isDelete: true }], cwd)!;
  if (isSecretPath(filePath)) return bare();
  try {
    const b = readBefore(resolveFileUnderCwd(cwd, filePath).real);
    if (b.before == null || b.binary || b.truncated || b.before === "") return bare();
    const lines = b.before.replace(/\n$/, "").split("\n");
    const diff = `@@ -1,${lines.length} +0,0 @@\n${lines.map((l) => `-${l}`).join("\n")}\n`;
    return previewFromUnifiedDiff([{ path: filePath, diff, isDelete: true }], cwd)!;
  } catch {
    return bare();
  }
}

function sessionUpdateOf(n: AntigravityNotification): Record<string, unknown> | null {
  if (n.method !== "session/update") return null;
  const params = asRecord(n.params);
  return params ? asRecord(params.update) : null;
}

/** 도구 호출이 끝났거나 실패해 더는 승인을 기다리지 않는 상태인가. */
function isSettledUpdate(update: Record<string, unknown>): boolean {
  return update.sessionUpdate === "tool_call_update" && /complet|fail|error|cancel|reject|denied/i.test(String(update.status ?? ""));
}

/** 허용·거부 옵션 id. 한 번만(`_once`)이 있으면 그걸, 없으면 세션·항상 범위가 아닌 옵션, 그것도 없을 때만 같은 계열의 아무 옵션을 고른다. */
export function pickOptionId(options: unknown, want: "allow" | "deny"): string | undefined {
  const prefix = want === "allow" ? "allow" : "reject";
  const opts = (Array.isArray(options) ? options : []).map(asRecord).filter((o): o is Record<string, unknown> => !!o);
  const kindOf = (o: Record<string, unknown>) => String(o.kind ?? "");
  const picked =
    opts.find((o) => kindOf(o) === `${prefix}_once`) ??
    opts.find((o) => kindOf(o).startsWith(prefix) && !/session|always|edits/i.test(kindOf(o))) ??
    opts.find((o) => kindOf(o).startsWith(prefix));
  return typeof picked?.optionId === "string" && picked.optionId ? picked.optionId : undefined;
}

const OTHER_SUFFIX = "_other";

type FormQuestion = { key: string; question: AetherQuestion; consts: Map<string, string>; otherKey?: string };

/**
 * `elicitation/create` 폼 → Aether 질문들. 항목마다 `{type:"string", oneOf}`(단일) 또는 `{type:"array", items:{anyOf}}`(복수)이고,
 * 짝이 되는 `<키>_other` 칸이 있으면 직접 쓴 답을 받을 수 있다. 모르는 모양이 하나라도 있으면 null(질문 전체를 건너뛴다).
 */
export function parseElicitationForm(params: unknown): FormQuestion[] | null {
  const props = asRecord(asRecord(asRecord(params)?.requestedSchema)?.properties);
  if (!props) return null;
  const out: FormQuestion[] = [];
  for (const [key, raw] of Object.entries(props)) {
    if (key.endsWith(OTHER_SUFFIX) && key.slice(0, -OTHER_SUFFIX.length) in props) continue;
    const p = asRecord(raw);
    const multi = p?.type === "array";
    const choices = multi ? asRecord(p?.items)?.anyOf : p?.type === "string" ? p.oneOf : undefined;
    if (!p || !Array.isArray(choices) || !choices.length) return null;
    const consts = new Map<string, string>();
    for (const c of choices) {
      const rec = asRecord(c);
      if (typeof rec?.const !== "string" || typeof rec.title !== "string") return null;
      consts.set(rec.title, rec.const);
    }
    const otherKey = `${key}${OTHER_SUFFIX}`;
    out.push({
      key,
      consts,
      ...(otherKey in props ? { otherKey } : {}),
      question: {
        question: typeof p.title === "string" ? p.title : key,
        ...(multi ? { multiSelect: true } : {}),
        options: [...consts.keys()].map((label) => ({ label })),
      },
    });
  }
  return out.length ? out : null;
}

/** 답 → 폼 응답. 고른 선택지 이름을 const로 되돌리고, 직접 쓴 답은 `<키>_other`에만 넣는다. 건너뛰면 decline. */
export function elicitationReply(form: FormQuestion[], out: QuestionOutcome): Record<string, unknown> {
  if (!out.answered) return { action: "decline" };
  const content: Record<string, unknown> = {};
  form.forEach((q, i) => {
    const a = out.answers[i];
    const picked = (a?.chosen ?? []).map((label) => q.consts.get(label)).filter((c): c is string => c !== undefined);
    if (q.question.multiSelect) content[q.key] = picked;
    else if (picked.length) content[q.key] = picked[0];
    if (a?.custom && q.otherKey) content[q.otherKey] = a.custom;
  });
  return { action: "accept", content };
}

function abortAny(a: AbortSignal, b: AbortSignal): AbortSignal {
  if (a.aborted) return a;
  if (b.aborted) return b;
  const c = new AbortController();
  const onAbort = () => c.abort();
  a.addEventListener("abort", onAbort, { once: true });
  b.addEventListener("abort", onAbort, { once: true });
  return c.signal;
}

type Hold = { abort: AbortController; toolId: string };

export class AntigravityRuntime implements AgentRuntime {
  readonly provider = "antigravity" as const;
  readonly capabilities: RuntimeCapabilities = {
    supportedModels: true,
    usage: true,
    planReview: false,
  };

  private readonly opts: RuntimeStartOptions;
  private readonly attachments: AttachmentStore;
  private stdio: AntigravityStdio;
  private bridge: KnowledgeBridge | null = null;
  /** 이 세션 창구에 실제로 붙인 도구의 agy쪽 이름(`mcp_<서버>_<도구>`). 승인 요청이 이 이름과 정확히 같을 때만 지식 도구로 본다. */
  private knowledgeToolNames = new Set<string>();

  private booted: Promise<RuntimeHandshake> | null = null;
  private sessionId: string | null = null;
  private models: RuntimeModel[] = [];
  private model?: string;

  private readonly queue: QueuedTurn[] = [];
  private prompting = false;
  private pumping = false;
  private preparing = false;
  private cancelPending = false;
  /** session/prompt를 이미 보냈는가. 보내기 전의 중단은 agy에 알릴 대상이 없어 표시만 해 둔다. */
  private promptSent = false;

  private lastUsage: ContextUsage | null = null;
  /** 압축 완료 직후 새 사용량 알림을 기다리는 중인가. 이전 캐시를 재송신하지 않고 0/0(미확정)을 돌려준다. */
  private usageInvalidated = false;
  /** `/compact`처럼 모델 턴이 아닌 단독 명령 작업. */
  private commandOperation: RuntimeCommandOperation | null = null;
  /** 현재 `pump()`가 압축 프롬프트를 실제 실행 중인가. 앞선 일반 턴과 구분해 알림·사용량 억제를 한정한다. */
  private compacting = false;
  private advertisedCommands: RuntimeCommand[] = [];
  /** 세션 사건으로 마지막 전달한 명령 목록. 첫 알림은 반드시 한 번 남긴다. */
  private lastEmittedCommandSignature: string | null = null;
  private disposed = false;
  private turnAbort: AbortController | null = null;
  private askHold: Hold | null = null;
  /** 하위 작업 등이 동시에 묻는 승인 요청이 여럿일 수 있어 하나씩 따로 들고 있다. */
  private readonly permHolds = new Set<Hold>();
  private messageBuf = "";
  private thoughtBuf = "";
  /** initialize.promptCapabilities.image. 꺼져 있으면 이미지 블록 대신 첨부 자원으로 보낸다. */
  private promptImage = false;
  private respawning = false;
  /** 지금 적용 중인 권한 모드. 시작값은 opts에서 오고(미지정 = 새 세션은 자동) `setPermissionMode`로 바뀐다. */
  private permissionMode: PermissionMode;
  /** agy에 마지막으로 보낸 모드. 진행 중인 턴에는 모드를 못 바꾸므로 다음 턴 앞에서 맞춘다. */
  private sentModeId: string | null = null;

  private readonly pending: RawProviderEventBody[] = [];
  private wake: (() => void) | null = null;
  private streamEnded = false;
  private streamError: Error | null = null;

  constructor(opts: RuntimeStartOptions) {
    this.opts = opts;
    this.model = opts.model;
    this.permissionMode = opts.permissionMode ?? "auto";
    this.attachments = new AttachmentStore(opts.sessionId);
    this.stdio = this.openStdio();
  }

  handshake(): Promise<RuntimeHandshake> {
    return this.ready();
  }

  private ready(): Promise<RuntimeHandshake> {
    return (this.booted ??= this.boot());
  }

  private openStdio(): AntigravityStdio {
    return new AntigravityStdio({
      args: antigravityAcpArgs(this.permissionMode),
      env: antigravityChildEnv(),
      onNotification: (n) => this.onNotification(n),
      onServerRequest: (r) => this.onServerRequest(r),
      onExit: (info) => this.onExit(info),
    });
  }

  private async boot(): Promise<RuntimeHandshake> {
    const init = await this.stdio.request<Record<string, unknown>>("initialize", {
      protocolVersion: 1,
      clientInfo: ANTIGRAVITY_CLIENT_INFO,
      clientCapabilities: ANTIGRAVITY_CLIENT_CAPABILITIES,
    });
    this.promptImage = asRecord(asRecord(init.agentCapabilities)?.promptCapabilities)?.image === true;
    if (!this.bridge) {
      const bridge = await this.openBridge();
      if (this.disposed) {
        bridge?.dispose();
        throw new Error(st("notice.antigravity.notReady"));
      }
      this.bridge = bridge;
    }
    try {
      const resumeId = this.sessionId ?? this.opts.resumeKey;
      const params = this.sessionParams();
      const sess = await this.stdio.request<Record<string, unknown>>(resumeId ? "session/resume" : "session/new", resumeId ? { sessionId: resumeId, ...params } : params);
      const id = (typeof sess?.sessionId === "string" ? sess.sessionId : undefined) ?? resumeId;
      if (!id || typeof id !== "string") throw new Error(st("notice.antigravity.noSessionId"));
      this.sessionId = id;
      this.opts.onResumeKey(id);
      this.models = readAntigravityModels(sess);
      // 이어간 세션은 모델과 모드가 초기값으로 돌아올 수 있다. 원하는 값을 매번 다시 정한다.
      // 명시한 모델은 value나 표시 이름으로 찾는다. 목록에 없으면 다른 모델로 조용히 바꾸지 않고 거부한다. 미지정일 때만 agy 기본이다.
      const current = this.models.find((m) => m.isDefault)?.value;
      if (this.model && this.models.length) {
        const wanted = this.models.find((m) => m.value === this.model || m.displayName === this.model);
        if (!wanted) throw new Error(st("notice.antigravity.modelUnknown", { model: this.model }));
        if (wanted.value !== current) await this.stdio.request("session/set_model", { sessionId: id, modelId: wanted.value });
        this.model = wanted.value;
      } else if (!this.model) this.model = current;
      this.sentModeId = null;
      await this.syncMode();
      return { models: this.models };
    } catch (e) {
      if (!this.respawning) {
        this.bridge?.dispose();
        this.bridge = null;
      }
      throw e;
    }
  }

  /** 권한 무시(full)가 아니면 agy에 지금 모드를 알린다. 이미 같은 값을 보냈으면 건너뛴다. 실패는 숨기지 않는다. */
  private async syncMode(): Promise<void> {
    if (this.permissionMode === "full" || !this.sessionId) return;
    const modeId = ANTIGRAVITY_MODE_ID[this.permissionMode];
    if (this.sentModeId === modeId) return;
    // 요청 중에 무응답·실패로 끝나면 agy가 어느 모드인지 모른다. 알 수 없는 상태로 두어 다음에 반드시 다시 맞춘다.
    this.sentModeId = null;
    await this.stdio.request("session/set_mode", { sessionId: this.sessionId, modeId });
    this.sentModeId = modeId;
  }

  private sessionParams(): { cwd: string; mcpServers: unknown[]; _meta?: Record<string, unknown> } {
    return {
      cwd: this.opts.cwd,
      mcpServers: mcpServersOf(this.bridge),
      ...(this.opts.systemAppend ? { _meta: { antigravity: { systemPrompt: { append: this.opts.systemAppend } } } } : {}),
    };
  }

  /**
   * 이 세션의 지식툴 창구를 연다. 켜진 도구가 없으면 붙이지 않는다.
   * 토큰은 세션 열기 헤더로만 가고, 자식 환경에는 두지 않는다.
   */
  private async openBridge(): Promise<KnowledgeBridge | null> {
    const tools = buildKnowledgeTools();
    if (!tools.length) return null;
    this.knowledgeToolNames = new Set(tools.map((t) => `mcp_${MCP_SERVER_NAME}_${t.name}`));
    const bridge = await openKnowledgeBridge({
      sessionId: this.opts.sessionId,
      cwd: this.opts.cwd,
      projectPath: this.opts.workspaceSource || this.opts.cwd,
      services: antigravityServices,
      engine: this.provider,
      tools,
      onTodoList: this.opts.onTodoList,
      approve: async (def, args) => {
        const out = await this.opts.onPermission({
          toolName: def.name,
          displayName: st("notice.antigravity.tool.knowledge", { name: def.name }),
          input: args,
          toolUseID: `knowledge-${randomUUID()}`,
          toolKind: toolKindOf(def.name),
          signal: this.turnSignal(),
        });
        return out.allow ? { allow: true } : { allow: false, message: out.message };
      },
    });
    if (this.disposed) {
      bridge?.dispose();
      return null;
    }
    return bridge;
  }

  push(input: NormalizedUserInput): void {
    if (this.disposed) return;
    this.queue.push(this.prepare(input));
    void this.pump();
  }

  private prepare(input: NormalizedUserInput): QueuedTurn {
    const files: MaterializedAttachment[] = [];
    const prompt: ContentBlock[] = [];
    if (input.text.trim()) prompt.push({ type: "text", text: input.text });
    for (const im of input.images ?? []) {
      if (this.promptImage) {
        prompt.push({ type: "image", mimeType: im.media_type, data: im.data });
        continue;
      }
      const f = this.materialize(im);
      if (f) files.push(f);
      prompt.push({
        type: "resource",
        resource: { uri: f ? pathToFileURL(f.path).href : `aether://image/${im.media_type}`, mimeType: im.media_type, blob: im.data, name: `image${extOf(im.media_type)}` },
      });
    }
    for (const d of input.documents ?? []) {
      const f = this.materialize(d);
      if (f) files.push(f);
      prompt.push({
        type: "resource",
        resource: { uri: f ? pathToFileURL(f.path).href : `aether://doc/${d.name}`, mimeType: d.media_type, blob: d.data, name: d.name },
      });
    }
    if (!prompt.length) prompt.push({ type: "text", text: input.text });
    return { prompt, files, userText: input.text };
  }

  private materialize(att: ImageAttachment | DocAttachment): MaterializedAttachment | null {
    try {
      return this.attachments.materialize(att.data, extOf(att.media_type));
    } catch (e) {
      void reportError(e, { component: "session", severity: "warning", operation: "provider.antigravity.attachments_prepare", session_id: this.opts.sessionId });
      console.error("[aether] Antigravity 첨부 임시 파일 생성 실패(첨부 없이 진행):", e);
      return null;
    }
  }

  private async pump(): Promise<void> {
    // 프로세스를 다시 띄우는 동안은 기다린다. 전환이 끝나면 respawnProcess가 다시 돌린다.
    if (this.pumping || this.prompting || this.respawning || this.disposed || this.queue.length === 0) return;
    this.pumping = true;
    let resume = false;
    let compactOutcome: "completed" | "failed" | null = null;
    // 준비 실패는 같은 프로세스에서 되풀이해도 같은 거부다. 흐름을 오류로 끝내고 다음 입력은 새 런타임이 받는다.
    try {
      await this.ready();
    } catch (e) {
      this.pumping = false;
      this.failBoot(e);
      return;
    }
    try {
      if (this.disposed || this.prompting || this.queue.length === 0 || !this.sessionId) {
        if (this.queue.some((q) => q.compact)) compactOutcome = "failed";
        return;
      }
      const job = this.queue.shift()!;
      const isCompact = job.compact === true;
      if (isCompact) this.compacting = true;
      this.activeFiles(job.files);
      this.preparing = true;
      const prompt = isCompact ? job.prompt : await this.withTurnContext(job);
      if (this.disposed || this.cancelPending) {
        this.cancelPending = false;
        this.finishTurn();
        if (isCompact) {
          compactOutcome = "failed";
          if (!this.disposed) resume = true;
        } else if (!this.disposed) {
          this.emitMsg({ method: "session/prompt_result", params: { stopReason: "cancelled" } });
          resume = true;
        }
      } else {
        this.prompting = true;
        this.messageBuf = "";
        this.thoughtBuf = "";
        if (!isCompact) this.emitMsg({ method: "session/prompt_started", params: { sessionId: this.sessionId } });
        let stopReason = "end_turn";
        let error: string | undefined;
        let limit: { errorStatus?: number; resetsAt?: number } = {};
        try {
          await this.syncMode();
          // 모드를 맞추는 사이에 중단이 오면 프롬프트를 보내지 않고 취소로 끝낸다.
          if (this.cancelPending) {
            this.cancelPending = false;
            stopReason = "cancelled";
          } else {
            this.promptSent = true;
            const result = await this.stdio.request<{ stopReason?: string }>("session/prompt", { sessionId: this.sessionId, prompt }, 0);
            stopReason = result?.stopReason ?? "end_turn";
          }
        } catch (e) {
          void reportError(e, { component: "session", operation: "session.turn", session_id: this.opts.sessionId, model: this.opts.model, provider: "antigravity" });
          stopReason = "failed";
          error = String((e as Error)?.message ?? e);
          if (!isCompact) limit = await this.rateLimitInfo(e, error);
        }
        this.promptSent = false;
        if (isCompact) {
          this.messageBuf = "";
          this.thoughtBuf = "";
          compactOutcome = stopReason === "end_turn" ? "completed" : "failed";
        } else {
          const limited = stopReason === "end_turn" ? antigravityLimitLine(this.messageBuf) : undefined;
          if (limited) {
            stopReason = "failed";
            error = limited.message;
            limit = limited.resetsAt !== undefined ? { resetsAt: limited.resetsAt } : await this.rateLimitInfo(undefined, error);
          }
          this.flushBuffers();
          this.emitMsg({ method: "session/prompt_result", params: { stopReason, ...(error ? { error } : {}), ...limit } });
        }
        this.finishTurn();
        resume = true;
      }
    } catch (e) {
      void reportError(e, { component: "session", operation: "session.turn.start", session_id: this.opts.sessionId, model: this.opts.model, provider: "antigravity" });
      this.finishTurn();
      if (this.compacting) {
        this.messageBuf = "";
        this.thoughtBuf = "";
        compactOutcome = "failed";
      } else {
        this.emitMsg({ method: "error", params: { message: st("notice.antigravity.turnFailed", { error: String((e as Error)?.message ?? e) }) } });
        const message = String((e as Error)?.message ?? e);
        this.emitMsg({ method: "session/prompt_result", params: { stopReason: "failed", error: message, ...(await this.rateLimitInfo(e, message)) } });
      }
      resume = true;
    } finally {
      this.prompting = false;
      this.preparing = false;
      this.pumping = false;
      this.compacting = false;
    }
    if (compactOutcome) {
      if (compactOutcome === "completed") {
        this.lastUsage = null;
        this.usageInvalidated = true;
        this.opts.onContextUsage?.({ totalTokens: 0, maxTokens: 0 });
      }
      this.finishCommandOperation(compactOutcome);
    }
    if (resume && !this.disposed) void this.pump();
  }

  /**
   * 실패한 턴이 한도 오류면 상태 숫자와 풀리는 시각을 prompt_result에 싣는다(정규화가 중립 한도 알림으로 바꾼다).
   * 시각은 계정 한도 조회(5초 제한)로 구하고, 조회가 실패하거나 시간을 넘겨도 시각 없이 턴을 끝낸다.
   */
  private async rateLimitInfo(e: unknown, message: string): Promise<{ errorStatus?: number; resetsAt?: number }> {
    const data = e instanceof AntigravityRpcError && e.data && typeof e.data === "object" ? (e.data as Record<string, unknown>) : undefined;
    const errorStatus = [data?.status, data?.statusCode, data?.code].find((v): v is number => typeof v === "number");
    if (!isAntigravityRateLimit(message, errorStatus)) return {};
    let resetsAt: number | undefined;
    try {
      resetsAt = antigravityLimitResetsAt((await readAntigravityAccountUsage(5000)).windows, this.model);
    } catch {
      /* 시각을 못 구하면 간격 규칙으로 간다 */
    }
    return { ...(errorStatus !== undefined ? { errorStatus } : {}), ...(resetsAt !== undefined ? { resetsAt } : {}) };
  }

  /** 준비에 실패한 런타임을 마감한다 — 흐름을 오류로 끝내고 정리한다(공통 계층이 다음 입력에 되살린다). */
  private failBoot(e: unknown) {
    void reportError(e, { component: "session", operation: "session.turn.start", session_id: this.opts.sessionId, model: this.opts.model, provider: "antigravity" });
    this.finishCommandOperation("failed");
    this.endStream(new Error(st("notice.antigravity.turnFailed", { error: String((e as Error)?.message ?? e) })));
    void this.dispose();
  }

  private activeHeld: MaterializedAttachment[] = [];
  private activeFiles(files: MaterializedAttachment[]) {
    this.activeHeld = files;
  }

  /** 청크는 라이브 전용이라 턴이 끝날 때 모아서 한 번 영속한다. */
  private flushBuffers() {
    if (this.thoughtBuf.trim()) {
      this.emitMsg({
        method: "session/update",
        params: { sessionId: this.sessionId, update: { sessionUpdate: "agent_thought", content: { type: "text", text: this.thoughtBuf } } },
      });
    }
    if (this.messageBuf.trim()) {
      this.emitMsg({
        method: "session/update",
        params: { sessionId: this.sessionId, update: { sessionUpdate: "agent_message", content: { type: "text", text: this.messageBuf } } },
      });
    }
    this.messageBuf = "";
    this.thoughtBuf = "";
  }

  private releaseHold(hold: Hold | null, abort: boolean): null {
    if (abort && hold && !hold.abort.signal.aborted) hold.abort.abort();
    return null;
  }

  private finishTurn() {
    this.askHold = this.releaseHold(this.askHold, false);
    this.permHolds.clear();
    this.turnAbort?.abort();
    this.turnAbort = null;
    for (const f of this.activeHeld) f.release();
    this.activeHeld = [];
  }

  async interrupt(): Promise<void> {
    // 질문·권한 카드는 JSON-RPC가 끝날 때까지 기다리지 않는다. agy가 취소를 나중에 처리해도 화면은 바로 넘어가야 한다.
    this.askHold = this.releaseHold(this.askHold, true);
    for (const h of this.permHolds) this.releaseHold(h, true);
    this.permHolds.clear();
    this.turnAbort?.abort();
    this.turnAbort = null;
    if (!this.sessionId || !this.prompting || !this.promptSent) {
      if (this.preparing || this.pumping) this.cancelPending = true;
      return;
    }
    this.stdio.notify("session/cancel", { sessionId: this.sessionId });
  }

  async setModel(model: string): Promise<void> {
    await this.ready();
    const found = this.models.find((m) => m.value === model || m.displayName === model);
    if (this.models.length && !found) throw new Error(st("notice.antigravity.modelUnknown", { model }));
    const next = found?.value ?? model;
    if (next === this.model) return;
    try {
      await this.stdio.request("session/set_model", { sessionId: this.sessionId, modelId: next });
    } catch (e) {
      if (e instanceof AntigravityRpcError && e.code === -32602) throw new Error(st("notice.antigravity.modelUnknown", { model }));
      throw e;
    }
    this.model = next;
  }

  /** 강도는 모델 이름에 들어 있다. 따로 고르는 기능이 없으므로 조용히 무시하지 않고 거부한다. */
  async setEffort(_effort: SessionEffort): Promise<void> {
    await this.ready();
    throw new Error(st("notice.antigravity.effortUnavailable"));
  }

  /**
   * 진행 중인 턴이 없으면 곧바로 agy에 알리고, 있으면 다음 턴 앞에서 맞춘다(`deferred`).
   * full은 실행 인자라서 full을 오갈 때만 프로세스를 다시 띄운다. 모드 변경이 실패하면 값을 되돌리고 오류로 알린다.
   */
  async setPermissionMode(mode: PermissionMode): Promise<{ deferred: boolean }> {
    await this.ready();
    if (mode === this.permissionMode) return { deferred: false };
    const previous = this.permissionMode;
    this.permissionMode = mode;
    if ((previous === "full") !== (mode === "full")) {
      await this.respawnProcess(() => { this.permissionMode = previous; });
      return { deferred: false };
    }
    if (this.prompting || this.preparing || this.pumping) return { deferred: true };
    try {
      await this.syncMode();
    } catch (e) {
      this.permissionMode = previous;
      throw new Error(st("notice.antigravity.modeFailed", { error: String((e as Error)?.message ?? e) }));
    }
    return { deferred: false };
  }

  async permissionModes(): Promise<{ modes: readonly PermissionMode[]; current: PermissionMode }> {
    return { modes: ["manual", "edits", "auto", "full"], current: this.permissionMode };
  }

  async contextUsage(): Promise<ContextUsage> {
    if (this.lastUsage) return this.lastUsage;
    if (this.usageInvalidated) return { totalTokens: 0, maxTokens: 0 };
    throw new Error(st("notice.antigravity.noUsageYet"));
  }

  async effectivePermissionPolicy(): Promise<PermissionPolicy> {
    return antigravityPermissionPolicy(this.permissionMode === "full");
  }

  async usage(): Promise<ProviderUsage> {
    await this.ready();
    let quota: ProviderUsage = { windowsAvailable: false, windows: [] };
    try {
      quota = await readAntigravityAccountUsage(10_000);
      failuresFor(this).clear("provider.usage.load");
    } catch (error) {
      failuresFor(this).report(error, { component: "session", operation: "provider.usage.load", severity: "warning", session_id: this.opts.sessionId });
      // 구독 창을 못 받으면 지어내지 않는다.
    }
    return {
      ...quota,
      ...(this.lastUsage ? { context: { used: this.lastUsage.totalTokens, size: this.lastUsage.maxTokens } } : {}),
    };
  }

  async listCommands(): Promise<RuntimeCommand[]> {
    await this.ready();
    return withAntigravityBuiltins(this.advertisedCommands);
  }

  async executeCommand(command: RuntimeCommandInvocation): Promise<RuntimeCommandResult> {
    await this.ready();
    const wanted = command.name.toLowerCase();
    const found = withAntigravityBuiltins(this.advertisedCommands).find((c) => c.name === wanted);
    if (!found) return { accepted: false, error: st("notice.command.unsupported", { command: command.name }) };
    if (!this.sessionId) return { accepted: false, error: st("notice.antigravity.notReady") };
    if (this.commandOperation || this.prompting || this.pumping || this.preparing || this.queue.length > 0) {
      return { accepted: false, error: st("notice.command.busy") };
    }
    const args = command.arguments.trim();
    if (found.name === "compact") {
      this.startCompactOperation();
      this.pushCompact(args ? `/compact ${args}` : "/compact");
      return { accepted: true, startsTurn: false };
    }
    this.pushText(`/${found.name}${args ? ` ${args}` : ""}`);
    return { accepted: true, startsTurn: true };
  }

  /** agy는 `/compact`를 프롬프트로 받으면 대화를 압축한다. 진행 카드 작업으로 실행한다. */
  async compactContext(): Promise<void> {
    this.startCompactOperation();
    this.pushCompact("/compact");
  }

  private pushCompact(text: string) {
    this.queue.push({ prompt: [{ type: "text", text }], files: [], userText: text, compact: true });
    void this.pump();
  }

  private startCompactOperation() {
    this.finishCommandOperation("failed");
    const operation: RuntimeCommandOperation = {
      operationId: randomUUID(),
      state: "started",
      detail: st("notice.command.compact.started"),
      blocksInput: true,
    };
    this.commandOperation = operation;
    this.opts.onCommandOperation?.(operation);
  }

  private finishCommandOperation(state: "completed" | "failed") {
    const operation = this.commandOperation;
    if (!operation) return;
    this.commandOperation = null;
    this.opts.onCommandOperation?.({ ...operation, state, detail: st(`notice.command.compact.${state}`) });
  }

  private pushText(text: string) {
    this.queue.push({ prompt: [{ type: "text", text }], files: [], userText: text });
    void this.pump();
  }

  private ingestAvailableCommands(raw: unknown): string {
    const next = antigravityMenuCommands(raw);
    // 명시적인 빈 배열은 "provider 명령 없음"이라는 최신 상태다. 필드 자체가 없을 때만 기존 관측을 유지한다.
    if (next.length || Array.isArray(raw)) this.advertisedCommands = next;
    return JSON.stringify(withAntigravityBuiltins(this.advertisedCommands));
  }

  async *events(): AsyncIterable<RawProviderEventBody> {
    try {
      for (;;) {
        if (this.pending.length === 0) {
          if (this.streamError) throw this.streamError;
          if (this.streamEnded) return;
          await new Promise<void>((r) => (this.wake = r));
          continue;
        }
        yield this.pending.shift()!;
      }
    } finally {
      this.finishCommandOperation("failed");
    }
  }

  private emitMsg(msg: AgyMsg) {
    this.pending.push({ kind: "antigravity", msg });
    this.wake?.();
    this.wake = null;
  }

  private endStream(err?: Error) {
    if (err) this.streamError = err;
    this.streamEnded = true;
    this.wake?.();
    this.wake = null;
  }

  private onNotification(n: AntigravityNotification) {
    if (this.disposed) return;
    if (n.method.startsWith("fs/") || n.method.startsWith("terminal/")) return;
    const update = sessionUpdateOf(n);
    if (update) {
      const kind = update.sessionUpdate;
      if (kind === "available_commands_update") {
        const signature = this.ingestAvailableCommands(update.availableCommands);
        // agy가 같은 목록을 다시 알릴 수 있다. 최신 상태는 위에서 갱신했으므로 첫 관측과 실제 변경만 세션 사건으로 넘긴다.
        if (signature === this.lastEmittedCommandSignature) return;
        this.lastEmittedCommandSignature = signature;
        this.emitMsg({ method: n.method, params: n.params });
        return;
      }
      if (isSettledUpdate(update)) {
        const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
        if (this.askHold && id && this.askHold.toolId === id) this.askHold = this.releaseHold(this.askHold, true);
        for (const h of this.permHolds) {
          if (id && h.toolId === id) {
            this.releaseHold(h, true);
            this.permHolds.delete(h);
          }
        }
      }
      // 압축 작업 중 오는 usage_update(요약 호출용 압축 전 토큰)와 텍스트 조각은 화면·캐시에 섞지 않는다.
      if (this.compacting) return;
      const text = typeof asRecord(update.content)?.text === "string" ? (asRecord(update.content)!.text as string) : "";
      if (kind === "agent_message_chunk") this.messageBuf += text;
      if (kind === "agent_thought_chunk") this.thoughtBuf += text;
      if (kind === "usage_update" && typeof update.used === "number" && typeof update.size === "number" && update.size > 0) {
        this.lastUsage = { totalTokens: update.used, maxTokens: update.size };
        this.usageInvalidated = false;
      }
      // 제목·모드·설정 변경은 화면 사건이 아니다.
      if (kind === "session_info_update" || kind === "current_mode_update" || kind === "config_option_update") return;
    } else if (this.compacting) {
      return;
    }
    this.emitMsg({ method: n.method, params: n.params });
  }

  /**
   * 매 턴 회상은 사용자 글 앞의 첨부 자원 블록으로만 넣는다(`embeddedContext`).
   * 실패는 턴을 막지 않는다. 화면·저장의 사용자 글은 LiveSession이 원본을 따로 남긴다.
   */
  private async withTurnContext(job: QueuedTurn): Promise<ContentBlock[]> {
    if (!this.opts.turnContext) return job.prompt;
    let parts: string[] = [];
    try {
      parts = await Promise.resolve(this.opts.turnContext(job.userText));
    } catch (e) {
      void reportError(e, { component: "session", severity: "warning", operation: "provider.antigravity.recall_prepare", session_id: this.opts.sessionId });
      console.error("[aether] Antigravity 자동 회상 준비 실패(회상 없이 진행):", e);
      return job.prompt;
    }
    if (!parts.length) return job.prompt;
    const text = `<aether-context>\n${parts.join("\n\n")}\n</aether-context>`;
    return [{ type: "resource", resource: { uri: "aether://recall", mimeType: "text/plain", text, name: "aether-recall" } }, ...job.prompt];
  }

  private async onServerRequest(r: AntigravityServerRequest): Promise<unknown> {
    const signal = this.turnSignal();
    if (r.method === "session/request_permission") return this.onPermission(r, signal);
    if (r.method === "elicitation/create") return this.onElicitation(r, signal);
    throw new Error(`Method not found: ${r.method}`);
  }

  private async onPermission(r: AntigravityServerRequest, signal: AbortSignal): Promise<unknown> {
    const p = asRecord(r.params) ?? {};
    const toolCall = asRecord(p.toolCall) ?? {};
    const cancelled = { outcome: { outcome: "cancelled" } };
    const reply = (want: "allow" | "deny") => {
      const optionId = pickOptionId(p.options, want);
      return optionId ? { outcome: { outcome: "selected", optionId } } : cancelled;
    };
    // 지식 도구의 승인은 창구가 집행한다. 여기서 카드를 또 띄우면 같은 호출이 두 번 묻힌다.
    if (this.bridge && this.isAetherKnowledgeCall(toolCall)) return reply("allow");

    const raw = asRecord(toolCall.rawInput) ?? asRecord(toolCall.args) ?? {};
    const diffs = (Array.isArray(toolCall.content) ? toolCall.content : []).map(asRecord).filter((b): b is Record<string, unknown> => b?.type === "diff" && typeof b.path === "string");
    const locations = (Array.isArray(toolCall.locations) ? toolCall.locations : []).map((l) => asRecord(l)?.path).filter((v): v is string => typeof v === "string");
    const argOf = (re: RegExp) => Object.keys(raw).filter((k) => re.test(k)).map((k) => raw[k]).find((v): v is string => typeof v === "string");
    const path = argOf(PATH_KEY) ?? locations[0] ?? (diffs[0]?.path as string | undefined);
    const command = argOf(COMMAND_KEY);
    const content = argOf(/^content$/i);
    const summary = argOf(SUMMARY_KEY)?.trim() || undefined;
    const rawTitle = typeof toolCall.title === "string" ? toolCall.title.trim() : "";
    const toolKind = antigravityToolKind(toolCall);
    // 긴 명령어 원문 등이 title로 그대로 오면 카드 제목 자리에 넣지 않고 짧은 도구 이름으로 바꾼다.
    const displayName =
      toolKind === "bash"
        ? st("notice.antigravity.tool.command")
        : toolKind === "file_change"
          ? st("notice.antigravity.tool.fileChange")
          : rawTitle && rawTitle !== command && !rawTitle.includes("\n") && rawTitle.length <= 80
            ? rawTitle
            : st("notice.antigravity.tool.generic");
    // 한 번만 허용이 아닌 옵션으로 답하게 되면 그 범위를 카드에 알린다.
    const allowId = pickOptionId(p.options, "allow");
    const allowOpt = (Array.isArray(p.options) ? p.options : []).map(asRecord).find((o) => o && o.optionId === allowId);
    const wider = allowOpt && allowOpt.kind !== "allow_once"
      ? st("notice.antigravity.permission.widerScope", { option: String(allowOpt.name ?? allowOpt.kind ?? allowId) })
      : undefined;
    const decisionReason = [raw.BypassSandbox === true || raw.bypassSandbox === true ? st("notice.antigravity.permission.bypassSandbox") : undefined, wider]
      .filter(Boolean).join(" · ") || undefined;
    // 비밀 경로(폴더 밖 포함)는 경로·명령 칸만 값을 남기고 나머지는 칸 이름만 남겨 값을 가린다.
    //   내용이 낯선 칸에 담겨도 새지 않고, 다른 인자가 있다는 사실은 카드에 보인다.
    const input: Record<string, unknown> = { ...raw };
    const candidates = Object.entries(raw).filter(([k]) => CANDIDATE_KEY.test(k)).flatMap(([, v]) => (Array.isArray(v) ? v : [v]));
    const isSecret = [path, ...locations, ...diffs.map((d) => d.path), ...candidates].some((v) => typeof v === "string" && isSecretPath(v));
    if (isSecret) {
      for (const [key, v] of Object.entries(input)) {
        if (!((PATH_KEY.test(key) || COMMAND_KEY.test(key)) && typeof v === "string")) input[key] = st("notice.mutation.redactedSecret");
      }
    }
    const safeSummary = isSecret ? undefined : summary;
    if (path && !input.path) input.path = path;
    // CommandLine·cmd 등 대소문자가 다른 명령 칸은 공통 이름 command 하나로 합쳐 카드 중복을 막는다.
    if (command) {
      for (const k of Object.keys(input)) {
        if (k !== "command" && COMMAND_KEY.test(k) && input[k] === command) delete input[k];
      }
      if (!input.command) input.command = command;
    }
    let mutation: MutationPreview | undefined;
    try {
      // 미리보기는 파일 변경 도구에만 만든다. 전체 쓰기(내용 인자)나 새 파일(diff에 이전 글이 없음)만 다룬다.
      const body = content ?? (typeof diffs[0]?.newText === "string" && diffs[0].oldText == null ? (diffs[0].newText as string) : undefined);
      if (path && body != null && toolKind === "file_change") mutation = previewFromDisk("write", path, body, this.opts.cwd);
      if (path && toolCall.kind === "delete") mutation = deletePreview(path, this.opts.cwd);
      failuresFor(this).clear("provider.mutation.preview");
    } catch (error) {
      failuresFor(this).report(error, { component: "session", operation: "provider.mutation.preview", severity: "warning", session_id: this.opts.sessionId });
      mutation = undefined;
    }
    const toolId = String(toolCall.toolCallId ?? "");
    // 같은 도구를 다시 묻는 경우만 옛 카드를 닫는다. 다른 도구의 요청은 함께 기다린다.
    if (toolId) for (const h of this.permHolds) if (h.toolId === toolId) { this.releaseHold(h, true); this.permHolds.delete(h); }
    const hold: Hold = { abort: new AbortController(), toolId };
    this.permHolds.add(hold);
    try {
      const out = await this.opts.onPermission({
        toolName: typeof toolCall.kind === "string" ? toolCall.kind : displayName,
        displayName,
        ...(safeSummary ? { description: safeSummary } : {}),
        ...(decisionReason ? { decisionReason } : {}),
        input,
        ...(mutation ? { mutation } : {}),
        toolUseID: toolId || `perm-${randomUUID()}`,
        toolKind,
        signal: abortAny(signal, hold.abort.signal),
      } satisfies PermissionAsk);
      return reply(out.allow ? "allow" : "deny");
    } finally {
      this.permHolds.delete(hold);
    }
  }

  /** 질문 폼 → 공통 질문 카드. 폼이 아니거나 모르는 모양이면 건너뛴다(decline). */
  private async onElicitation(r: AntigravityServerRequest, signal: AbortSignal): Promise<unknown> {
    const p = asRecord(r.params) ?? {};
    const form = p.mode === "form" ? parseElicitationForm(p) : null;
    if (!form || (!this.prompting && !this.preparing)) return { action: "decline" };
    // 청크는 턴이 끝나야 영속된다. 지금까지의 설명을 카드에 실어 턴 끝 중복을 막는다. 설명이 비어도 카드는 연다.
    const lead = this.messageBuf.trim();
    if (!isBlankAssistantText(lead)) this.messageBuf = "";
    const toolId = String(p.toolCallId ?? "");
    this.askHold = this.releaseHold(this.askHold, true);
    this.askHold = { abort: new AbortController(), toolId };
    try {
      const out = await this.opts.onQuestion({
        toolUseID: toolId || `ask-${randomUUID()}`,
        questions: form.map((q) => q.question),
        lead,
        signal: abortAny(signal, this.askHold.abort.signal),
      } satisfies QuestionAsk);
      return elicitationReply(form, out);
    } finally {
      this.askHold = this.releaseHold(this.askHold, false);
    }
  }

  /** agy가 준 도구 필드(종류 other, 이름이 붙인 도구와 정확히 일치)만 본다. 모델이 정하는 인자(rawInput)는 믿지 않는다. 놓치면 카드가 한 장 더 뜬다. */
  private isAetherKnowledgeCall(toolCall: Record<string, unknown>): boolean {
    return toolCall.kind === "other" && typeof toolCall.name === "string" && this.knowledgeToolNames.has(toolCall.name);
  }

  private turnSignal(): AbortSignal {
    return (this.turnAbort ??= new AbortController()).signal;
  }

  private assertIdleForRespawn() {
    if (this.disposed) throw new Error(st("notice.antigravity.notReady"));
    if (this.prompting || this.pumping || this.preparing || this.respawning || this.queue.length > 0) {
      throw new Error(st("notice.command.busy"));
    }
  }

  /** full 여부는 실행 인자에만 있다. 같은 프로세스를 못 고친다. */
  private async respawnProcess(revert: () => void): Promise<void> {
    try {
      this.assertIdleForRespawn();
    } catch (e) {
      revert();
      throw e;
    }
    if (!this.sessionId) {
      revert();
      throw new Error(st("notice.antigravity.notReady"));
    }
    this.respawning = true;
    try {
      await this.stdio.close().catch((e) => { void reportError(e, { component: "session", operation: "provider.transport.close", session_id: this.opts.sessionId }); console.error("[aether] agy 재기동 전 종료 실패:", e); });
      if (this.disposed) throw new Error(st("notice.antigravity.notReady"));
      this.stdio = this.openStdio();
      this.booted = this.boot();
      await this.booted;
    } catch (e) {
      // 새 인자로 뜬 자식을 닫고 값을 되돌린 뒤, 되돌린 인자로 자식을 다시 띄운다.
      //   그래야 permissionModes().current와 실제 자식의 인자가 늘 같다. onExit이 세션을 끝내지 않도록 respawning이 켜진 채 한다.
      await this.stdio.close().catch((closeError) => { void reportError(closeError, { component: "session", operation: "provider.transport.close", session_id: this.opts.sessionId }); console.error("[aether] agy 재기동 실패 뒤 종료 실패:", closeError); });
      revert();
      if (!this.disposed) {
        this.stdio = this.openStdio();
        this.booted = null;
      }
      throw e;
    } finally {
      this.respawning = false;
      if (!this.disposed) void this.pump();
    }
  }

  private onExit(info: { code: number | null; signal: NodeJS.Signals | null; stderr: string }) {
    this.turnAbort?.abort();
    this.turnAbort = null;
    this.finishTurn();
    if (this.respawning) return;
    this.finishCommandOperation("failed");
    for (const job of this.queue.splice(0)) for (const f of job.files) f.release();
    this.bridge?.dispose();
    this.bridge = null;
    if (this.disposed) {
      this.endStream();
      return;
    }
    const detail = info.stderr.trim().slice(-500);
    this.endStream(new Error(`agy가 예기치 않게 종료됐다(code=${info.code ?? "-"} signal=${info.signal ?? "-"})${detail ? `: ${detail}` : ""}`));
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.turnAbort?.abort();
    this.turnAbort = null;
    this.finishCommandOperation("failed");
    for (const job of this.queue.splice(0)) for (const f of job.files) f.release();
    this.finishTurn();
    this.attachments.disposeAll();
    this.bridge?.dispose();
    this.bridge = null;
    this.endStream();
    await this.stdio.close().catch((e) => { void reportError(e, { component: "session", operation: "provider.transport.close", session_id: this.opts.sessionId }); console.error("[aether] agy 종료 실패:", e); });
  }
}

function mcpServersOf(bridge: KnowledgeBridge | null): unknown[] {
  if (!bridge) return [];
  return [
    {
      type: "http",
      name: MCP_SERVER_NAME,
      url: bridge.httpAttach.url,
      headers: [{ name: "Authorization", value: bridge.httpAttach.authorization }],
    },
  ];
}

