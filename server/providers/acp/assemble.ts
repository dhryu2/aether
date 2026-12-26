/**
 * 한 턴의 ACP 알림을 저장할 사건으로 모은다. 대화 중 저장과 터미널 기록 가져오기가 같은 모양이 되도록 함께 쓴다.
 *
 * - 글 조각은 이어 붙여 도구 호출 앞이나 종류가 바뀔 때 한 건으로 낸다(원래 순서 유지).
 * - ACP의 도구 갱신에는 바뀐 칸만 온다. 앞선 알림과 합쳐, 호출 한 건과 결과 한 건만 낸다.
 *   인자가 늦게 오는 에이전트가 있어 호출은 인자를 알게 되거나 끝날 때까지 미룬다.
 */
import { blockText, isSettledTool } from "./codec";
import { rec } from "./transport";

type Rec = Record<string, unknown>;
type Tool = { update: Rec; shown: boolean; done: boolean };

const CHUNK_TARGET: Record<string, string> = { agent_message_chunk: "agent_message", agent_thought_chunk: "agent_thought" };

export class AcpTurn {
  private text: { kind: string; messageId: unknown; text: string } | null = null;
  private readonly tools = new Map<string, Tool>();

  constructor(private readonly emit: (update: Rec) => void) {}

  add(update: Rec): void {
    const kind = CHUNK_TARGET[String(update.sessionUpdate)];
    if (kind) {
      if (this.text && (this.text.kind !== kind || this.text.messageId !== update.messageId)) this.flushText();
      this.text ??= { kind, messageId: update.messageId, text: "" };
      this.text.text += blockText(update.content);
    } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      this.tool(update);
    } else if (update.sessionUpdate === "plan") {
      this.flushText();
      this.emit(update);
    }
  }

  /** 도구 알림을 합치고, 낼 때가 됐으면 낸다. show면 인자를 몰라도 호출을 바로 낸다(승인 카드 앞). 합친 상태를 돌려준다. */
  tool(update: Rec, show = false): Rec {
    const given = Object.fromEntries(Object.entries(update).filter(([, v]) => v != null));
    const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
    if (!id) return given;
    let tool = this.tools.get(id);
    // 끝난 번호로 다시 승인을 물으면 새 호출이다. 옛 명령을 카드에 보여 주지 않는다.
    if (!tool || (tool.done && show)) this.tools.set(id, (tool = { update: {}, shown: false, done: false }));
    if (tool.done) return tool.update;
    tool.update = { ...tool.update, ...given };
    const settled = isSettledTool(tool.update);
    if (show || settled || Object.keys(rec(tool.update.rawInput) ?? {}).length) this.showCall(tool);
    if (settled) {
      tool.done = true;
      this.emit({ ...tool.update, sessionUpdate: "tool_call_update" });
    }
    return tool.update;
  }

  end(): void {
    for (const tool of this.tools.values()) this.showCall(tool);
    this.flushText();
  }

  private showCall(tool: Tool): void {
    if (tool.shown) return;
    tool.shown = true;
    this.flushText();
    // 결과 칸은 결과 사건에만 싣는다. 변경 내용(diff)이 두 번 저장되지 않게 한다.
    const { content: _content, rawOutput: _output, ...call } = tool.update;
    this.emit({ ...call, sessionUpdate: "tool_call" });
  }

  private flushText(): void {
    const t = this.text;
    this.text = null;
    if (t?.text.trim()) this.emit({ sessionUpdate: t.kind, content: { type: "text", text: t.text } });
  }
}
