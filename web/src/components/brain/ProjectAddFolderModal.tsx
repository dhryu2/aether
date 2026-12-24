// 모바일 프로젝트 탭의 「폴더 추가」 시트. 새 세션 창과 같은 폴더 탐색기를 재사용한다.
import { useState } from 'react'
import { Z } from '../../design/tokens'
import { api } from '../../lib/api'
import { errMsg } from '../../lib/errors'
import { useT } from '../../lib/i18n'
import { recentFolders } from '../../lib/sessionGroups'
import { actions, useStore } from '../../lib/store'
import { FolderExplorer } from '../folderPicker/FolderExplorer'
import { useFolderBrowser } from '../folderPicker/useFolderBrowser'
import { Button, ModalCard, ModalFooter, ModalHeader, ModalShell } from '../ui'

export function ProjectAddFolderModal({
  onClose,
  onAdded,
}: {
  onClose: () => void
  onAdded: (folderPath: string) => void
}) {
  const s = useStore()
  const t = useT()
  const browser = useFolderBrowser()
  const [target, setTarget] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const recents = recentFolders(s.sessions, 4)

  const submit = async () => {
    if (!target || saving) return
    setSaving(true)
    try {
      const r = await api.pinProject(target)
      actions.showNotice({ title: t('project.list.added') })
      onAdded(r.path)
    } catch (e) {
      actions.showNotice({ title: t('project.list.addFailed'), message: errMsg(e) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalShell onClose={onClose} zIndex={Z.root.newSession}>
      <ModalCard variant="sheet" maxWidth={680} data-window="project-add-folder">
        <ModalHeader
          title={t('project.list.addFolderTitle')}
          onClose={onClose}
          closeLabel={t('common.close')}
        />
        <FolderExplorer
          browser={browser}
          quick={recents}
          initialAt={recents[0] ?? ''}
          narrow={s.isNarrow}
          onTargetChange={setTarget}
        />
        <ModalFooter>
          <Button tone="primary" height={s.isNarrow ? 48 : 40} fullWidth disabled={!target || saving} busy={saving} onClick={() => void submit()}>
            {t('project.list.chooseFolder')}
          </Button>
        </ModalFooter>
      </ModalCard>
    </ModalShell>
  )
}
