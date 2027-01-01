/**
 * 외부 ACP 에이전트 세션 1개의 실행부. 세션마다 프로세스 하나를 띄우고, 한 턴이 끝난 뒤에 다음 입력을 보낸다.
 *
 * 표준에 있는 것만 쓴다. 권한 모드는 에이전트마다 이름과 뜻이 달라 수동만 답한다. 에이전트가 묻는 승인은 모두 카드로 뜬다.
 * 안내문을 따로 받는 표준 칸이 없어 새 대화의 첫 입력 앞에 문맥 블록으로 붙인다(화면과 기록에는 남지 않는다).
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { CustomAcpAgent, PermissionMode } from "../../../shared/http";
import { st } from "../../i18n";
import { buildKnowledgeTools } from "../../knowledge/tools";
import { reportError } from "../../observability/report";
import { AttachmentStore, type MaterializedAttachment } from "../../sessions/attachments";
import { patch, previewFromUnifiedDiff, type MutationPreview } from "../../sessions/mutationPreview";
import type { RawProviderEventBody, SessionEffort } from "../../types";
import { MCP_SERVER_NAME, openKnowledgeBridge, type KnowledgeBridge } from "../knowledgeBridge";
import type {
  AgentRuntime, ContextUsage, NormalizedUserInput, PermissionPolicy, ProviderServices, ProviderUsage, RuntimeCapabilities,
  RuntimeCommand, RuntimeCommandInvocation, RuntimeCommandOperation, RuntimeCommandResult, RuntimeHandshake, RuntimeModel, RuntimeStartOptions,
} from "../types";
import { AcpTurn } from "./assemble";
import { ACP_KIND, acpCommand, acpToolKind, acpTouchesSecret, blockText, isSettledTool, neutralInput, redactInput } from "./codec";
import { isValidAcpResumeKey, readAcpModels } from "./session";
import { AcpStdio, rec } from "./transport";

type Rec = Record<string, unknown>;

const CANCELLED = { outcome: { outcome: "cancelled" } };
const messageOf = (e: unknown) => String((e as Error)?.message ?? e);
const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(rec).filter((r): r is Rec => !!r) : []);

/** 한 번만 허용·거절하는 선택지를 먼저 고른다. 없을 때만 계속 적용되는 선택지를 쓴다. */
function pickOption(options: unknown, want: "allow" | "reject"): Rec | undefined {
  const rows = list(options).filter((o) => typeof o.optionId === "string");
  return rows.find((o) => o.kind === `${want}_once`) ?? rows.find((o) => o.kind === `${want}_always`);
}

/** 승인 전에 보여 줄 변경 내용. 비밀 파일은 공통 미리보기가 내용을 가린다. */
function mutationOf(call: Rec, cwd: string): MutationPreview | undefined {
  const changes = list(call.content)
    .filter((b) => b.type === "diff" && typeof b.path === "string" && typeof b.newText === "string")
    .map((b) => {
      const before = typeof b.oldText === "string" ? b.oldText : "";
      const diff = (patch(b.path as string, before, b.newText as string).hunks ?? []).map((h) => `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join("\n")}\n`).join("");
      return { path: b.path as string, diff, ...(b.oldText == null ? { isCreate: true } : {}) };
    });
  if (!changes.length && call.kind === "delete") {
    const target = neutralInput(call).path;
    if (typeof target === "string") return previewFromUnifiedDiff([{ path: target, diff: "", isDelete: true }], cwd);
  }
  return previewFromUnifiedDiff(changes, cwd);
}

function menuCommands(raw: unknown): RuntimeCommand[] {
  const out = new Map<string, RuntimeCommand>();
  for (const c of list(raw)) {
    const name = typeof c.name === "string" ? c.name.replace(/^\//, "").trim() : "";
    if (!name || out.has(name)) continue;
    const hint = rec(c.input)?.hint;
    out.set(name, {
      name,
      description: { text: typeof c.description === "string" && c.description.trim() ? c.description.trim() : name },
      argumentHint: typeof hint === "string" ? { text: hint } : {},
      startsTurn: name.toLowerCase() !== "compact",
    });
  }
  return [...out.values()];
}

export class AcpRuntime implements AgentRuntime {
  readonly provider: string;
  readonly capabilities: RuntimeCapabilities = { supportedModels: true, usage: true, planReview: false };

  private readonly stdio: AcpStdio;
  private readonly attachments: AttachmentStore;
  private bridge: KnowledgeBridge | null = null;
  private booted: Promise<RuntimeHandshake> | null = null;
  private sessionId = "";
  private promptCaps: Rec = {};
  private models: RuntimeModel[] = [];
  private model?: string;
  private commands: RuntimeCommand[] = [];
  private commandsSeen = "";
  private lastUsage: ContextUsage | null = null;
  private usageInvalidated = false;
  private commandOperation: RuntimeCommandOperation | null = null;
  private compacting = false;
  private costUsd: number | undefined;
  /** 새 대화의 첫 입력에만 붙일 안내문. */
  private intro: string | undefined;

  private readonly queue: (NormalizedUserInput & { compact?: boolean })[] = [];
  private running = false;
  private promptSent = false;
  private turn: AcpTurn | null = null;
  private turnAbort = new AbortController();
  /** 이번 턴을 사람이 멈췄다. turnAbort는 에이전트가 죽어도 켜지므로 따로 센다. */
  private stopped = false;
  /** 답을 기다리는 승인 카드. 도구가 먼저 끝나면 그 카드를 닫는다. */
  private readonly cards = new Map<string, AbortController>();
  private disposed = false;

  private readonly pending: RawProviderEventBody[] = [];
  private wake: (() => void) | null = null;
  private streamEnded = false;
  private streamError: Error | null = null;

  constructor(private readonly agent: CustomAcpAgent, private readonly services: ProviderServices, private readonly opts: RuntimeStartOptions) {
    this.provider = agent.id;
    this.model = opts.model;
    this.intro = opts.resumeKey ? undefined : opts.systemAppend;
    this.attachments = new AttachmentStore(opts.sessionId);
    this.stdio = new AcpStdio(agent, opts.cwd, {
      onUpdate: (u) => this.onUpdate(u),
      onRequest: (_method, params) => this.onPermission(params),
      onExit: (detail) => this.onExit(detail),
    });
  }

  handshake(): Promise<RuntimeHandshake> {
    return (this.booted ??= this.boot());
  }

  private text(key: "notReady" | "noResume" | "noSessionId" | "effortUnavailable" | "noUsageYet"): string {
    return st(`notice.acp.${key}`, { name: this.agent.displayName });
  }

  private async boot(): Promise<RuntimeHandshake> {
    const caps = await this.stdio.initialize();
    this.promptCaps = rec(caps.promptCapabilities) ?? {};
    const canLoad = caps.loadSession === true;
    const resume = this.opts.resumeKey;
    if (resume && (!canLoad || !isValidAcpResumeKey(resume))) throw new Error(this.text("noResume"));
    if (rec(caps.mcpCapabilities)?.http === true) await this.openBridge();
    if (this.disposed) throw new Error(this.text("notReady"));
    const mcpServers = this.bridge
      ? [{ type: "http", name: MCP_SERVER_NAME, url: this.bridge.httpAttach.url, headers: [{ name: "Authorization", value: this.bridge.httpAttach.authorization }] }]
      : [];
    // 이어 갈 때 흘러오는 지난 대화는 이미 저장돼 있다. 턴이 없으므로 onUpdate가 버린다.
    const session = await this.stdio.request(resume ? "session/load" : "session/new", { cwd: this.opts.cwd, mcpServers, ...(resume ? { sessionId: resume } : {}) });
    const id = resume ?? rec(session)?.sessionId;
    if (typeof id !== "string" || !id) throw new Error(this.text("noSessionId"));
    this.sessionId = id;
    // 이어 가기를 못 하는 에이전트의 식별자를 남기면 다음에 깨울 때마다 실패한다. 남기지 않으면 공통 계층이 새 대화로 시작하며 알린다.
    if (canLoad && isValidAcpResumeKey(id)) this.opts.onResumeKey(id);
    this.models = readAcpModels(session);
    const wanted = this.model;
    this.model = this.models.find((m) => m.isDefault)?.value;
    if (wanted) await this.applyModel(wanted);
    return { models: this.models };
  }

  /** 지식 도구 창구. 토큰은 세션을 여는 요청의 헤더로만 가고 자식 환경에는 두지 않는다. */
  private async openBridge(): Promise<void> {
    const tools = buildKnowledgeTools();
    if (!tools.length) return;
    const bridge = await openKnowledgeBridge({
      sessionId: this.opts.sessionId,
      cwd: this.opts.cwd,
      projectPath: this.opts.workspaceSource || this.opts.cwd,
      services: this.services,
      engine: this.provider,
      tools,
      onTodoList: this.opts.onTodoList,
      approve: async (def, args) => {
        const out = await this.opts.onPermission({ toolName: def.name, displayName: def.name, input: args, toolUseID: `knowledge-${randomUUID()}`, toolKind: "mcp", signal: this.turnAbort.signal });
        return out.allow ? { allow: true } : { allow: false, message: out.message };
      },
    });
    if (this.disposed) bridge?.dispose();
    else this.bridge = bridge;
  }

  // ── 입력과 턴 ──

  push(input: NormalizedUserInput): void {
    if (this.disposed) return;
    this.queue.push(input);
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.turnAbort = new AbortController();
    this.stopped = false;
    let compactOutcome: "completed" | "failed" | null = null;
    try {
      await this.handshake();
      while (!this.disposed && this.queue.length) {
        const job = this.queue.shift()!;
        const outcome = await this.runTurn(job);
        if (outcome) {
          compactOutcome = outcome;
          break;
        }
        this.turnAbort = new AbortController();
        this.stopped = false;
      }
    } catch (e) {
      // 준비 실패는 같은 프로세스에서 되풀이해도 같다. 흐름을 오류로 끝내고 다음 입력은 새 런타임이 받는다.
      void reportError(e, { component: "session", operation: "session.turn.start", session_id: this.opts.sessionId, provider: this.provider });
      this.finishCommandOperation("failed");
      this.endStream(new Error(messageOf(e)));
      void this.dispose();
    } finally {
      this.running = false;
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
    if (!this.disposed && this.queue.length) void this.pump();
  }

  private async runTurn(input: NormalizedUserInput & { compact?: boolean }): Promise<"completed" | "failed" | null> {
    const isCompact = input.compact === true;
    const files: MaterializedAttachment[] = [];
    const turn = isCompact ? null : (this.turn = new AcpTurn((update) => this.emit("session/update", { update })));
    if (isCompact) this.compacting = true;
    let stopReason = "end_turn";
    let error: string | undefined;
    if (!isCompact) this.emit("session/prompt_started", {});
    try {
      const prompt = isCompact ? [{ type: "text", text: input.text }] : await this.promptOf(input, files);
      if (this.stopped) stopReason = "cancelled";
      else {
        this.promptSent = true;
        const result = rec(await this.stdio.request("session/prompt", { sessionId: this.sessionId, prompt }, 0));
        if (!isCompact) this.intro = undefined;
        if (typeof result?.stopReason === "string") stopReason = result.stopReason;
      }
    } catch (e) {
      void reportError(e, { component: "session", operation: "session.turn", session_id: this.opts.sessionId, model: this.model, provider: this.provider });
      // 취소를 오류로 답하는 에이전트가 있다. 사용자가 멈춘 턴은 실패가 아니라 중단이다.
      if (this.stopped) stopReason = "cancelled";
      else [stopReason, error] = ["failed", messageOf(e)];
    }
    this.promptSent = false;
    this.compacting = false;
    this.turnAbort.abort(); // 남은 카드를 닫는다
    turn?.end();
    this.turn = null;
    for (const f of files) f.release();
    if (isCompact) return stopReason === "end_turn" ? "completed" : "failed";
    this.emit("session/prompt_result", { stopReason, ...(error ? { error } : {}) });
    return null;
  }

  /** 입력 → ACP 블록. 이미지를 받지 않는 에이전트와 문서는 임시 파일 링크로 보낸다(모든 에이전트가 받는 기본 모양). */
  private async promptOf(input: NormalizedUserInput, files: MaterializedAttachment[]): Promise<Rec[]> {
    const blocks: Rec[] = [];
    let recall: string[] = [];
    try {
      recall = (await this.opts.turnContext?.(input.text)) ?? [];
    } catch (e) {
      void reportError(e, { component: "session", severity: "warning", operation: "provider.recall_prepare", session_id: this.opts.sessionId, provider: this.provider });
    }
    const context = [this.intro, ...recall].filter(Boolean).join("\n\n");
    if (context) {
      const text = `<aether-context>\n${context}\n</aether-context>`;
      blocks.push(this.promptCaps.embeddedContext === true ? { type: "resource", resource: { uri: "aether://context", mimeType: "text/plain", text } } : { type: "text", text });
    }
    if (input.text.trim()) blocks.push({ type: "text", text: input.text });
    const link = (name: string, mimeType: string, data: string) => {
      const file = this.attachments.materialize(data, path.extname(name) || ".bin");
      files.push(file);
      blocks.push({ type: "resource_link", uri: pathToFileURL(file.path).href, name, mimeType });
    };
    for (const im of input.images ?? []) {
      if (this.promptCaps.image === true) blocks.push({ type: "image", mimeType: im.media_type, data: im.data });
      else link(`image.${im.media_type.split("/")[1]?.replace(/\W.*$/, "") || "bin"}`, im.media_type, im.data);
    }
    for (const d of input.documents ?? []) link(d.name, d.media_type, d.data);
    return blocks.length ? blocks : [{ type: "text", text: input.text }];
  }

  async interrupt(): Promise<void> {
    // 카드는 에이전트의 답을 기다리지 않고 바로 닫는다.
    this.stopped = true;
    this.turnAbort.abort();
    if (this.promptSent) this.stdio.notify("session/cancel", { sessionId: this.sessionId });
  }

  // ── 에이전트가 보내는 것 ──

  private onUpdate(update: Rec): void {
    if (this.disposed) return;
    const kind = update.sessionUpdate;
    if (kind === "available_commands_update") {
      this.commands = menuCommands(update.availableCommands);
      const seen = JSON.stringify(this.commands);
      if (seen === this.commandsSeen) return; // 같은 목록을 되풀이해 알리는 에이전트가 있다
      this.commandsSeen = seen;
      this.emit("session/update", { update });
    } else if (this.compacting) {
      return;
    } else if (kind === "usage_update") {
      if (typeof update.used !== "number" || typeof update.size !== "number" || update.size <= 0) return;
      this.lastUsage = { totalTokens: update.used, maxTokens: update.size };
      this.usageInvalidated = false;
      const cost = rec(update.cost);
      if (cost?.currency === "USD" && typeof cost.amount === "number") this.costUsd = cost.amount;
      if (this.turn) this.emit("session/update", { update });
    } else if (this.turn) {
      this.turn.add(update);
      if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") this.emit("session/update", { update });
      if (isSettledTool(update)) this.cards.get(String(update.toolCallId))?.abort();
    }
  }

  private async onPermission(params: Rec): Promise<unknown> {
    const signal = this.turnAbort.signal;
    if (!this.turn || signal.aborted) return CANCELLED;
    // 요청에는 바뀐 칸만 오므로 앞서 알린 도구 정보와 합쳐서 보여 준다.
    const call = this.turn.tool(rec(params.toolCall) ?? {}, true);
    const toolId = typeof call.toolCallId === "string" && call.toolCallId ? call.toolCallId : `perm-${randomUUID()}`;
    const toolKind = acpToolKind(call);
    const title = typeof call.title === "string" ? call.title.trim() : "";
    const secret = acpTouchesSecret(call);
    const input = neutralInput(call);
    if (toolKind === "bash" && !acpCommand(call) && title) input.command = title; // 명령을 제목으로만 알리는 에이전트
    const displayName =
      toolKind === "bash" ? st("notice.acp.tool.command")
      : toolKind === "file_change" ? st("notice.acp.tool.fileChange")
      : title && title.length <= 80 && !title.includes("\n") ? title
      : st("notice.acp.tool.generic");
    const notes = list(call.content).map((b) => blockText(b.content)).filter((t) => t.trim());
    const description = [title !== displayName && title !== input.command ? title : "", ...notes].filter(Boolean).join("\n");
    const allow = pickOption(params.options, "allow");
    const wider = allow && allow.kind !== "allow_once" ? st("notice.acp.widerScope", { name: this.agent.displayName, option: String(allow.name ?? allow.optionId) }) : undefined;
    let mutation: MutationPreview | undefined;
    try {
      if (toolKind === "file_change") mutation = mutationOf(call, this.opts.cwd);
    } catch (e) {
      void reportError(e, { component: "session", operation: "provider.mutation.preview", severity: "warning", session_id: this.opts.sessionId, provider: this.provider });
    }
    this.cards.get(toolId)?.abort(); // 같은 도구를 다시 물으면 앞 카드를 닫는다
    const card = new AbortController();
    this.cards.set(toolId, card);
    try {
      const out = await this.opts.onPermission({
        toolName: typeof call.kind === "string" ? call.kind : "tool",
        displayName,
        ...(description && !secret ? { description } : {}),
        ...(wider ? { decisionReason: wider } : {}),
        input: secret ? redactInput(input, st("notice.mutation.redactedSecret")) : input,
        ...(mutation ? { mutation } : {}),
        toolUseID: toolId,
        toolKind,
        signal: AbortSignal.any([signal, card.signal]),
      });
      const option = signal.aborted ? undefined : out.allow ? allow : pickOption(params.options, "reject");
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : CANCELLED;
    } finally {
      if (this.cards.get(toolId) === card) this.cards.delete(toolId);
    }
  }

  private onExit(detail: string): void {
    this.turnAbort.abort();
    this.turn?.end(); // 끊기기 전까지 받은 글을 남긴다
    this.finishCommandOperation("failed");
    this.bridge?.dispose();
    this.bridge = null;
    this.queue.length = 0;
    this.endStream(this.disposed ? undefined : new Error(detail));
  }

  // ── 설정과 조회 ──

  private async applyModel(wanted: string): Promise<void> {
    const found = this.models.find((m) => m.value === wanted || m.displayName === wanted);
    if (!found) throw new Error(st("notice.acp.modelUnknown", { name: this.agent.displayName, model: wanted }));
    if (found.value !== this.model) await this.stdio.request("session/set_model", { sessionId: this.sessionId, modelId: found.value });
    this.model = found.value;
  }

  async setModel(model: string): Promise<void> {
    await this.handshake();
    await this.applyModel(model);
  }

  async setEffort(_effort: SessionEffort): Promise<void> {
    throw new Error(this.text("effortUnavailable"));
  }

  async setPermissionMode(mode: PermissionMode): Promise<{ deferred: boolean }> {
    if (mode !== "manual") throw new Error(st("routes.sessions.permissionModeUnavailable"));
    return { deferred: false };
  }

  async permissionModes(): Promise<{ modes: readonly PermissionMode[]; current: PermissionMode }> {
    return { modes: ["manual"], current: "manual" };
  }

  /** 에이전트가 자기 설정으로 무엇을 묻지 않고 실행하는지 알 수 없다. "0개"가 아니라 "모름"이 사실이다. */
  async effectivePermissionPolicy(): Promise<PermissionPolicy> {
    return { bypassAll: false, autoApproveRules: 0, autoApproveMode: "unknown", sources: [] };
  }

  async contextUsage(): Promise<ContextUsage> {
    if (this.lastUsage) return this.lastUsage;
    if (this.usageInvalidated) return { totalTokens: 0, maxTokens: 0 };
    throw new Error(this.text("noUsageYet"));
  }

  async usage(): Promise<ProviderUsage> {
    return {
      windowsAvailable: false,
      windows: [],
      ...(this.costUsd !== undefined ? { costUsd: this.costUsd } : {}),
      ...(this.lastUsage ? { context: { used: this.lastUsage.totalTokens, size: this.lastUsage.maxTokens } } : {}),
    };
  }

  async listCommands(): Promise<RuntimeCommand[]> {
    await this.handshake();
    return this.commands;
  }

  async executeCommand(command: RuntimeCommandInvocation): Promise<RuntimeCommandResult> {
    await this.handshake();
    const found = this.commands.find((c) => c.name.toLowerCase() === command.name.toLowerCase());
    if (!found) return { accepted: false, error: st("notice.command.unsupported", { command: command.name }) };
    if (this.commandOperation || this.running || this.queue.length) return { accepted: false, error: st("notice.command.busy") };
    const text = `/${found.name} ${command.arguments}`.trim();
    if (found.name.toLowerCase() === "compact") {
      this.startCompactOperation();
      this.queue.push({ text, compact: true });
      void this.pump();
      return { accepted: true, startsTurn: false };
    }
    this.push({ text });
    return { accepted: true, startsTurn: true };
  }

  async compactContext(): Promise<void> {
    const out = await this.executeCommand({ name: "compact", arguments: "" });
    if (!out.accepted) throw new Error(out.error);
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

  // ── 사건 흐름과 정리 ──

  async *events(): AsyncIterable<RawProviderEventBody> {
    try {
      for (;;) {
        if (this.pending.length) yield this.pending.shift()!;
        else if (this.streamError) throw this.streamError;
        else if (this.streamEnded) return;
        else await new Promise<void>((r) => (this.wake = r));
      }
    } finally {
      this.finishCommandOperation("failed");
    }
  }

  private emit(method: string, params: Rec): void {
    this.pending.push({ kind: ACP_KIND, msg: { method, params } });
    this.wake?.();
  }

  private endStream(error?: Error): void {
    if (this.streamEnded) return;
    this.streamError = error ?? null;
    this.streamEnded = true;
    this.wake?.();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.queue.length = 0;
    this.turnAbort.abort();
    this.finishCommandOperation("failed");
    this.attachments.disposeAll();
    this.bridge?.dispose();
    this.bridge = null;
    this.endStream();
    await this.stdio.close();
  }
}
