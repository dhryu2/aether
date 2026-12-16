/**
 * 프로젝트 패널 「파일」 탭의 순수 계산 시험.
 *   실행: npx tsx web/test/projectFiles.test.ts
 */
import { appendMention, codeLanguage, formatBytes, HIGHLIGHT_MAX, modifiedDirSet, modifiedFileSet } from '../src/lib/projectFiles'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}
const list = (s: Set<string>) => [...s].sort()
function gf(path: string, status: 'M' | 'A' | '?' = 'M', staged = false) {
  return { path, status, staged }
}

{
  const files = modifiedFileSet({
    staged: [gf('a/b/one.ts', 'A', true)],
    unstaged: [gf('two.ts')],
    untracked: [gf('a/new.md', '?')],
    sessionFiles: [{ path: 'two.ts', seq: 3 }, { path: 'c/three.ts', seq: 5 }],
  })
  check('modifiedFileSet 합집합·중복 제거', JSON.stringify(list(files)) === JSON.stringify(['a/b/one.ts', 'a/new.md', 'c/three.ts', 'two.ts']), list(files))
  const dirs = modifiedDirSet(files)
  check('modifiedDirSet 모든 상위 폴더', JSON.stringify(list(dirs)) === JSON.stringify(['a', 'a/b', 'c']), list(dirs))
  check('루트 파일은 폴더 집합에 안 든다', !dirs.has('') && !dirs.has('two.ts'))
  check('null이면 빈 집합', modifiedFileSet(null).size === 0 && modifiedDirSet(new Set()).size === 0)
}

{
  check('formatBytes 0', formatBytes(0) === '0 B')
  check('formatBytes 1023', formatBytes(1023) === '1023 B')
  check('formatBytes 1024', formatBytes(1024) === '1 KB', formatBytes(1024))
  check('formatBytes 소수 한 자리', formatBytes(1536) === '1.5 KB', formatBytes(1536))
  check('formatBytes 10 이상은 정수', formatBytes(20 * 1024) === '20 KB', formatBytes(20 * 1024))
  check('formatBytes MB', formatBytes(5 * 1024 * 1024) === '5 MB', formatBytes(5 * 1024 * 1024))
  check('formatBytes 잘못된 값은 빈 문자열', formatBytes(-1) === '' && formatBytes(NaN) === '')
}

{
  check('이어 붙이기: 비어 있으면 토큰만', appendMention('', '@a.ts ') === '@a.ts ')
  check('이어 붙이기: 공백뿐이어도 토큰만', appendMention('  \n', '@a.ts ') === '@a.ts ')
  check('이어 붙이기: 쓰던 글 뒤에 공백 하나', appendMention('이 파일 고쳐줘', '@a.ts ') === '이 파일 고쳐줘 @a.ts ')
  check('이어 붙이기: 끝 공백은 하나로 합친다', appendMention('고쳐줘  ', '@a.ts ') === '고쳐줘 @a.ts ')
  check('이어 붙이기: 여러 줄 글도 보존', appendMention('가\n나', '@a.ts ') === '가\n나 @a.ts ')
}

{
  check('codeLanguage 확장자', codeLanguage('src/App.TSX', 10) === 'tsx')
  check('codeLanguage 확장자 없음', codeLanguage('Makefile', 10) === '' && codeLanguage('src/.gitignore', 10) === '')
  check('codeLanguage 큰 글은 하이라이트 생략', codeLanguage('a.ts', HIGHLIGHT_MAX + 1) === '')
}

console.log(`\n${fail === 0 ? '✅' : '❌'} projectFiles: ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
