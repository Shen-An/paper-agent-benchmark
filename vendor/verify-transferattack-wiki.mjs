import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const lock = JSON.parse(readFileSync(new URL('./transferattack-wiki.lock.json', import.meta.url), 'utf8'))
const checkout = resolve(projectRoot, lock.checkoutPath ?? 'vendor/transferattack-wiki')
const localRepository = process.argv[2]

function git(directory, ...args) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim()
}

function verify(directory) {
  const revision = git(directory, 'rev-parse', '--verify', 'HEAD')
  const origin = git(directory, 'remote', 'get-url', 'origin')
  if (revision !== lock.commit || origin !== lock.upstream) {
    throw new Error(`请检查 ${directory} 的 origin 和提交。来源及目标提交见 vendor/transferattack-wiki.lock.json。`)
  }
  if (git(directory, 'status', '--porcelain', '--untracked-files=all', '--', lock.contentRoot)) {
    throw new Error(`本机论文语料存在未提交的改动，请在独立检出中保留这些改动。`)
  }
  const content = resolve(directory, lock.contentRoot)
  for (const entry of ['index.md', 'schema/catalog.yaml']) {
    if (!statSync(resolve(content, entry)).isFile()) {
      throw new Error(`缺少 OKF 语料文件 ${entry}。`)
    }
  }
}

if (!existsSync(resolve(checkout, '.git'))) {
  git(projectRoot, 'submodule', 'update', '--init', '--', relative(projectRoot, checkout))
}

if (localRepository) {
  const revision = git(checkout, 'rev-parse', '--verify', 'HEAD')
  if (revision !== lock.commit) {
    git(checkout, 'fetch', '--quiet', '--', resolve(localRepository), lock.commit)
    git(checkout, 'switch', '--quiet', '--detach', 'FETCH_HEAD')
  }
}

verify(checkout)
console.log(`${lock.corpusId}@${lock.commit}\n${resolve(checkout, lock.contentRoot)}`)
