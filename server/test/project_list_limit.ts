/** 작업 폴더가 아주 많아도 고정한 프로젝트가 목록에서 빠지지 않는다. 모델 호출 0. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-project-list-")));
const ROOT = path.join(TMP, "root");
process.env.AETHER_DATA_DIR = path.join(TMP, "data");
process.env.AETHER_PROJECT_ROOT = ROOT;
process.env.AETHER_ALLOWED_ROOTS = ROOT;
process.env.AETHER_AUTH_MODE = "off";
fs.mkdirSync(process.env.AETHER_DATA_DIR);

const mkdir = (name: string) => (fs.mkdirSync(path.join(ROOT, name), { recursive: true }), path.join(ROOT, name));
mkdir("pinned");
const { sessionManager } = await import("../sessions/SessionManager");
await (await import("./support/tempDb")).useTempDiary("project_list_limit");
const { addPinnedProject } = await import("../sessions/projectPins");
const { listProjects } = await import("../sessions/projectList");
const mock = await import("./support/mockProvider");
(await import("../providers/registry")).__registerProviderForTest(mock.mockEntry);

let ok = false;
try {
  addPinnedProject(path.join(ROOT, "pinned"));
  for (let i = 0; i < 100; i++) sessionManager.create({ cwd: mkdir(`p${i}`), provider: mock.MOCK_PROVIDER });
  const list = await listProjects();
  ok = list.length === 100 && list.some((p) => p.pinned);
  console.log(`  ${ok ? "✅" : "❌"} 폴더가 100개를 넘어도 고정한 프로젝트가 남는다 — ${list.length}개`);
} finally {
  for (const s of sessionManager.all()) sessionManager.delete(s.id, { purge: true });
  fs.rmSync(TMP, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
