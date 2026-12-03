/**
 * agy ACP 실행 인자.
 *
 * 권한 모드(수동·편집 자동 수락·자동)는 세션을 연 뒤 ACP 요청으로 바꾼다. 실행 인자로 박아야 하는 것은
 * 권한 무시(full)뿐이라, full을 오갈 때만 프로세스를 다시 띄운다.
 */
import type { PermissionMode } from "../../../shared/http";

/** `agy` 뒤에 붙는 인자. 테스트가 실제 spawn 조립을 대조한다. */
export function antigravityAcpArgs(mode: PermissionMode): string[] {
  return ["acp", ...(mode === "full" ? ["--dangerously-skip-permissions"] : [])];
}

/** Aether 중립 권한 모드 → ACP `session/set_mode`의 modeId. full은 실행 인자라 여기 없다. */
export const ANTIGRAVITY_MODE_ID = { manual: "default", edits: "accept-edits", auto: "auto" } as const;
