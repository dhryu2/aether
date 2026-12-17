/**
 * 열린 스트림(SSE·터미널) 등록부. 로그인 토큰이 폐기되면 그 토큰으로 열린 스트림을 심장박동을 기다리지 않고 바로 닫는다.
 * 심장박동마다의 폐기 확인(middleware/auth.ts endIfRevoked)은 2차 안전망으로 남는다.
 */
import { reportError } from "../observability/report";

type Entry = { tokenId: string | undefined; close: () => void };
const open = new Set<Entry>();

/** 스트림을 등록하고 해제 함수를 돌려준다. 스트림의 cleanup에서 반드시 해제를 부른다. */
export function registerLiveStream(tokenId: string | undefined, close: () => void): () => void {
  const entry: Entry = { tokenId, close };
  open.add(entry);
  return () => void open.delete(entry);
}

function closeWhere(match: (e: Entry) => boolean): void {
  for (const e of [...open]) {
    if (!match(e)) continue;
    open.delete(e);
    try {
      e.close();
    } catch (error) {
      void reportError(error, { component: "auth", operation: "auth.stream.close" });
    }
  }
}

/** 토큰 하나로 열린 스트림을 모두 닫는다. */
export function closeLiveStreamsFor(tokenId: string): void {
  closeWhere((e) => e.tokenId === tokenId);
}

/** 로그인 토큰으로 열린 스트림을 모두 닫는다(전체 로그아웃·비밀번호 변경). 토큰 없는 off·tailscale 스트림은 자격 폐기와 무관해 두고, 토큰을 못 읽은 스트림은 심장박동 검사가 맡는다. */
export function closeAllLiveStreams(): void {
  closeWhere((e) => e.tokenId !== undefined);
}

/** 시험용: 지금 등록된 스트림 수. */
export function liveStreamCount(): number {
  return open.size;
}
