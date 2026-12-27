// 유저 메시지에 딸린 첨부 — 이미지 썸네일과 문서(PDF) 칩.
//   두 칩은 모양이 사실상 같았다(같은 여백·모서리·배경, 테두리 색과 글자 크기만 다름) → AttachChip 하나로 모았다.
import { useMemo, useState, createElement } from 'react'
import type { UserImage, UserDoc, TextAttachment } from '../../lib/types'
import { byteLength, formatBytes, kindLabel, lineCount, textIconKind } from '../../lib/attachments'
import { base64ByteLength, imageFormatLabel } from '../../lib/attachmentViewer'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n'
import { onCopyMenu } from '../contextMenuFor'
import { C, R } from '../../design/tokens'
import { ImageOff, FileText, FileSpreadsheet, FileJson, FileCode } from 'lucide-react'
import { TextAttachmentViewer } from './TextAttachmentViewer'
import { ImageLightbox, type LightboxItem } from './ImageLightbox'
import { PdfAttachmentViewer } from './PdfAttachmentViewer'

// 디스크 stub 이미지 판정 — 영속본은 base64 대신 "[Aether: … 비영속]" 마커로 치환됨(라이브만 full).
const isStubImage = (data: string) => data.startsWith('[Aether')

/** 첨부 묶음의 줄 — 오른쪽 정렬로 감싸고 넘치면 다음 줄로. */
function AttachRow({ children }: { children: React.ReactNode }) {
  return (
    <div className="self-end flex flex-wrap" style={{ maxWidth: '82%', gap: 6, justifyContent: 'flex-end' }}>
      {children}
    </div>
  )
}

/** 첨부 한 개를 나타내는 칩. 비영속(stub)이면 테두리가 점선이다. */
function AttachChip({ dashed, borderColor, fontSize, color, title, fill, onContextMenu, onClick, children }: {
  onContextMenu?: (e: React.MouseEvent<HTMLElement>) => void
  /** 있으면 칩이 button이 된다(접근성 이름은 안의 글). */
  onClick?: () => void
  dashed?: boolean
  borderColor: string
  fontSize: number
  color: string
  title?: string
  /** 남는 가로를 채우되 부모를 넘지 않게(파일명이 길 때). */
  fill?: boolean
  children: React.ReactNode
}) {
  return createElement(
    onClick ? 'button' : 'div',
    {
      className: onClick ? 'inline-flex items-center press' : 'inline-flex items-center',
      style: {
        gap: 6,
        ...(fill && { maxWidth: '100%' }),
        padding: '8px 11px',
        borderRadius: R.field,
        background: C.bg2,
        border: `1px ${dashed ? 'dashed' : 'solid'} ${borderColor}`,
        fontSize,
        color,
        ...(onClick && { cursor: 'pointer', textAlign: 'left' }),
      },
      title,
      onContextMenu,
      ...(onClick && { type: 'button', onClick }),
    },
    children,
  )
}

const IMG_STYLE = { maxHeight: 240, maxWidth: '100%', borderRadius: R.field, outline: '1px solid var(--img-edge)', outlineOffset: -1, objectFit: 'contain', display: 'block' } as const

// 누르면 크게 보는 썸네일. img는 그대로라 우클릭 브라우저 메뉴(이미지 저장)가 남는다.
function ImageThumb({ src, onOpen, onError }: { src: string; onOpen: () => void; onError: () => void }) {
  const t = useT()
  return (
    <button type="button" className="press attach-thumb" onClick={onOpen} aria-label={t('stream.attachment.zoomImage')}>
      <img src={src} loading="lazy" onError={onError} alt={t('stream.attachment.imageAlt')} style={IMG_STYLE} />
    </button>
  )
}

// 첨부 이미지 썸네일 묶음 — 새 기록은 서버에 저장된 이미지를 주소로, 옛 기록은 base64 렌더(디스크 replay stub은 비영속 플레이스홀더).
//   저장본은 쿠키 인증이라 주소만으로 뜨고, 못 읽으면 자리표시 칩이 된다. 자리표시는 크게 보기에서 빠진다.
export function Attachments({ sessionId, images }: { sessionId: string; images: UserImage[] }) {
  const t = useT()
  const [failed, setFailed] = useState<ReadonlySet<number>>(new Set())
  const [open, setOpen] = useState<number | null>(null)
  const items: (LightboxItem | null)[] = images.map((im, i) => {
    if (failed.has(i)) return null
    const format = imageFormatLabel(im.media_type)
    if ('ref' in im) return { url: api.attachmentUrl(sessionId, im.ref), format }
    if (isStubImage(im.data)) return null
    return { url: `data:${im.media_type};base64,${im.data}`, format, size: base64ByteLength(im.data) }
  })
  const viewable = items.filter((it) => it !== null)
  return (
    <AttachRow>
      {items.map((it, i) =>
        it ? (
          <ImageThumb key={i} src={it.url} onOpen={() => setOpen(viewable.indexOf(it))} onError={() => setFailed((f) => new Set(f).add(i))} />
        ) : (
          <AttachChip key={i} dashed borderColor={C.label4} fontSize={11.5} color={C.label3} title={t('stream.attachment.imageEphemeral')}>
            <ImageOff size={13} /> {t('stream.attachment.imageLabel')}
          </AttachChip>
        ),
      )}
      {open !== null && viewable[open] && <ImageLightbox items={viewable} index={open} onIndexChange={setOpen} onClose={() => setOpen(null)} />}
    </AttachRow>
  )
}

// 첨부 문서(PDF) 칩 — 라이브는 파일명, 디스크 replay(stub)는 비영속 표시. 누르면 상세 팝업.
export function DocChips({ documents }: { documents: UserDoc[] }) {
  const t = useT()
  const [open, setOpen] = useState<UserDoc | null>(null)
  const stubOf = (d: UserDoc) => 'data' in d && isStubImage(d.data)
  return (
    <AttachRow>
      {documents.map((d, i) => {
        const stub = stubOf(d)
        return (
          <AttachChip
            key={i}
            dashed={stub}
            fill
            borderColor={C.sep}
            fontSize={12}
            color={C.label2}
            title={stub ? t('stream.attachment.docEphemeral') : d.name}
            onClick={() => setOpen(d)}
            onContextMenu={onCopyMenu(d.name, t('menu.copyFileName'))}
          >
            <FileText size={14} style={{ color: C.del, flexShrink: 0 }} />
            <span className="truncate" style={{ fontWeight: 600 }}>{d.name}</span>
            <span style={{ fontSize: 11, color: C.label3, flexShrink: 0 }}>{stub ? t('stream.attachment.docLabel') : t('stream.attachment.pdf')}</span>
          </AttachChip>
        )
      })}
      {open && (
        <PdfAttachmentViewer name={open.name} data={'data' in open && !stubOf(open) ? open.data : undefined} stub={stubOf(open)} onClose={() => setOpen(null)} />
      )}
    </AttachRow>
  )
}

/** 글자 파일 종류별 아이콘 — 입력칸 미리보기와 대화창 칩이 같이 쓴다. */
export function TextFileIcon({ name, size = 14 }: { name: string; size?: number }) {
  const props = { size, style: { color: C.label2, flexShrink: 0 } }
  switch (textIconKind(name)) {
    case 'sheet': return <FileSpreadsheet {...props} />
    case 'json': return <FileJson {...props} />
    case 'code': return <FileCode {...props} />
    default: return <FileText {...props} />
  }
}

/** `CSV · 42줄 · 3.1KB` 한 줄. 확장자가 없으면 종류 칸에 '텍스트'를 쓴다. */
export function TextMeta({ name, data, style }: { name: string; data: string; style?: React.CSSProperties }) {
  const t = useT()
  const meta = useMemo(
    () => [kindLabel(name) || t('composer.attach.text'), t('stream.attachment.lines', { n: lineCount(data) }), formatBytes(byteLength(data))].join(' · '),
    [name, data, t],
  )
  return <span style={{ fontSize: 11, color: C.label3, flexShrink: 0, ...style }}>{meta}</span>
}

// 첨부 글자 파일 칩 — 누르면 내용 보기 창이 열린다. 내용은 기록에 원문으로 남아 있어 새로고침 뒤에도 열린다.
export function TextChips({ texts }: { texts: TextAttachment[] }) {
  const t = useT()
  const [open, setOpen] = useState<TextAttachment | null>(null)
  return (
    <AttachRow>
      {texts.map((f, i) => (
        <AttachChip
          key={i}
          fill
          borderColor={C.sep}
          fontSize={12}
          color={C.label2}
          title={f.name}
          onClick={() => setOpen(f)}
          onContextMenu={onCopyMenu(f.name, t('menu.copyFileName'))}
        >
          <TextFileIcon name={f.name} />
          <span className="truncate" style={{ fontWeight: 600 }}>{f.name}</span>
          <TextMeta name={f.name} data={f.data} />
        </AttachChip>
      ))}
      {open && <TextAttachmentViewer name={open.name} data={open.data} onClose={() => setOpen(null)} />}
    </AttachRow>
  )
}
