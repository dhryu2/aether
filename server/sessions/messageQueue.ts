/**
 * 세션별 대기 메시지. 턴이 도는 동안 받은 다음 말을 서버가 들고 있다가 차례로 보낸다.
 * 화면이 닫혀 있어도, 서버를 다시 켜도 남는다. 저장은 세션 폴더의 `queue.json`(0600)이라 세션을 지우면 함께 사라진다.
 *
 * 여기는 목록과 저장만 안다. 언제 보낼지는 SessionManager가 정한다.
 * held는 "자동으로 보내지 않고 붙들어 둔다"는 표시다. 멈춤·실패·한도 막힘·서버 재시작 뒤에 켜지고, 턴이 정상으로 끝나면 풀린다.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config";
import { reportError } from "../observability/report";
import type { DocRef, ImageRef, QueuedMessage, QueuedMessageView, QueueState, TextAttachment } from "../../shared/http";

export const MAX_QUEUED = 20;
const QID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export type QueueInput = { text: string; images?: ImageRef[]; documents?: DocRef[]; texts?: TextAttachment[]; brief?: true };

type Entry = { rev: number; held: boolean; items: QueuedMessage[]; sending?: string };

export class QueueError extends Error {
  constructor(readonly code: "full" | "missing" | "sending") {
    super(code);
  }
}

const entries = new Map<string, Entry>();
const subs = new Map<string, Set<(state: QueueState) => void>>();

const fileOf = (id: string) => path.join(config.dataDir, id, "queue.json");

function load(id: string): Entry {
  const found = entries.get(id);
  if (found) return found;
  let items: QueuedMessage[] = [];
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(id), "utf8")) as { items?: unknown };
    if (Array.isArray(raw.items)) items = raw.items.filter((it): it is QueuedMessage => typeof it?.qid === "string" && typeof it?.text === "string");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") void reportError(e, { component: "session", operation: "session.queue.load", session_id: id });
  }
  // 디스크에서 되살린 목록은 턴이 어떻게 끝났는지 모른다. 다음 정상 종료나 사람의 요청까지 붙들어 둔다.
  const entry: Entry = { rev: 0, held: items.length > 0, items };
  entries.set(id, entry);
  return entry;
}

/** 폴더를 만들지 않는다. 지워진 세션이면 ENOENT로 던져 폴더를 되살리지 않는다. */
function save(id: string, items: QueuedMessage[]): void {
  const file = fileOf(id);
  if (!items.length) {
    fs.rmSync(file, { force: true });
    return;
  }
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify({ items }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** 화면에 보내는 모양. 글자 파일은 커서 원문을 빼고 이름만 싣는다. */
function view(it: QueuedMessage): QueuedMessageView {
  const { texts, clientMessageId: _id, ...rest } = it;
  return texts?.length ? { ...rest, textNames: texts.map((x) => x.name) } : rest;
}

function publish(id: string, entry: Entry): void {
  entry.rev = Math.max(entry.rev + 1, Date.now()); // 서버를 다시 켜도 늘기만 한다. 화면이 늦게 온 옛 목록을 거른다
  const state = queueState(id);
  for (const fn of subs.get(id) ?? []) {
    try {
      fn(state);
    } catch (e) {
      void reportError(e, { component: "session", operation: "session.queue.notify", session_id: id });
    }
  }
}

/** 저장이 끝난 뒤에만 메모리를 바꾼다. 저장에 실패하면 목록은 그대로이고 예외가 나간다. */
function commit(id: string, entry: Entry, items: QueuedMessage[]): void {
  save(id, items);
  entry.items = items;
  if (!items.length) entry.held = false;
  publish(id, entry);
}

export function queueState(id: string): QueueState {
  const e = load(id);
  return { rev: e.rev, held: e.held, items: e.items.map(view) };
}

export const queuedItems = (id: string): readonly QueuedMessage[] => load(id).items;
export const queueHead = (id: string): QueuedMessage | undefined => load(id).items[0];
export const isQueueHeld = (id: string): boolean => load(id).held;

/** 줄 끝에 넣는다. 같은 clientMessageId가 이미 있으면 그 항목을 그대로 돌려준다(재시도 안전). */
export function enqueueMessage(id: string, input: QueueInput, clientMessageId?: string): QueuedMessage {
  const entry = load(id);
  const same = clientMessageId ? entry.items.find((it) => it.clientMessageId === clientMessageId) : undefined;
  if (same) return same;
  if (entry.items.length >= MAX_QUEUED) throw new QueueError("full");
  // 화면이 만든 식별자를 그대로 쓰면 서버 목록이 와도 같은 말풍선으로 남는다.
  const qid = clientMessageId && QID_RE.test(clientMessageId) && !entry.items.some((it) => it.qid === clientMessageId) ? clientMessageId : randomUUID();
  const item: QueuedMessage = { ...input, qid, clientMessageId: clientMessageId || qid, createdAt: Date.now() };
  commit(id, entry, [...entry.items, item]);
  return item;
}

function editable(entry: Entry, qid: string): QueuedMessage {
  const item = entry.items.find((it) => it.qid === qid);
  if (!item) throw new QueueError("missing");
  if (entry.sending === qid) throw new QueueError("sending");
  return item;
}

export const queuedItem = (id: string, qid: string): QueuedMessage => editable(load(id), qid);

export function updateQueued(id: string, qid: string, input: QueueInput): QueuedMessage {
  const entry = load(id);
  const cur = editable(entry, qid);
  const next: QueuedMessage = { ...input, qid, clientMessageId: cur.clientMessageId, createdAt: cur.createdAt };
  commit(id, entry, entry.items.map((it) => (it.qid === qid ? next : it)));
  return next;
}

export function removeQueued(id: string, qid: string): QueuedMessage {
  const entry = load(id);
  const item = editable(entry, qid);
  commit(id, entry, entry.items.filter((it) => it.qid !== qid));
  return item;
}

export function setQueueHeld(id: string, held: boolean): void {
  const entry = load(id);
  const next = held && entry.items.length > 0;
  if (entry.held === next) return;
  entry.held = next;
  publish(id, entry);
}

/**
 * 맨 앞 하나를 보낸다. 한 번에 하나만 보내고, 보내는 동안은 고치거나 취소할 수 없다.
 * 보낸 뒤에 목록에서 뺀다. 그 사이 서버가 꺼져도 말은 남고, 다시 보낼 때는 같은 clientMessageId라 대화에 두 번 들어가지 않는다.
 */
export async function sendQueueHead(id: string, send: (item: QueuedMessage) => Promise<unknown>): Promise<"sent" | "empty" | "busy"> {
  const entry = load(id);
  if (entry.sending) return "busy";
  const item = entry.items[0];
  if (!item) return "empty";
  entry.sending = item.qid;
  try {
    await send(item);
  } finally {
    entry.sending = undefined;
  }
  if (entries.get(id) !== entry) return "sent"; // 보내는 사이 세션이 지워졌다
  const rest = entry.items.filter((it) => it.qid !== item.qid);
  try {
    commit(id, entry, rest);
  } catch (e) {
    // 대화에는 이미 들어갔다. 파일에 남은 항목은 다음 시작 때 중복으로 걸러진다.
    void reportError(e, { component: "session", operation: "session.queue.save", session_id: id });
    entry.items = rest;
    publish(id, entry);
  }
  return "sent";
}

export function subscribeQueue(id: string, fn: (state: QueueState) => void): () => void {
  const set = subs.get(id) ?? new Set();
  set.add(fn);
  subs.set(id, set);
  return () => {
    set.delete(fn);
    if (!set.size && subs.get(id) === set) subs.delete(id);
  };
}

/** 세션을 지울 때 메모리에서 뺀다. 파일은 세션 폴더와 함께 지워진다. */
export function forgetQueue(id: string): void {
  entries.delete(id);
}
