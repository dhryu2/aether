/**
 * 외부 알림 출구 — 웹훅과 ntfy.
 *
 * 설정은 <dataDir>/notify-channels.json(0600)에 둔다. 판정부가 만든 의도를 받아 출구마다 따로 보낸다.
 * 기본은 세션 표시 이름·종류·시각만 나간다. 의도의 title/body에는 명령 인자·답변·코드가 섞이므로
 * includeBody를 켠 출구에만 body를 싣는다. 실패 기록에는 주소·비밀값·본문을 넣지 않는다(이유 코드만).
 */
import { lookup } from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { config } from "../config";
import { st } from "../i18n";
import { reportError } from "../observability/report";
import { FailureTracker } from "../providers/failureTracking";
import { writeAtomic } from "../setup/save";
import type { NotifyChannelName, NotifyChannelsView } from "../../shared/http";
import type { NotifyIntent } from "./worthNotifying";

type Webhook = { enabled: boolean; url: string; secretHeaderName: string; secretHeaderValue: string; includeBody: boolean };
type Ntfy = { enabled: boolean; serverUrl: string; topic: string; token: string; includeBody: boolean };
export type NotifyChannels = { webhook: Webhook; ntfy: Ntfy };

const defaults = (): NotifyChannels => ({
  webhook: { enabled: false, url: "", secretHeaderName: "", secretHeaderValue: "", includeBody: false },
  ntfy: { enabled: false, serverUrl: "https://ntfy.sh", topic: "", token: "", includeBody: false },
});

export type InputError = { channel: NotifyChannelName; key: `notify.channel.error.${"invalid" | "url" | "blocked" | "topic" | "header" | "secret" | "required" | "originChanged"}` };

// 클라우드 메타데이터와 링크 로컬만 막는다. 스스로 운영하는 ntfy를 위해 사설망·localhost는 연다.
// IPv4 규칙은 IPv4-mapped IPv6 표기에도 걸린다.
const blocked = new net.BlockList();
blocked.addSubnet("169.254.0.0", 16, "ipv4");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addAddress("fd00:ec2::254", "ipv6");
const BLOCKED_NAMES = new Set(["metadata.google.internal"]);

const isBlockedAddress = (address: string) => {
  const family = net.isIP(address);
  return family !== 0 && blocked.check(address, family === 6 ? "ipv6" : "ipv4");
};

const hostOf = (u: URL) => u.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");

/** 저장 때의 글자 검사. 이름이 가리키는 주소는 보내기 직전에 다시 본다. */
function urlProblem(text: string): "url" | "blocked" | undefined {
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    // 사용자가 입력한 주소의 형식 거절이다.
    return "url";
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return "url";
  const host = hostOf(u);
  return BLOCKED_NAMES.has(host) || isBlockedAddress(host) ? "blocked" : undefined;
}

const originOf = (text: string) => (URL.canParse(text) ? new URL(text).origin : "");
const CONTROL = /[\u0000-\u001f\u007f]/;
// HTTP 헤더 값은 Latin-1 밖 글자를 실을 수 없어, 저장은 되고 보낼 때마다 실패한다.
const HEADER_SAFE = /^[\u0020-\u007e\u0080-\u00ff]*$/;
const TOKEN_CHARS = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const FORBIDDEN_HEADERS = new Set(["host", "content-length", "content-type", "transfer-encoding", "connection"]);

const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

/** undefined는 저장된 값 유지, null·빈 문자열은 삭제. 형식이 틀리면 null을 돌린다. */
function secretOf(v: unknown, stored: string): string | null {
  if (v === undefined) return stored;
  if (v === null) return "";
  return text(v, 2048) && !CONTROL.test(v) && HEADER_SAFE.test(v) ? v : null;
}

/** 요청(또는 저장 파일)을 검사해 저장할 모양을 만든다. prev는 지금 저장된 설정이다. */
export function parseChannels(raw: unknown, prev: NotifyChannels): { value: NotifyChannels } | { error: InputError } {
  const body = (raw ?? {}) as { webhook?: Record<string, unknown>; ntfy?: Record<string, unknown> };
  const fail = (channel: NotifyChannelName, key: string) => ({ error: { channel, key: `notify.channel.error.${key}` } as InputError });

  const w = body.webhook;
  if (!w || typeof w !== "object" || typeof w.enabled !== "boolean" || typeof w.includeBody !== "boolean" || !text(w.url, 2048)) return fail("webhook", "invalid");
  const url = w.url.trim();
  const headerName = w.secretHeaderName === undefined || w.secretHeaderName === null ? "" : w.secretHeaderName;
  if (!text(headerName, 128) || (headerName && (!TOKEN_CHARS.test(headerName) || FORBIDDEN_HEADERS.has(headerName.toLowerCase())))) return fail("webhook", "header");
  const headerValue = secretOf(w.secretHeaderValue, prev.webhook.secretHeaderValue);
  if (headerValue === null) return fail("webhook", "secret");
  if (!headerName !== !headerValue) return fail("webhook", "header");
  const webhookProblem = url ? urlProblem(url) : w.enabled ? "required" : undefined;
  if (webhookProblem) return fail("webhook", webhookProblem);
  // 저장된 비밀값이 새 주소로 새지 않게, 보낼 곳이 바뀌면 다시 넣거나 지우게 한다.
  if (w.secretHeaderValue === undefined && headerValue && originOf(url) !== originOf(prev.webhook.url)) return fail("webhook", "originChanged");

  const n = body.ntfy;
  if (!n || typeof n !== "object" || typeof n.enabled !== "boolean" || typeof n.includeBody !== "boolean" || !text(n.serverUrl, 2048) || !text(n.topic, 64)) return fail("ntfy", "invalid");
  const serverUrl = n.serverUrl.trim() || defaults().ntfy.serverUrl;
  const topic = n.topic.trim();
  if (topic && !/^[A-Za-z0-9_-]{1,64}$/.test(topic)) return fail("ntfy", "topic");
  if (n.enabled && !topic) return fail("ntfy", "required");
  const ntfyProblem = urlProblem(serverUrl);
  if (ntfyProblem) return fail("ntfy", ntfyProblem);
  const token = secretOf(n.token, prev.ntfy.token);
  if (token === null) return fail("ntfy", "secret");
  if (n.token === undefined && token && originOf(serverUrl) !== originOf(prev.ntfy.serverUrl)) return fail("ntfy", "originChanged");

  return {
    value: {
      webhook: { enabled: w.enabled, url, secretHeaderName: headerName, secretHeaderValue: headerValue, includeBody: w.includeBody },
      ntfy: { enabled: n.enabled, serverUrl, topic, token, includeBody: n.includeBody },
    },
  };
}

const file = () => path.join(config.dataDir, "notify-channels.json");
const failures = new FailureTracker();

/** 파일이 없거나 깨졌으면 꺼진 기본값. */
export function readChannels(): NotifyChannels {
  try {
    const stored = JSON.parse(fs.readFileSync(file(), "utf8"));
    // 저장 파일은 비밀값이 늘 들어 있어 origin 규칙에 걸리지 않는다.
    const parsed = parseChannels(stored, defaults());
    return "value" in parsed ? parsed.value : defaults();
  } catch (e) {
    failures.file(e, { component: "notify", operation: "notify.channels.load" }, file());
    return defaults();
  }
}

export function writeChannels(value: NotifyChannels): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  writeAtomic(file(), JSON.stringify(value), 0o600);
}

/** 비밀값 평문을 뺀 응답 모양. */
export function channelsView({ webhook, ntfy }: NotifyChannels): NotifyChannelsView {
  const { secretHeaderValue, ...w } = webhook;
  const { token, ...n } = ntfy;
  return { webhook: { ...w, hasSecret: !!secretHeaderValue }, ntfy: { ...n, hasSecret: !!token } };
}

class SendFailure extends Error {
  constructor(readonly reason: "not_configured" | "blocked" | "dns" | "timeout" | "redirect" | "network" | "http", readonly status?: number) {
    super(status ? `${reason}_${status}` : reason);
  }
}

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<void> {
  if (urlProblem(url)) throw new SendFailure("blocked");
  const host = hostOf(new URL(url));
  if (!net.isIP(host)) {
    let addresses: { address: string }[];
    try {
      addresses = await lookup(host, { all: true });
    } catch {
      throw new SendFailure("dns");
    }
    // shortcut: 검사한 뒤 fetch가 다시 풀므로 DNS 재바인딩까지는 막지 못한다. 필요해지면 검사한 주소로 고정해 연결한다.
    if (addresses.some((a) => isBlockedAddress(a.address))) throw new SendFailure("blocked");
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  } catch (e) {
    const err = e as Error & { cause?: Error };
    throw new SendFailure(err.name === "TimeoutError" ? "timeout" : /redirect/i.test(err.cause?.message ?? "") ? "redirect" : "network");
  }
  await res.body?.cancel().catch(() => {}); // 응답 본문은 읽지 않는다
  if (!res.ok) throw new SendFailure("http", res.status);
}

type Message = { kind: string; sessionId: string; name: string; body?: string };

function send(channel: NotifyChannelName, c: NotifyChannels, m: Message): Promise<void> {
  const at = new Date().toISOString();
  if (channel === "webhook") {
    const { url, secretHeaderName, secretHeaderValue, includeBody } = c.webhook;
    if (!url) return Promise.reject(new SendFailure("not_configured"));
    return post(url, secretHeaderValue ? { [secretHeaderName]: secretHeaderValue } : {}, {
      kind: m.kind,
      session: { id: m.sessionId, name: m.name },
      at,
      ...(includeBody && m.body ? { body: m.body } : {}),
    });
  }
  const { serverUrl, topic, token, includeBody } = c.ntfy;
  if (!topic) return Promise.reject(new SendFailure("not_configured"));
  const label = st(`notify.channel.kind.${m.kind}` as Parameters<typeof st>[0]);
  // 헤더 발행은 한글이 깨지므로 JSON 발행을 쓴다.
  return post(serverUrl, token ? { Authorization: `Bearer ${token}` } : {}, {
    topic,
    title: m.name || "Aether",
    message: `${label} · ${at}${includeBody && m.body ? `\n${m.body}` : ""}`,
  });
}

/** 켜진 출구마다 따로 보낸다. 던지지 않는다. 돌려주는 약속은 시험이 기다리는 데만 쓴다. */
export function deliverExternalNotify(intent: NotifyIntent): Promise<void> {
  const channels = readChannels();
  const message: Message = {
    kind: intent.topic === "context" ? "context" : (intent.kind ?? "context"),
    sessionId: intent.sessionId,
    name: intent.sessionName ?? "",
    body: intent.body,
  };
  return Promise.all(
    (["webhook", "ntfy"] as const)
      .filter((channel) => channels[channel].enabled)
      .map(async (channel) => {
        const operation = `notify.${channel}.send`;
        try {
          await send(channel, channels, message);
          failures.clear(operation);
        } catch (e) {
          const reason = e instanceof SendFailure ? e.message : "network";
          failures.report(new Error(`external notify failed: ${reason}`), { component: "notify", operation, severity: "warning" });
        }
      }),
  ).then(
    () => {},
    (e) => void reportError(e, { component: "notify", operation: "notify.external", severity: "warning" }),
  );
}

/** 저장된 설정으로 한 번 보낸다. 꺼져 있어도 주소가 있으면 보낸다. */
export async function testChannel(channel: NotifyChannelName): Promise<{ ok: boolean; reason?: string }> {
  try {
    await send(channel, readChannels(), { kind: "test", sessionId: "", name: "Aether" });
    return { ok: true };
  } catch (e) {
    if (!(e instanceof SendFailure)) throw e;
    return { ok: false, reason: st(`notify.channel.fail.${e.reason}`, { status: e.status ?? "" }) };
  }
}
