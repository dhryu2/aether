// 첨부한 글자 파일의 내용 보기 창(읽기 전용). 대화창 칩과 입력칸 미리보기 칩이 같이 쓴다.
//   창이 말풍선 안의 transform에 갇혀 위치가 틀어지지 않게 문서 맨 위에 그린다.
import { createPortal } from 'react-dom'
import { useT } from '../../lib/i18n'
import { highlightLanguage } from '../../lib/attachments'
import { C, Z } from '../../design/tokens'
import { ModalCard, ModalHeader, ModalShell } from '../ui'
import { CodeBlock } from '../Markdown'
import { TextMeta } from './Attachments'

export function TextAttachmentViewer({ name, data, onClose }: { name: string; data: string; onClose: () => void }) {
  const t = useT()
  return createPortal(
    <ModalShell onClose={onClose} zIndex={Z.root.fileViewer}>
      <ModalCard variant="sheet" maxWidth={880} data-window="text-attachment-viewer">
        <ModalHeader title={name} onClose={onClose} closeLabel={t('common.close')} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
          <TextMeta name={name} data={data} style={{ fontSize: 12, color: C.label2 }} />
          <CodeBlock language={highlightLanguage(name, data)} code={data} index={0} />
        </div>
      </ModalCard>
    </ModalShell>,
    document.body,
  )
}
