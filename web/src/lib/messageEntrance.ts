import type { StreamSeg } from './streamSegments'

export type EntranceKind = 'user' | 'bot' | 'none'

/**
 * 대화 스트림에서 "지금 열린 세션에 새로 추가된 조각"만 골라 등장 모션을 붙이는 순수 상태기계.
 *
 * - 최초 세션 열기·세션 전환·위로 스크롤해 과거 묶음 붙이기(prepend)에서는 기존 대화가 움직이지 않는다.
 * - 빈 세션에서 첫 메시지를 보내거나 기존 세션에서 새 메시지를 보내면 `local_user`(optimistic)가
 *   입력창에서 즉시 올라오고, 직후 서버 확정(`user_msg`)이 와도 같은 메시지라면 두 번 튀지 않는다.
 * - 스트리밍 중 진행 말(`live`)이 이미 올라온 뒤 같은 key의 최종 답변(`text`)으로 굳을 때도 재바운스하지 않는다.
 * - 한 번 등장 모션이 붙은 key는 같은 key가 유지되는 동안 클래스를 유지해 스트리밍 리렌더 중 애니메이션이
 *   도중에 끊기지 않게 한다.
 */
export type EntranceState = {
  sessionId: string
  /** 지금까지 본 확정(non-optimistic) 조각의 최대 seq. 이 이하의 새 key는 과거 prepend로 본다. */
  maxSeq: number
  /** 등장 모션 없이 조용히 그려야 하는 key(초기 스냅샷·과거 prepend·핸드오버 완료). */
  quietKeys: Set<string>
  /** 등장 모션 클래스를 붙여야 하는 key와 방향('user' | 'bot'). */
  entering: Map<string, 'user' | 'bot'>
  /** 이미 `live` 상태로 화면에 등장한 key — 같은 key가 `text`로 굳을 때 재바운스를 막는다. */
  seenLiveKeys: Set<string>
  /** 방금 낙관적으로 올라온 사용자 메시지의 clientMessageId(확정 echo 도착 시 1회 소비). */
  handedOverIds: Set<string>
  /** clientMessageId가 없는 낙관적 메시지의 본문별 대기 횟수(확정 echo 도착 시 1회 소비). */
  handedOverTexts: Map<string, number>
}

function recordHandover(
  seg: Extract<StreamSeg, { kind: 'user' }>,
  handedOverIds: Set<string>,
  handedOverTexts: Map<string, number>,
): void {
  if (seg.clientMessageId) {
    handedOverIds.add(seg.clientMessageId)
  } else {
    handedOverTexts.set(seg.text, (handedOverTexts.get(seg.text) ?? 0) + 1)
  }
}

function consumeHandover(
  seg: Extract<StreamSeg, { kind: 'user' }>,
  handedOverIds: Set<string>,
  handedOverTexts: Map<string, number>,
): boolean {
  if (seg.clientMessageId) {
    if (handedOverIds.has(seg.clientMessageId)) {
      handedOverIds.delete(seg.clientMessageId)
      return true
    }
    return false
  }
  const n = handedOverTexts.get(seg.text) ?? 0
  if (n > 0) {
    if (n === 1) handedOverTexts.delete(seg.text)
    else handedOverTexts.set(seg.text, n - 1)
    return true
  }
  return false
}

function kindFor(seg: StreamSeg): 'user' | 'bot' {
  return seg.kind === 'user' || seg.kind === 'choice' ? 'user' : 'bot'
}

export function createEntranceState(sessionId: string, segs: readonly StreamSeg[]): EntranceState {
  let maxSeq = -1
  const quietKeys = new Set<string>()
  const entering = new Map<string, 'user' | 'bot'>()
  const seenLiveKeys = new Set<string>()
  const handedOverIds = new Set<string>()
  const handedOverTexts = new Map<string, number>()

  for (const seg of segs) {
    if (seg.kind === 'live') seenLiveKeys.add(seg.key)
    if (seg.kind === 'user' && seg.optimistic) {
      // 빈 세션 첫 전송 시 SegmentList가 이 프레임에 처음 마운트된다.
      // local_user는 새로고침에서는 존재하지 않고 방금 전송한 말뿐이므로 즉시 올라오게 한다.
      entering.set(seg.key, 'user')
      recordHandover(seg, handedOverIds, handedOverTexts)
      continue
    }
    if (seg.seq > maxSeq) maxSeq = seg.seq
    quietKeys.add(seg.key)
  }

  return { sessionId, maxSeq, quietKeys, entering, seenLiveKeys, handedOverIds, handedOverTexts }
}

/**
 * 렌더 시점의 최신 `segs`로 상태를 전진시킨다.
 * 변경이 없으면 이전 객체 참조를 그대로 돌려주어 불필요한 state 갱신(재렌더)을 피한다.
 */
export function advanceEntranceState(
  prev: EntranceState,
  sessionId: string,
  segs: readonly StreamSeg[],
): EntranceState {
  if (prev.sessionId !== sessionId) return createEntranceState(sessionId, segs)

  let changed = false
  let maxSeq = prev.maxSeq
  let quietKeys = prev.quietKeys
  let entering = prev.entering
  let seenLiveKeys = prev.seenLiveKeys
  let handedOverIds = prev.handedOverIds
  let handedOverTexts = prev.handedOverTexts

  const ensureMutable = () => {
    if (changed) return
    changed = true
    quietKeys = new Set(prev.quietKeys)
    entering = new Map(prev.entering)
    seenLiveKeys = new Set(prev.seenLiveKeys)
    handedOverIds = new Set(prev.handedOverIds)
    handedOverTexts = new Map(prev.handedOverTexts)
  }

  for (const seg of segs) {
    if (seg.kind === 'live' && !seenLiveKeys.has(seg.key)) {
      ensureMutable()
      seenLiveKeys.add(seg.key)
    }

    // 이미 live로 올라왔던 같은 key가 최종 답변(text)으로 굳는 순간:
    // DOM이 div[data-seg="live"] → AssistantBubble로 바뀌므로 entering에 남아 있으면 재바운스한다.
    if (seg.kind === 'text' && seenLiveKeys.has(seg.key)) {
      if (entering.has(seg.key) || !quietKeys.has(seg.key)) {
        ensureMutable()
        entering.delete(seg.key)
        quietKeys.add(seg.key)
      }
      if (seg.seq > maxSeq) {
        ensureMutable()
        maxSeq = seg.seq
      }
      continue
    }

    if (quietKeys.has(seg.key) || entering.has(seg.key)) {
      if (!(seg.kind === 'user' && seg.optimistic) && seg.seq > maxSeq) {
        ensureMutable()
        maxSeq = seg.seq
      }
      continue
    }

    // 여기부터는 이 세션에서 처음 보는 key
    ensureMutable()

    if (seg.kind === 'user' && seg.optimistic) {
      entering.set(seg.key, 'user')
      recordHandover(seg, handedOverIds, handedOverTexts)
      continue
    }

    const isAppended = seg.seq > maxSeq
    if (seg.seq > maxSeq) maxSeq = seg.seq

    if (!isAppended) {
      // 위로 스크롤해서 과거 대화를 붙인 경우(prepend) → 조용히 추가
      quietKeys.add(seg.key)
      continue
    }

    if (seg.kind === 'user' && consumeHandover(seg, handedOverIds, handedOverTexts)) {
      // 방금 local_user로 이미 올라온 메시지의 서버 확정 echo → 더블 바운스 차단
      quietKeys.add(seg.key)
      continue
    }

    entering.set(seg.key, kindFor(seg))
  }

  return changed
    ? { sessionId, maxSeq, quietKeys, entering, seenLiveKeys, handedOverIds, handedOverTexts }
    : prev
}

export function entranceKindOf(state: EntranceState, seg: StreamSeg): EntranceKind {
  return state.entering.get(seg.key) ?? 'none'
}
