/**
 * 등록한 원격 서버의 상태(연결 여부, 확인을 기다리는 세션 수)를 모은다. 값은 메모리에만 둔다.
 * 등록이 1대 이상일 때만 타이머가 있다. 0대면 네트워크 요청을 하지 않는다.
 */
import { reportError } from "../observability/report";
import { st } from "../i18n";
import type { RemoteServerStatus, RemoteServerView, SessionListItem } from "../../shared/http";
import { RemoteError, readJson, type RemoteClient } from "./client";
import type { RemoteRecord, RemoteStore } from "./store";

const INTERVAL_MS = 25_000;
const MAX_SESSIONS_BYTES = 8 * 1024 * 1024;

type State = { status: RemoteServerStatus; version?: string; waitingCount: number; runningCount: number; lastCheckedAt?: number };
const UNKNOWN: State = { status: "unknown", waitingCount: 0, runningCount: 0 };

export function createRemoteMonitor(store: RemoteStore, client: RemoteClient, intervalMs = INTERVAL_MS) {
  const states = new Map<string, State>();
  let abort = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;
  let started = false;
  let busy = false;

  /** 확인할 수 없는 상태의 건수는 배지로 띄우지 않는다. */
  function set(id: string, patch: Partial<State>): void {
    const next = { ...(states.get(id) ?? UNKNOWN), ...patch };
    if (next.status !== "online") next.waitingCount = next.runningCount = 0;
    states.set(id, next);
  }

  function view(record: RemoteRecord): RemoteServerView {
    const s = states.get(record.id) ?? UNKNOWN;
    return {
      id: record.id,
      name: record.name,
      url: record.url,
      authMode: record.authMode,
      ...s,
      ...(s.status === "offline" ? { error: st("routes.remotes.unreachable") } : {}),
      ...(s.status === "auth_required" ? { error: st("routes.remotes.auth_required") } : {}),
      hasToken: !!(record.accessToken || record.refreshToken),
    };
  }

  async function check(id: string): Promise<void> {
    const record = store.get(id);
    if (!record) return;
    let patch: Partial<State> = {};
    try {
      const health = await client.probe(record.url, abort.signal);
      if (store.get(id)?.url !== record.url) return;
      if (health.auth !== record.authMode) store.update(id, { authMode: health.auth });
      patch = { version: health.version };
      const now = store.get(id);
      if (health.auth === "password" && !now?.accessToken && !now?.refreshToken) throw new RemoteError("auth_required");
      const res = await client.send(id, "/api/sessions", { method: "GET", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5_000)]) });
      const body = res.ok ? await readJson(res, MAX_SESSIONS_BYTES) : void res.body?.cancel().catch(() => {});
      const sessions = (Array.isArray(body?.sessions) ? body.sessions : []) as (SessionListItem | null)[];
      const count = (attention: string) => sessions.filter((s) => s?.attention === attention && !s.archivedAt).length;
      patch = res.ok
        ? { ...patch, status: "online", waitingCount: count("waiting"), runningCount: count("running") }
        : { ...patch, status: "offline" };
    } catch (error) {
      // 원격이 꺼져 있거나 로그인이 끝난 것은 정상 환경이라 기록하지 않는다.
      if (!(error instanceof RemoteError)) void reportError(error, { component: "server", operation: "remotes.check" });
      patch = { ...patch, status: error instanceof RemoteError && error.code === "auth_required" ? "auth_required" : "offline" };
    }
    // 점검하는 사이 지워졌거나 주소가 바뀐 서버의 결과는 버린다.
    if (store.get(id)?.url !== record.url) return;
    set(id, { ...patch, lastCheckedAt: Date.now() });
  }

  async function checkAll(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await Promise.all(store.list().map((r) => check(r.id)));
    } catch (error) {
      void reportError(error, { component: "server", operation: "remotes.check" });
    } finally {
      busy = false;
    }
  }

  /** 등록 수에 맞춰 타이머를 켜고 끈다. */
  function sync(): void {
    const needed = started && store.list().length > 0;
    if (needed && !timer) {
      timer = setInterval(() => void checkAll(), intervalMs);
      timer.unref?.();
    } else if (!needed && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  return {
    view,
    check,
    sync,
    mark: (id: string, status: RemoteServerStatus) => set(id, { status }),
    forget: (id: string) => void states.delete(id),
    start(): void {
      started = true;
      sync();
      if (timer) void checkAll();
    },
    stop(): void {
      started = false;
      sync();
      abort.abort();
      abort = new AbortController();
    },
  };
}

export type RemoteMonitor = ReturnType<typeof createRemoteMonitor>;
