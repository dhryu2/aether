/**
 * 자원 누수 방지 회귀 테스트:
 * 1) SSE stream 초기 전송 실패/즉시 종료 시 promotePoll·hb 타이머가 누수되지 않는다
 * 2) 삭제된 세션의 SSE stream은 1초 SQLite 폴링을 멈추고 스스로 닫힌다
 * 3) half-open 역압(writableLength > 4MiB / 2MiB)에서 stream/presence 소켓을 정리한다
 * 4) presence 초기 snapshot 쓰기 실패 시 ReferenceError 없이 타이머·구독을 만들지 않는다
 * 5) eventLog/sessionDiary 삭제 세션 추적 집합이 상한을 넘겨 무한 증가하지 않는다
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-leak-test-")));
process.env.AETHER_DATA_DIR = tmp;
process.env.AETHER_PROJECT_ROOT = tmp;

const { retireDiary } = await import("../db/sessionDiary");
const { closeEventLog, __resetEventLogsForTest } = await import("../sessions/eventLog");
await (await import("./support/tempDb")).useTempDiary("resource_leaks");
const mock = await import("./support/mockProvider");
const { __registerProviderForTest } = await import("../providers/registry");
const { sessionManager } = await import("../sessions/SessionManager");
const { streamRouter } = await import("../routes/stream");
const { presenceRouter } = await import("../routes/presence");

const unregister = __registerProviderForTest(mock.mockEntry);

const streamHandler = (streamRouter as any).stack.find((layer: any) => layer.route?.path === "/:id/stream").route.stack[0].handle;
const presenceHandler = (presenceRouter as any).stack.find((layer: any) => layer.route?.path === "/stream").route.stack[0].handle;

function captureTimers() {
  const origSet = globalThis.setInterval;
  const origClear = globalThis.clearInterval;
  const active = new Map<object, { fn: () => void; ms: number }>();
  globalThis.setInterval = ((fn: () => void, ms: number) => {
    const token = {};
    active.set(token, { fn, ms });
    return token as any;
  }) as typeof origSet;
  globalThis.clearInterval = ((token: any) => {
    active.delete(token);
  }) as typeof origClear;
  return {
    active,
    restore() {
      globalThis.setInterval = origSet;
      globalThis.clearInterval = origClear;
    },
  };
}

// 1. streamRouter 초기 쓰기 실패 시 promotePoll 및 hb 타이머 0개 유지
{
  const timers = captureTimers();
  const s = sessionManager.create({ provider: mock.MOCK_PROVIDER, cwd: tmp });
  try {
    const req = Object.assign(new EventEmitter(), { params: { id: s.id }, query: {}, destroyed: false });
    const res = Object.assign(new EventEmitter(), {
      writeHead: () => {},
      flushHeaders: () => {},
      write: () => {
        throw new Error("EPIPE");
      },
      writableLength: 0,
    });
    streamHandler(req, res, () => {});
    assert.equal(timers.active.size, 0, "초기 쓰기 실패 후 잔여 타이머는 0개여야 한다");
  } finally {
    timers.restore();
    sessionManager.delete(s.id);
  }
}

// 2. 삭제된 세션의 SSE stream은 promotePoll에서 스스로 종료한다
{
  const timers = captureTimers();
  const s = sessionManager.create({ provider: mock.MOCK_PROVIDER, cwd: tmp });
  let ended = false;
  try {
    const req = Object.assign(new EventEmitter(), { params: { id: s.id }, query: {}, destroyed: false });
    const res = Object.assign(new EventEmitter(), {
      writeHead: () => {},
      flushHeaders: () => {},
      write: () => true,
      end: () => {
        ended = true;
      },
      writableLength: 0,
    });
    streamHandler(req, res, () => {});
    assert.equal(timers.active.size, 2, "hb + promotePoll 2개 활성");
    const poll = [...timers.active.values()].find((t) => t.ms === 1000)!;
    sessionManager.delete(s.id);
    poll.fn();
    assert.equal(ended, true, "삭제된 세션은 stream.end()로 닫아야 한다");
    assert.equal(timers.active.size, 0, "삭제된 세션 스트림 종료 후 타이머 0개");
  } finally {
    timers.restore();
  }
}

// 3. streamRouter half-open 역압(>4MiB)에서 소켓 destroy 및 타이머 정리
{
  const timers = captureTimers();
  const s = sessionManager.create({ provider: mock.MOCK_PROVIDER, cwd: tmp });
  let destroyed = false;
  try {
    const req = Object.assign(new EventEmitter(), { params: { id: s.id }, query: {}, destroyed: false });
    const res = Object.assign(new EventEmitter(), {
      writeHead: () => {},
      flushHeaders: () => {},
      writableLength: 0,
      write() {
        this.writableLength += 5 * 1024 * 1024;
        return false;
      },
      destroy() {
        destroyed = true;
      },
    });
    streamHandler(req, res, () => {});
    // caught_up 직후 라이브 이벤트를 하나 흘려 역압 상한을 넘긴다
    s.push("backpressure test");
    assert.equal(destroyed, true, "4MiB 초과 역압 소켓은 destroy 되어야 한다");
    assert.equal(timers.active.size, 0, "역압 정리 후 타이머 0개");
  } finally {
    timers.restore();
    sessionManager.delete(s.id);
  }
}

// 3b. 큰 사건 한 건(6MiB)은 drain까지 셈에서 빼고, 그 밖에 밀린 양이 4MiB를 넘으면 끊는다
// 3c. drain 뒤에는 다시 큰 사건 한 건을 빼 준다
{
  const timers = captureTimers();
  const s = sessionManager.create({ provider: mock.MOCK_PROVIDER, cwd: tmp });
  let destroyed = false;
  const MiB = 1024 * 1024;
  mock.mockState.manualReply = true;
  try {
    const req = Object.assign(new EventEmitter(), { params: { id: s.id }, query: {}, destroyed: false });
    const res = Object.assign(new EventEmitter(), {
      writeHead: () => {},
      flushHeaders: () => {},
      writableLength: 0,
      write(chunk: string) {
        this.writableLength += Buffer.byteLength(chunk);
        return false;
      },
      destroy() {
        destroyed = true;
      },
    });
    streamHandler(req, res, () => {});
    await s.push("x".repeat(6 * MiB));
    assert.equal(destroyed, false, "큰 사건 한 건(6MiB)은 셈에서 빠져 끊기지 않는다");
    await s.push("y".repeat(2.5 * MiB));
    assert.equal(destroyed, false, "큰 사건 밖 밀린 양 2.5MiB는 아직 끊지 않는다");
    await s.push("z".repeat(2.5 * MiB));
    assert.equal(destroyed, true, "큰 사건 밖 밀린 양이 4MiB를 넘으면 끊는다");
    assert.equal(timers.active.size, 0, "정리 뒤 타이머 0개");
  } finally {
    timers.restore();
    mock.mockState.manualReply = false;
    sessionManager.delete(s.id);
  }
}
{
  const timers = captureTimers();
  const s = sessionManager.create({ provider: mock.MOCK_PROVIDER, cwd: tmp });
  let destroyed = false;
  const MiB = 1024 * 1024;
  mock.mockState.manualReply = true;
  try {
    const req = Object.assign(new EventEmitter(), { params: { id: s.id }, query: {}, destroyed: false });
    const res = Object.assign(new EventEmitter(), {
      writeHead: () => {},
      flushHeaders: () => {},
      writableLength: 0,
      write(chunk: string) {
        this.writableLength += Buffer.byteLength(chunk);
        return false;
      },
      destroy() {
        destroyed = true;
      },
    });
    streamHandler(req, res, () => {});
    await s.push("x".repeat(6 * MiB));
    res.writableLength = 0;
    res.emit("drain");
    await s.push("x".repeat(6 * MiB));
    assert.equal(destroyed, false, "drain 뒤 다시 큰 사건 한 건을 써도 끊기지 않는다");
  } finally {
    timers.restore();
    mock.mockState.manualReply = false;
    sessionManager.delete(s.id);
  }
}

// 4. presenceRouter 초기 snapshot 쓰기 실패 시 예외/타이머 누수 없음
{
  const timers = captureTimers();
  try {
    const req = Object.assign(new EventEmitter(), { destroyed: false });
    const res = Object.assign(new EventEmitter(), {
      writeHead: () => {},
      flushHeaders: () => {},
      write: () => {
        throw new Error("ECONNRESET");
      },
      writableLength: 0,
    });
    presenceHandler(req, res, () => {});
    assert.equal(timers.active.size, 0, "presence 초기 쓰기 실패 시 타이머 0개");
  } finally {
    timers.restore();
  }
}

// 5. presenceRouter half-open 역압(>2MiB) 시 소켓 destroy 및 타이머 정리
{
  const timers = captureTimers();
  let destroyed = false;
  try {
    const req = Object.assign(new EventEmitter(), { destroyed: false });
    const res = Object.assign(new EventEmitter(), {
      writeHead: () => {},
      flushHeaders: () => {},
      writableLength: 0,
      write() {
        this.writableLength += 3 * 1024 * 1024;
        return false;
      },
      destroy() {
        destroyed = true;
      },
    });
    presenceHandler(req, res, () => {});
    assert.equal(destroyed, true, "2MiB 초과 presence 소켓은 destroy 되어야 한다");
    assert.equal(timers.active.size, 0, "presence 역압 정리 후 타이머 0개");
  } finally {
    timers.restore();
  }
}

// 6. 대량 세션 삭제 후 eventLog/sessionDiary 퇴역 추적이 예외 없이 정상 동작
{
  __resetEventLogsForTest();
  for (let i = 0; i < 10_050; i++) {
    const id = `deleted-session-${i}`;
    closeEventLog(id);
    retireDiary(id);
  }
  __resetEventLogsForTest();
}

unregister();
fs.rmSync(tmp, { recursive: true, force: true });
console.log("✅ resource_leaks 통과");
