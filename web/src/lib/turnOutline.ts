// 대화 내 턴 목차(Turn Outline) 생성기 — 중립 ConvoItem만 읽어 사용자 지시별 턴 요약 목록을 만든다.
import type { ConvoItem } from './store'

export type TurnOutlineItem = {
  turnNo: number
  seq: number
  ts: number
  preview: string
  fileEdits: number
  hasError: boolean
}

function summarize(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > 72 ? `${one.slice(0, 71).trimEnd()}…` : one
}

export function buildTurnOutline(items: readonly ConvoItem[] | undefined): TurnOutlineItem[] {
  if (!items || items.length === 0) return []
  const out: TurnOutlineItem[] = []
  let current: TurnOutlineItem | null = null
  for (const item of items) {
    if (item.kind === 'user_msg' || item.kind === 'local_user') {
      const text = (item.text ?? '').trim()
      current = {
        turnNo: out.length + 1,
        seq: item.seq,
        ts: item.ts,
        preview: text ? summarize(text) : '…',
        fileEdits: 0,
        hasError: false,
      }
      out.push(current)
      continue
    }
    if (!current || item.kind !== 'agent') continue
    for (const ev of item.events ?? []) {
      if (ev.type === 'tool_call' && ev.toolKind === 'file_change') {
        current.fileEdits += ev.paths?.length || 1
      } else if (ev.type === 'tool_result' && ev.isError) {
        current.hasError = true
      } else if (ev.type === 'turn_completed' && ev.status === 'failed') {
        current.hasError = true
      }
    }
  }
  return out
}
