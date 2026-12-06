/**
 * 다중 세션 동시 파일 수정 충돌 감지 단위 테스트.
 * 실행: tsx server/test/file_conflicts.ts
 */
import assert from "node:assert/strict";
import { detectFileConflicts } from "../sessions/fileConflicts";

let pass = 0;
function test(name: string, fn: () => void) {
  fn();
  pass++;
  console.log(`  ✅ ${name}`);
}

test("같은 폴더의 두 세션이 같은 파일을 고치면 충돌로 감지한다", () => {
  const conflicts = detectFileConflicts([
    {
      id: "s1",
      title: "세션 A",
      provider: "claude",
      cwd: "/repo/alpha",
      attention: "running",
      lastActivityAt: 2000,
      changedFiles: [{ path: "/repo/alpha/src/app.ts", seq: 10 }],
    },
    {
      id: "s2",
      title: "세션 B",
      provider: "codex",
      cwd: "/repo/alpha",
      attention: "waiting",
      lastActivityAt: 3000,
      changedFiles: [{ path: "src/app.ts", seq: 22 }],
    },
  ]);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].path, "src/app.ts");
  assert.deepEqual(
    conflicts[0].sessions.map((s) => s.id),
    ["s2", "s1"],
  );
});

test("서로 다른 폴더(예: 격리 복사본)는 같은 상대 경로라도 충돌하지 않는다", () => {
  const conflicts = detectFileConflicts([
    {
      id: "s1",
      title: "원본",
      provider: "claude",
      cwd: "/repo/alpha",
      lastActivityAt: 1000,
      changedFiles: [{ path: "src/app.ts", seq: 5 }],
    },
    {
      id: "s2",
      title: "복사본",
      provider: "grok",
      cwd: "/tmp/worktree-alpha",
      lastActivityAt: 2000,
      changedFiles: [{ path: "src/app.ts", seq: 6 }],
    },
  ]);
  assert.equal(conflicts.length, 0);
});

test("세션 하나가 같은 파일을 여러 번 고쳐도 충돌로 오판하지 않는다", () => {
  const conflicts = detectFileConflicts([
    {
      id: "s1",
      title: "단독",
      provider: "antigravity",
      cwd: "/repo/alpha",
      lastActivityAt: 1000,
      changedFiles: [
        { path: "src/index.ts", seq: 3 },
        { path: "src/index.ts", seq: 8 },
      ],
    },
  ]);
  assert.equal(conflicts.length, 0);
});

console.log(`✅ file_conflicts: ${pass}/${pass} 통과`);
