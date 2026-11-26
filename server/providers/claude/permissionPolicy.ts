/**
 * Claude 세션의 실효 승인 정책 요약 (Phase 8d-3 ⑥ⓕ · D3).
 *
 * 세션은 `settingSources: ["user","project","local"]`로 스폰된다(2026-07-23 결정 — 터미널 claude와 같은
 * 범위). 그래서 사용자가 설정 파일의 `permissions.allow`에 등록한 패턴은 **폰 승인 카드 없이** 실행되고,
 * 등록되지 않은 변이만 카드로 막힌다. 이건 의도된 동작이고 여기서 바꾸지 않는다.
 *
 * 문제는 그 사실이 화면에 안 보였다는 것이다. 이 모듈은 "몇 개의 규칙이 어느 범위에서 왔는가"와 "기본
 * 동작 자체가 승인을 건너뛰게 설정돼 있는가"만 돌려준다. 허용 패턴 원문은 돌려주지 않는다 — 화면에
 * 목록을 늘어놓는 것은 이번 범위가 아니다.
 *
 * SDK의 `resolveSettings()`와 `filterEscalatingDefaultMode()`를 직접 쓰는 이유는, 설정 병합·범위 우선순위·
 * project 범위의 escalating mode 무시 규칙을 Aether가 흉내 내면 실제 CLI와 갈라지기 때문이다.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { ResolvedSettingSource } from "@anthropic-ai/claude-agent-sdk";
import type { PermissionPolicy, PermissionPolicyScope } from "../types";
import { loadClaudeSdk } from "./sdk";

const ESCALATING_MODES = new Set(["bypassPermissions", "acceptEdits", "auto"]);
const DISPLAY_SCOPES = new Set<ResolvedSettingSource>(["user", "project", "local"]);

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && !!v.trim())
    : [];
}

function hasEntries(value: unknown): boolean {
  return !!value && typeof value === "object" && Object.keys(value).length > 0;
}

/** 정의 파일 앞에서 읽는 양과 훑는 파일 수 상한. 넘으면 다 못 본 것이므로 "모름"으로 답한다. */
const FRONTMATTER_BYTES = 8192;
const MAX_DEFINITION_FILES = 200;
/** 카드 앞에서 권한을 바꾸거나 도구를 미리 허용할 수 있는 frontmatter 키. */
const RISKY_FRONTMATTER = /^(permissionMode|hooks|mcpServers|allowed-tools)\s*:/m;

/** 폴더 아래 `.md` 파일(only가 있으면 그 이름만)을 모은다. 링크나 일반 파일·폴더가 아닌 항목을 만나면 null이다(따라가지도 열지도 않는다). 폴더를 못 읽으면(없는 경우 제외) null. */
async function collectDefinitions(dir: string, recursive: boolean, only?: string): Promise<string[] | null> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    return (e as { code?: string }).code === "ENOENT" ? [] : null;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    // 링크나 일반 파일·폴더가 아닌 항목은 따라가지도 열지도 않고 "모름"으로 답한다.
    if (!entry.isDirectory() && !entry.isFile()) return null;
    if (entry.isDirectory() && recursive) {
      const sub = await collectDefinitions(full, recursive, only);
      if (!sub) return null;
      files.push(...sub);
    } else if (entry.name.endsWith(".md") && (!only || entry.name === only)) files.push(full);
    if (files.length > MAX_DEFINITION_FILES) return null;
  }
  return files;
}

/** 스킬은 `skills/<이름>/SKILL.md` 한 단계만 본다. 폴더를 못 읽거나 링크 등이 있으면 [null]. */
async function collectSkills(dir: string): Promise<Array<string[] | null>> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    return [(e as { code?: string }).code === "ENOENT" ? [] : null];
  }
  const groups: Array<string[] | null> = [];
  for (const entry of entries) {
    if (entry.isDirectory()) groups.push(await collectDefinitions(path.join(dir, entry.name), false, "SKILL.md"));
    else if (!entry.isFile()) return [null];
    if (groups.length > MAX_DEFINITION_FILES) return [null];
  }
  return groups;
}

/**
 * 저장소 정의(하위 에이전트, 명령, 스킬)의 frontmatter에 권한을 바꾸거나 도구를 미리 허용하는 키가 있나.
 * 폴더를 다 못 읽었거나 파일이 너무 많으면 있다고 본다(모름 쪽으로 틀린다).
 * shortcut: frontmatter를 YAML로 해석하지 않고 키 이름만 본다. 오탐은 "모름"이라 안전하다.
 */
async function projectDefinitionsAreRisky(cwd: string): Promise<boolean> {
  const base = path.join(cwd, ".claude");
  const groups = [
    await collectDefinitions(path.join(base, "agents"), false),
    await collectDefinitions(path.join(base, "commands"), true),
    ...(await collectSkills(path.join(base, "skills"))),
  ];
  if (groups.some((g) => g === null)) return true;
  const files = groups.flat() as string[];
  if (files.length > MAX_DEFINITION_FILES) return true;
  for (const file of files) {
    try {
      // 일반 파일만 연다. FIFO를 열면 쓰는 쪽이 올 때까지 멈춘다.
      if (!(await fs.lstat(file)).isFile()) return true;
      const fh = await fs.open(file, "r");
      try {
        const buf = Buffer.alloc(FRONTMATTER_BYTES);
        const { bytesRead } = await fh.read(buf, 0, FRONTMATTER_BYTES, 0);
        const m = /^---\r?\n([\s\S]*?)(?:\r?\n---|$)/.exec(buf.toString("utf8", 0, bytesRead));
        if (m && RISKY_FRONTMATTER.test(m[1])) return true;
      } finally {
        await fh.close();
      }
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * 이 작업 폴더에서 실제로 적용되는 승인 정책 요약.
 *
 * `effective.permissions.allow`가 실제 병합 결과이므로 규칙 수는 그 배열을 센다. 출처 표시는 그 실효
 * 규칙을 하나라도 제공하거나, 최종 escalating mode를 제공한 user/project/local 범위만 포함한다.
 * managed/flag는 현재 세션 시작 옵션이 자동승인 값을 넣지 않으며 UI 범위 어휘에도 없으므로 제외한다.
 */
export async function claudePermissionPolicy(cwd: string, skipPermissions: boolean): Promise<PermissionPolicy> {
  const { resolveSettings, filterEscalatingDefaultMode } = await loadClaudeSdk();
  const resolved = await resolveSettings({
    cwd,
    settingSources: ["user", "project", "local"],
  });
  const effective = filterEscalatingDefaultMode(resolved);
  const effectiveRules = stringsOf(effective.permissions?.allow);
  const ruleSet = new Set(effectiveRules);
  const mode = effective.permissions?.defaultMode;
  const autoApproveMode = typeof mode === "string" && ESCALATING_MODES.has(mode) ? mode : undefined;

  const sources: PermissionPolicyScope[] = [];
  for (const source of resolved.sources) {
    if (!DISPLAY_SCOPES.has(source.source)) continue;
    const scope = source.source as PermissionPolicyScope;
    const permissions = source.settings.permissions;
    const contributesRule = stringsOf(permissions?.allow).some((rule) => ruleSet.has(rule));
    const contributesMode = !!autoApproveMode && permissions?.defaultMode === autoApproveMode;
    if ((contributesRule || contributesMode) && !sources.includes(scope)) sources.push(scope);
  }

  // 셀 수 없는 경로가 있으면 규칙 수만으로 "승인이 어디서 생략되는가"를 말할 수 없다. 훅은 카드 앞에서 도구를
  //   허용할 수 있고, 저장소가 켜는 플러그인과 저장소 정의의 권한 줄도 마찬가지다. 그래서 "모름"으로 답한다.
  let incomplete = hasEntries(effective.hooks);
  const markSource = (scope: PermissionPolicyScope) => {
    incomplete = true;
    if (!sources.includes(scope)) sources.push(scope);
  };
  for (const source of resolved.sources) {
    if (!DISPLAY_SCOPES.has(source.source)) continue;
    const scope = source.source as PermissionPolicyScope;
    if (hasEntries(source.settings.hooks)) markSource(scope);
    if (scope === "user") continue;
    const plugins = source.settings.enabledPlugins;
    if (hasEntries(source.settings.extraKnownMarketplaces) || (plugins && Object.values(plugins).some((v) => v === true))) markSource(scope);
  }
  if (await projectDefinitionsAreRisky(cwd)) markSource("project");

  // `bypassPermissions`는 세션 생성 시 켠 전면 우회와 실질이 같다 — 더 센 표시로 합친다.
  const bypassAll = skipPermissions || autoApproveMode === "bypassPermissions";
  return {
    bypassAll,
    autoApproveRules: effectiveRules.length,
    ...(incomplete ? { autoApproveMode: "unknown" } : autoApproveMode ? { autoApproveMode } : {}),
    sources,
  };
}
