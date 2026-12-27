/**
 * 터미널 한 개의 실행 상태 — PTY 출력을 화면 거울(headless 터미널)에 쌓고, 접속한 화면들에 나눠 보낸다.
 *
 * provider를 모르고 PtyHost 인터페이스만 쓴다. 입출력 바이트는 로그·오류에 남기지 않는다.
 * 흐름 제어 단위는 data 문자열 길이(UTF-16 코드 단위)다.
 */
import type { TerminalStreamMessage } from "../../../shared/http";
import type { PtyHost, PtyHostEvent, PtySpawn } from "./ptyHost";

export const TERMINAL_LIMITS = {
  maxTerminals: 8,
  maxViewers: 16, // 실행 단위 하나에 동시에 붙는 화면 수. 넘으면 가장 오래된 화면을 닫는다.
  maxSeqClients: 64, // 입력 순번을 기억하는 클라이언트 수. 넘으면 가장 오래된 것부터 잊는다.
  scrollback: 2000,
  creditChars: 256 * 1024,
  ackChars: 128 * 1024,
  ackMs: 250, // ackChars·ackMs는 화면 쪽 값이다. 서버와 화면이 같은 값을 보도록 여기 둔다.
  pendingMaxChars: 4 * 1024 * 1024,
  mirrorPauseChars: 4 * 1024 * 1024,
  mirrorHardMaxChars: 16 * 1024 * 1024, // 입력을 계속 보내도 이 이상 쌓이면 일시정지한다
  mirrorResumeChars: 1024 * 1024,
  inputUnpauseMs: 2000,
  batchMs: 48,
  batchAfterInputMs: 16,
  inputRecentMs: 1000,
  batchMaxChars: 64 * 1024,
  inputMaxChars: 64 * 1024,
  cols: [20, 500],
  rows: [5, 200],
} as const;

export type TerminalViewer = { clientId: string; send(m: TerminalStreamMessage): void; close(): void };
export type InputResult = { ok: true } | { dup: true } | { gap: number };

type HeadlessTerm = {
  cols: number;
  rows: number;
  buffer: { active: { cursorX: number; cursorY: number } };
  write(d: string, cb?: () => void): void;
  resize(c: number, r: number): void;
  loadAddon(a: unknown): void;
  dispose(): void;
};
type Serializer = { serialize(o?: { scrollback?: number }): string };

/** serialize 결과 끝에 커서 절대 위치를 덧붙인다. 안 붙이면 복원한 화면의 커서가 어긋난다. */
export function snapshotOf(term: unknown, serialize: () => string): string {
  const b = (term as HeadlessTerm).buffer.active;
  return `${serialize()}\x1b[${b.cursorY + 1};${b.cursorX + 1}H`;
}

type ViewerState = { v: TerminalViewer; inflight: number; pending: string; needSnapshot: boolean };

const inRange = (n: number, [lo, hi]: readonly [number, number] | readonly number[]) => Number.isInteger(n) && n >= lo && n <= hi;

export class TerminalRun {
  readonly id: string;
  private readonly host: PtyHost;
  private readonly term: HeadlessTerm;
  private readonly ser: Serializer;
  private readonly viewers = new Set<ViewerState>();
  private readonly viewerFns: ((count: number) => void)[] = [];
  private readonly lastSeq = new Map<string, number>();
  private readonly exitFns: (() => void)[] = [];
  private readonly unsub: () => void;
  private readonly participants = new Set<string>();
  private _owner: string | undefined;
  private _pid: number | undefined;
  private _token: string | undefined;
  private _startedAt: number | undefined;
  private batch = "";
  private batchTimer: NodeJS.Timeout | undefined;
  private lastInputAt = 0;
  private mirrorPending = 0;
  private paused = false;
  private noPauseUntil = 0;
  private exited = false;
  private startedP: Promise<void>;
  private resolveStarted!: () => void;
  private rejectStarted!: (e: Error) => void;
  private exitedP: Promise<void>;
  private resolveExited!: () => void;

  private constructor(o: { id: string; host: PtyHost; owner?: string }, term: HeadlessTerm, ser: Serializer) {
    this.id = o.id;
    this.host = o.host;
    this.term = term;
    this.ser = ser;
    this._owner = o.owner;
    this.startedP = new Promise((res, rej) => ((this.resolveStarted = res), (this.rejectStarted = rej)));
    this.startedP.catch(() => {});
    this.exitedP = new Promise((res) => (this.resolveExited = res));
    this.unsub = o.host.onEvent((e) => e.id === this.id && this.onHostEvent(e));
  }

  static async create(o: { id: string; host: PtyHost; spawn: Omit<PtySpawn, "id">; owner?: string }): Promise<TerminalRun> {
    const xh = (await import("@xterm/headless")) as unknown as { default?: { Terminal: new (o: object) => HeadlessTerm }; Terminal?: new (o: object) => HeadlessTerm };
    const xs = (await import("@xterm/addon-serialize")) as unknown as { default?: { SerializeAddon: new () => Serializer }; SerializeAddon?: new () => Serializer };
    const Terminal = (xh.default ?? xh).Terminal!;
    const SerializeAddon = (xs.default ?? xs).SerializeAddon!;
    const term = new Terminal({ cols: o.spawn.cols, rows: o.spawn.rows, scrollback: TERMINAL_LIMITS.scrollback, allowProposedApi: true });
    const ser = new SerializeAddon();
    term.loadAddon(ser);
    const run = new TerminalRun(o, term, ser);
    o.host.send({ op: "spawn", id: o.id, ...o.spawn });
    return run;
  }

  get cols() {
    return this.term.cols;
  }
  get rows() {
    return this.term.rows;
  }
  get owner() {
    return this._owner;
  }
  get pid() {
    return this._pid;
  }
  get token() {
    return this._token;
  }
  get startedAt() {
    return this._startedAt;
  }
  get viewerCount() {
    return this.viewers.size;
  }

  started(): Promise<void> {
    return this.startedP;
  }

  onExit(fn: () => void): void {
    if (this.exited) fn();
    else this.exitFns.push(fn);
  }

  onViewersChange(fn: (count: number) => void): () => void {
    this.viewerFns.push(fn);
    return () => {
      const i = this.viewerFns.indexOf(fn);
      if (i >= 0) this.viewerFns.splice(i, 1);
    };
  }

  private notifyViewers() {
    const n = this.viewers.size;
    for (const fn of [...this.viewerFns]) fn(n);
  }

  private onHostEvent(e: PtyHostEvent) {
    if (e.ev === "spawned") {
      [this._pid, this._token, this._startedAt] = [e.pid, e.token, e.startedAt];
      this.resolveStarted();
    } else if (e.ev === "data") {
      this.onData(e.data);
    } else if (e.ev === "error") {
      this.rejectStarted(Object.assign(new Error(e.message), { code: e.code }));
      this.finish();
    } else {
      this.term.write("", () => {
        this.rejectStarted(new Error("exited"));
        this.finish();
      });
    }
  }

  private onData(d: string) {
    const len = d.length;
    this.mirrorPending += len;
    if (!this.paused && this.mirrorPending > TERMINAL_LIMITS.mirrorPauseChars && (Date.now() >= this.noPauseUntil || this.mirrorPending > TERMINAL_LIMITS.mirrorHardMaxChars)) {
      this.paused = true;
      this.host.send({ op: "pause", id: this.id });
    }
    // 화면들에 보내는 것은 거울에 반영된 뒤에만 한다. 그래야 스냅샷과 보낸 출력이 어긋나지 않는다.
    this.term.write(d, () => {
      this.mirrorPending -= len;
      if (this.paused && this.mirrorPending < TERMINAL_LIMITS.mirrorResumeChars) this.resumeMirror();
      this.batch += d;
      if (this.batch.length >= TERMINAL_LIMITS.batchMaxChars) this.flush();
      else if (!this.batchTimer) {
        const recent = Date.now() - this.lastInputAt < TERMINAL_LIMITS.inputRecentMs;
        this.batchTimer = setTimeout(() => this.flush(), recent ? TERMINAL_LIMITS.batchAfterInputMs : TERMINAL_LIMITS.batchMs);
      }
    });
  }

  private resumeMirror() {
    this.paused = false;
    this.host.send({ op: "resume", id: this.id });
  }

  private flush() {
    if (this.batchTimer) clearTimeout(this.batchTimer);
    this.batchTimer = undefined;
    const data = this.batch;
    if (!data) return;
    this.batch = "";
    for (const vs of [...this.viewers]) this.deliver(vs, data);
  }

  private safeSend(vs: ViewerState, m: TerminalStreamMessage) {
    try {
      vs.v.send(m);
    } catch {
      if (this.viewers.delete(vs)) this.notifyViewers();
    }
  }

  private deliver(vs: ViewerState, data: string) {
    if (vs.needSnapshot) return; // ack가 오면 스냅샷 하나로 대신한다
    vs.pending += data;
    if (vs.pending.length > TERMINAL_LIMITS.pendingMaxChars) {
      vs.pending = "";
      vs.needSnapshot = true;
      return;
    }
    this.drain(vs);
  }

  private drain(vs: ViewerState) {
    while (vs.pending && vs.inflight < TERMINAL_LIMITS.creditChars) {
      let n = Math.min(vs.pending.length, TERMINAL_LIMITS.creditChars - vs.inflight);
      const last = vs.pending.charCodeAt(n - 1);
      if (n < vs.pending.length && last >= 0xd800 && last <= 0xdbff) n--; // 짝 글자 중간에서 자르지 않는다
      if (n <= 0) break;
      const chunk = vs.pending.slice(0, n);
      vs.pending = vs.pending.slice(n);
      vs.inflight += n;
      this.safeSend(vs, { t: "out", data: chunk });
    }
  }

  private sendSnapshot(vs: ViewerState) {
    this.flush(); // 이미 거울에 반영된 출력이 스냅샷과 겹쳐 두 번 보이지 않게 먼저 비운다
    vs.needSnapshot = false;
    vs.pending = "";
    const data = snapshotOf(this.term, () => this.ser.serialize({ scrollback: TERMINAL_LIMITS.scrollback }));
    vs.inflight += data.length;
    this.safeSend(vs, { t: "snapshot", data, cols: this.cols, rows: this.rows, ...(this._owner ? { owner: this._owner } : {}) });
  }

  attach(v: TerminalViewer): () => void {
    if (this.exited) {
      // 이미 끝난 실행 단위는 폐기된 거울을 쓰지 않고 끝났음만 알린다.
      try {
        v.send({ t: "exit" });
        v.close();
      } catch {
        /* 이미 닫힘 */
      }
      return () => {};
    }
    const vs: ViewerState = { v, inflight: 0, pending: "", needSnapshot: false };
    while (this.viewers.size >= TERMINAL_LIMITS.maxViewers) {
      const oldest: ViewerState = this.viewers.values().next().value!;
      this.viewers.delete(oldest);
      try { oldest.v.close(); } catch { /* 이미 닫힘 */ }
    }
    this.viewers.add(vs);
    this.notifyViewers();
    this.sendSnapshot(vs);
    return () => {
      if (this.viewers.delete(vs)) this.notifyViewers();
    };
  }

  /** 재확인을 통과해 터미널을 연 기기를 참여자로 적는다. 기기 식별자가 없으면(로컬 전용 모드) 적지 않는다. */
  join(deviceId: string | undefined): void {
    if (deviceId) this.participants.add(deviceId);
  }

  /** 기기 식별자가 없으면 기존처럼 허용하고, 있으면 참여자만 허용한다. */
  allows(deviceId: string | undefined): boolean {
    return !deviceId || this.participants.has(deviceId);
  }

  ack(clientId: string, chars: number): void {
    if (!Number.isInteger(chars) || chars < 0) throw new RangeError("ack 길이가 올바르지 않다");
    for (const vs of this.viewers) {
      if (vs.v.clientId !== clientId) continue;
      vs.inflight = Math.max(0, vs.inflight - chars);
      if (vs.needSnapshot && vs.inflight < TERMINAL_LIMITS.creditChars) this.sendSnapshot(vs);
      else this.drain(vs);
    }
  }

  input(clientId: string, seq: number, data: string, claim: boolean): InputResult {
    if (!Number.isInteger(seq) || seq < 1) throw new RangeError("입력 순번이 올바르지 않다");
    const last = this.lastSeq.get(clientId) ?? 0;
    if (seq <= last) return { dup: true };
    if (seq > last + 1) return { gap: last + 1 };
    this.lastSeq.delete(clientId); // 다시 넣어 최근 사용 순서로 맞춘다
    this.lastSeq.set(clientId, seq);
    if (this.lastSeq.size > TERMINAL_LIMITS.maxSeqClients) this.lastSeq.delete(this.lastSeq.keys().next().value!);
    this.lastInputAt = Date.now();
    if (claim) this.setOwner(clientId, this.cols, this.rows);
    if (this.paused && this.mirrorPending <= TERMINAL_LIMITS.mirrorHardMaxChars) {
      this.noPauseUntil = Date.now() + TERMINAL_LIMITS.inputUnpauseMs;
      this.resumeMirror();
    }
    this.host.send({ op: "write", id: this.id, data });
    return { ok: true };
  }

  resize(clientId: string, cols: number, rows: number): void {
    if (!inRange(cols, TERMINAL_LIMITS.cols) || !inRange(rows, TERMINAL_LIMITS.rows)) throw new RangeError("터미널 크기가 범위를 벗어났다");
    this.setOwner(clientId, cols, rows);
  }

  /** 주인이나 크기가 바뀌면 PTY와 거울을 맞추고 모든 화면에 알린다. */
  private setOwner(clientId: string, cols: number, rows: number) {
    const sizeChanged = cols !== this.cols || rows !== this.rows;
    if (!sizeChanged && clientId === this._owner) return;
    this._owner = clientId;
    if (sizeChanged) {
      this.term.resize(cols, rows);
      this.host.send({ op: "resize", id: this.id, cols, rows });
    }
    for (const vs of [...this.viewers]) this.safeSend(vs, { t: "size", cols, rows, owner: clientId });
  }

  async stop(mode: "user" | "shutdown"): Promise<void> {
    if (this.exited) return;
    this.host.send({ op: "kill", id: this.id, mode });
    await this.exitedP;
  }

  /** 끝났음을 한 번만 처리한다 — 남은 묶음을 비우고 화면들에 알린 뒤 정리한다. */
  private finish() {
    if (this.exited) return;
    this.exited = true;
    this.flush();
    for (const vs of [...this.viewers]) {
      this.safeSend(vs, { t: "exit" });
      try {
        vs.v.close();
      } catch {
        /* 이미 닫힘 */
      }
    }
    const hadViewers = this.viewers.size > 0;
    this.viewers.clear();
    if (hadViewers) this.notifyViewers();
    this.viewerFns.length = 0;
    this.unsub();
    this.term.dispose();
    for (const fn of this.exitFns.splice(0)) fn();
    this.resolveExited();
  }
}
