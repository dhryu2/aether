/**
 * DB 용량 표시와 수동 정리 시험(GET /api/system/db-stats, POST /api/system/db-vacuum).
 * 데이터 폴더를 임시로 덮어써 운영 DB를 열지 않는다. 정적 import는 환경 설정보다 먼저 실행되므로 동적 import를 쓴다.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.AETHER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-vacuum-'));
process.env.AETHER_AUTH_MODE = 'off'; // 셸에서 물려받은 password 모드면 재확인을 요구한다
delete process.env.AETHER_DB_PATH;
delete process.env.AETHER_BACKUP_DIR;

const { default: express } = await import('express');
const { config } = await import('../config');
const { configureDatabase, database, databaseStats, vacuumDatabase, transaction, closeDatabases } = await import('../db/sqlite');
const { createBackup, BackupBusyError } = await import('../db/backups');
const { systemRouter } = await import('../routes/system');

assert.ok(config.dbPath.startsWith(os.tmpdir()) && config.backupDir.startsWith(os.tmpdir()), '운영 경로가 아니다');
configureDatabase({ path: config.dbPath });

const app = express();
app.use('/api/system', systemRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(r => server.on('listening', r));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/system`;

/** 큰 행을 잔뜩 넣고 앞쪽을 지워 빈 페이지를 만든다. 남는 행은 10개다. */
let seqNo = 0;
function fillAndDelete(): void {
  const db = database();
  const insert = db.prepare("INSERT INTO session_event (session_id, seq, ts, kind, byte_offset, byte_length, line_text) VALUES ('s1', ?, 0, 'x', ?, 1, ?)");
  transaction(db, () => {
    for (let i = 0; i < 2000; i++) { seqNo++; insert.run(seqNo, seqNo, 'x'.repeat(2000)); }
  });
  db.prepare('DELETE FROM session_event WHERE seq <= ?').run(seqNo - 10);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
}
const rows = () => (database().prepare('SELECT count(*) AS n FROM session_event').get() as { n: number }).n;

try {
  // 1. 지운 뒤 빈 공간이 보이고, 정리하면 파일이 줄고 남은 행은 그대로다
  fillAndDelete();
  const before = databaseStats();
  assert.ok(before.freelistBytes > 0, '빈 페이지가 있다');
  assert.ok(before.totalBytes >= before.freelistBytes && before.dbBytes > 0);
  const out = vacuumDatabase();
  assert.equal(out.beforeBytes, before.dbBytes);
  assert.ok(out.afterBytes < out.beforeBytes, `파일이 줄어든다 ${out.beforeBytes} → ${out.afterBytes}`);
  const after = databaseStats();
  assert.equal(after.dbBytes, out.afterBytes);
  assert.equal(after.freelistBytes, 0);
  assert.equal(after.walBytes, 0);
  assert.equal(rows(), 10);
  if (process.platform !== 'win32') assert.equal(fs.statSync(config.dbPath).mode & 0o777, 0o600, '파일 권한 유지');

  // 2. 백업 중에는 정리하지 않는다
  const job = createBackup(database(), { dir: config.backupDir, kind: 'manual' });
  assert.throws(() => vacuumDatabase(), BackupBusyError);
  const busy = createBackup(database(), { dir: config.backupDir, kind: 'manual' });
  await assert.rejects(busy, BackupBusyError);
  await job;

  // 3. 라우트
  fillAndDelete();
  const stats = await (await fetch(`${url}/db-stats`)).json();
  assert.ok(stats.freelistBytes > 0);
  const res = await fetch(`${url}/db-vacuum`, { method: 'POST' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.afterBytes < body.beforeBytes);
  assert.equal(body.stats.freelistBytes, 0);
  const running = createBackup(database(), { dir: config.backupDir, kind: 'manual' });
  // 백업이 끝나기 전에 요청이 닿도록 부피를 만들 필요 없이, 라우터를 같은 틱에 직접 부른다.
  const layer = (systemRouter as any).stack.find((l: any) => l.route?.path === '/db-vacuum');
  let status = 0;
  layer.route.stack.at(-1).handle({}, { status(n: number) { status = n; return this; }, json() {} });
  assert.equal(status, 409);
  await running;

  console.log('✅ db_vacuum');
} finally {
  server.close();
  closeDatabases();
}
