// 여러 시험이 함께 쓰는 화면 조작.
import { readFileSync } from 'node:fs'
import { expect, type Locator, type Page } from '@playwright/test'

/** start-server.sh가 만든 임시 작업 폴더. */
export function workDir(): string {
  return JSON.parse(readFileSync(new URL('./.runtime/state.json', import.meta.url), 'utf8')).workDir
}

/** 새 세션 창에서 notes 폴더를 고른다. 탐색기가 처음 여는 곳은 기기마다 달라 경로를 직접 적는다. */
export async function chooseNotes(modal: Locator) {
  await expect(modal.locator('[data-folder-browse]')).toBeEnabled()
  await modal.locator('[data-folder-browse]').click()
  await modal.getByRole('button', { name: '경로 직접 입력' }).click()
  const path = modal.locator('[data-folder-path-input]')
  await path.fill(`${workDir()}/notes`)
  await path.press('Enter')
  await expect(modal.locator('[data-folder-target]')).toHaveText(/notes$/)
  await modal.locator('[data-folder-choose]').click()
}

/** 프로젝트 묶음은 접힌 채 시작한다. 펼친 상태는 저장되므로 접혀 있을 때만 누른다. */
export async function openProject(page: Page) {
  const head = page.getByRole('button', { name: /^notes/ }).first()
  await expect(head).toBeVisible()
  if (await head.getAttribute('aria-expanded') === 'false') await head.click()
}
