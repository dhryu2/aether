import assert from 'node:assert/strict'
import { MAX_CACHED_CONVOS, pickEvictableConvos, removeOrder, touchOrder } from '../src/lib/convoEviction'

// 1. 상한 이하에서는 아무것도 비우지 않는다
{
  const order: string[] = []
  for (let i = 1; i <= MAX_CACHED_CONVOS; i++) touchOrder(order, `s${i}`)
  assert.deepEqual(pickEvictableConvos(order, new Set(['s1'])), [])
}

// 2. 상한을 넘으면 가장 오래된 비보호 세션부터 비운다
{
  const order: string[] = []
  for (let i = 1; i <= 15; i++) touchOrder(order, `s${i}`)
  // s1은 다시 방문해 최신으로 이동
  touchOrder(order, 's1')
  const evict = pickEvictableConvos(order, new Set(['s15', 's14']), 12)
  assert.deepEqual(evict, ['s2', 's3', 's4'])
}

// 3. 보호 대상(보이는 칸·전송 중·미결 카드)은 오래돼도 비우지 않고 다음 비보호 세션을 고른다
{
  const order = ['s1', 's2', 's3', 's4', 's5']
  const evict = pickEvictableConvos(order, new Set(['s1', 's3']), 3)
  assert.deepEqual(evict, ['s2', 's4'])
}

// 4. 모든 세션이 보호 대상이면 아무것도 비우지 않는다
{
  const order = ['s1', 's2', 's3', 's4']
  assert.deepEqual(pickEvictableConvos(order, new Set(order), 2), [])
}

// 5. removeOrder는 삭제된 세션을 목록에서 제거한다
{
  const order = ['s1', 's2', 's3']
  removeOrder(order, 's2')
  assert.deepEqual(order, ['s1', 's3'])
}

console.log('✅ web:convoEviction 통과')
