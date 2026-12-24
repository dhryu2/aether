// W13. 권한 카드(PermissionCard) — 변이 승인의 주연. 허용/거부 전용(인자수정 폐쇄·H1).
//   바깥 면·머리·결과 줄은 질문·계획 카드와 같아서 `stream/ActionCard`가 함께 갖고 있다.
import { useRef, useState } from 'react'
import { FilePen, FilePlus, FileMinus, FileCog, Terminal } from 'lucide-react'
import type { PermissionRequest } from '../lib/types'
import { actions, useStore } from '../lib/store'
import { permissionArgs } from '../lib/format'
import { t, useT } from '../lib/i18n'
import { C } from '../design/tokens'
import { Button } from './ui'
import { ActionCard, ActionCardActions, ActionCardFooter, ActionCardHeader, ActionCardTitle } from './stream/ActionCard'
import { useDecision } from './stream/useDecision'
import { UnifiedDiff } from './UnifiedDiff'
import { useReportPermButtons } from '../lib/permButtonsVisibility'

export function titleFor(req: PermissionRequest): { title: string; Icon: typeof FilePen } {
  const k = req.mutation?.kind
  if (req.mutation?.isDelete) return { title: t('session.permission.deleteTitle'), Icon: FileMinus }
  if (k === 'write') return { title: req.mutation?.isCreate ? t('session.permission.createTitle') : t('session.permission.writeTitle'), Icon: FilePlus }
  if (k === 'edit' || k === 'multiedit') return { title: t('session.permission.editTitle'), Icon: FilePen }
  if (k === 'notebook') return { title: t('session.permission.notebookTitle'), Icon: FileCog }
  return { title: req.displayName || t('session.permission.runTitle', { tool: req.toolName }), Icon: Terminal }
}

/** 3줄 미리보기를 넘겨 접기 토글을 붙일지 판정한다(4줄 이상이거나 한 줄이 긴 경우). */
function isLongArgValue(value: string): boolean {
  return value.split('\n').length > 3 || value.length > 180
}

function PermissionArgBox({ value }: { value: string }) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const display = value === '' ? '""' : value
  const expandable = isLongArgValue(display)
  const clamped = expandable && !expanded
  return (
    <div style={{ background: C.cell2, borderRadius: 12, padding: '10px 14px', minWidth: 0 }}>
      <div
        className="font-mono"
        style={{
          fontSize: 12.5,
          color: C.label,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          lineHeight: 1.6,
          minWidth: 0,
          ...(clamped
            ? {
                display: '-webkit-box',
                WebkitLineClamp: 3,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }
            : null),
        }}
      >
        {display}
      </div>
      {expandable && (
        <button className="press"
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{
            marginTop: 6,
            padding: 0,
            border: 'none',
            background: 'transparent',
            color: C.tint,
            fontSize: 12.5,
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          {expanded ? t('session.permission.collapseValue') : t('session.permission.expandValue')}
        </button>
      )}
    </div>
  )
}

/**
 * 도구 인자 전부 — 키는 라벨, 값은 본문. 긴 값은 기본 3줄까지 미리 보여 주고 펼치기로 전체를 연다.
 * 어느 provider의 인자든 키를 해석하지 않고 그대로 그린다.
 */
function PermissionArgs({ input }: { input: Record<string, unknown> | undefined }) {
  const args = permissionArgs(input)
  if (!args.length) return null
  return (
    <div className="flex flex-col" style={{ gap: 10, minWidth: 0 }}>
      {args.map((a) => (
        <div key={a.key} style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12, color: C.label2, marginBottom: 4, overflowWrap: 'anywhere' }}>{a.key}</div>
          <PermissionArgBox value={a.value} />
        </div>
      ))}
    </div>
  )
}

/** 승인이 필요한 작업 요약과 사유 — 최대 2줄로 상단에 표시한다. */
function PermissionSummary({ req }: { req: PermissionRequest }) {
  const t = useT()
  const desc = req.description?.trim() || ''
  const reason = req.decisionReason?.trim() || ''
  const blocked = req.blockedPath?.trim() || ''
  const showReason = !!reason && reason !== desc
  if (!desc && !showReason && !blocked) return null
  return (
    <div className="flex flex-col" style={{ gap: 6, minWidth: 0 }}>
      {desc && (
        <div
          style={{
            fontSize: 13.5,
            color: C.label,
            lineHeight: 1.5,
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
            overflowWrap: 'anywhere',
          }}
        >
          {desc}
        </div>
      )}
      {showReason && (
        <div
          style={{
            fontSize: 12.5,
            color: C.attn,
            background: C.attnSoft,
            borderRadius: 8,
            padding: '5px 10px',
            lineHeight: 1.45,
            alignSelf: 'flex-start',
            maxWidth: '100%',
            overflowWrap: 'anywhere',
          }}
        >
          {reason}
        </div>
      )}
      {blocked && (
        <div className="font-mono" style={{ fontSize: 12, color: C.label2, overflowWrap: 'anywhere' }}>
          {t('session.permission.blockedPath', { path: blocked })}
        </div>
      )}
    </div>
  )
}

export function PermissionCard({ req, resolved }: { req: PermissionRequest; resolved?: 'allow' | 'deny' }) {
  const t = useT()
  const narrow = useStore().isNarrow // 모바일: 버튼을 풀폭 2분할(거부 flex1 / 승인 flex1.4, h46)
  const { title, Icon } = titleFor(req)
  const m = req.mutation
  const add = m?.additions
  const del = m?.deletions
  const pending = !resolved
  const { btn } = useDecision<'allow' | 'deny'>()
  // 비밀 경로는 어댑터 표시본에 내용이 남아 있어도 인자를 그리지 않는다.
  const showArgs = !m?.redacted
  // 버튼 줄이 화면에 보이면 입력창 위 승인 줄을 숨긴다 — 같은 버튼이 두 벌 보이지 않게.
  const buttonsRef = useRef<HTMLDivElement>(null)
  useReportPermButtons(req.id, buttonsRef, pending)

  return (
    <ActionCard pending={pending} result={resolved === 'deny' ? 'deny' : 'allow'}>
      <ActionCardHeader pending={pending} icon={<Icon size={16} />}>
        <ActionCardTitle title={title} titleMaxLines={2} sub={m?.path ?? req.toolName} subMono subTitle={m?.path} subWrap />
        {/* 늘어난·줄어든 줄 수 — 상자 없이 색 글자만(시안 A). */}
        {((add ?? 0) > 0 || (del ?? 0) > 0) && (
          <div className="flex items-center font-mono tabular-nums" style={{ gap: 6, fontSize: 12, flexShrink: 0, alignSelf: 'flex-start', marginTop: 3 }}>
            {add != null && add > 0 && <span style={{ color: C.ok }}>+{add}</span>}
            {del != null && del > 0 && <span style={{ color: C.del }}>-{del}</span>}
          </div>
        )}
      </ActionCardHeader>

      <PermissionSummary req={req} />

      {/* 본문: 변경 미리보기가 있으면 diff와 접힌 전체 인자, 없으면 인자 전부를 3줄 미리보기로 보여 준다. */}
      {m ? (
        <>
          <UnifiedDiff m={m} />
          {showArgs && Object.keys(req.input ?? {}).length > 0 && (
            <details style={{ fontSize: 13, color: C.label2, minWidth: 0 }}>
              <summary style={{ minHeight: 44, display: 'flex', alignItems: 'center', cursor: 'pointer', color: C.tint }}>{t('session.permission.allArgs')}</summary>
              <PermissionArgs input={req.input} />
            </details>
          )}
        </>
      ) : (
        <PermissionArgs input={req.input} />
      )}

      {/* 버튼 줄 / 결과 줄 */}
      {pending ? (
        <ActionCardActions narrow={narrow} divRef={buttonsRef}>
          <Button
            tone="gray"
            {...btn('deny', () => actions.resolvePermission(req.id, 'deny'))}
            height={narrow ? 46 : 44}
            paddingX={narrow ? 0 : 22}
            fontSize={15}
            style={narrow ? { flex: 1 } : undefined}
          >
            {t('session.permission.deny')}
          </Button>
          <Button
            tone="primary"
            {...btn('allow', () => actions.resolvePermission(req.id, 'allow'))}
            height={narrow ? 46 : 44}
            paddingX={narrow ? 0 : 22}
            fontSize={15}
            style={narrow ? { flex: 1.4 } : undefined}
          >
            {t('session.permission.allow')}
          </Button>
        </ActionCardActions>
      ) : resolved === 'allow' ? (
        <ActionCardFooter color={C.ok}>{t('session.permission.allowedStatus')}</ActionCardFooter>
      ) : (
        <ActionCardFooter color={C.del}>{t('session.permission.deniedStatus')}</ActionCardFooter>
      )}
    </ActionCard>
  )
}
