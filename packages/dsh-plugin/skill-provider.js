import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PROJECT_SKILL_PROVIDER_NAME = 'paper-agent-project'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const LEGACY_INVOCATION_KEYS = new Map([
  ['disableModelInvocation', 'disable-model-invocation'],
  ['modelInvocable', 'disable-model-invocation'],
  ['userInvocable', 'user-invocable'],
])

/** Skills shipped by this repository, independent of the caller's workspace and DSH_HOME. */
export const DEFAULT_SKILL_ROOTS = Object.freeze([
  Object.freeze({
    dir: path.join(REPO_ROOT, 'services', 'agents', 'paper-agent', '.dsh', 'skills'),
    source: 'custom',
    rank: 300,
  }),
  Object.freeze({
    dir: path.join(REPO_ROOT, '.agents', 'skills'),
    source: 'custom',
    rank: 300,
  }),
])

function abortIfRequested(signal) {
  if (signal?.aborted) signal.throwIfAborted()
}

function warn(logger, message) {
  if (logger && typeof logger.warn === 'function') logger.warn(message)
}

function parseBoolean(data, key) {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') {
    switch (value.toLowerCase()) {
      case 'true':
      case 'yes':
      case 'on':
        return true
      case 'false':
      case 'no':
      case 'off':
        return false
      default:
        break
    }
  }
  throw new TypeError(`frontmatter field "${key}" must be a boolean`)
}

function parseInvocation(data) {
  for (const [legacy, canonical] of LEGACY_INVOCATION_KEYS) {
    if (Object.hasOwn(data, legacy)) {
      throw new Error(`frontmatter field "${legacy}" is unsupported; use "${canonical}"`)
    }
  }
  const disableModelInvocation = parseBoolean(data, 'disable-model-invocation')
  const userInvocable = parseBoolean(data, 'user-invocable')
  return {
    modelInvocable: disableModelInvocation !== true,
    userInvocable: userInvocable !== false,
  }
}

function findClosingFrontmatter(raw, start) {
  let lineStart = start
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline
    const line = raw.slice(lineStart, lineEnd).replace(/\r$/, '')
    if (line === '---') {
      return { start: lineStart, bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1 }
    }
    if (nextNewline < 0) return undefined
    lineStart = nextNewline + 1
  }
  return undefined
}

function unquoteScalar(value) {
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value)
    } catch {
      return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  return value
}

function parseBlockScalar(lines, index, indicator) {
  const folded = indicator.startsWith('>')
  const chomping = indicator.includes('-') ? 'strip' : indicator.includes('+') ? 'keep' : 'clip'
  const collected = []
  let cursor = index
  while (cursor < lines.length) {
    const line = lines[cursor]
    if (line.trim().length === 0) {
      collected.push('')
      cursor += 1
      continue
    }
    if (!/^[ \t]/.test(line)) break
    collected.push(line)
    cursor += 1
  }
  const indents = collected.filter((line) => line.trim().length > 0).map((line) => line.match(/^[ \t]*/)[0].length)
  const indent = indents.length > 0 ? Math.min(...indents) : 0
  const stripped = collected.map((line) => line.slice(indent))
  let text
  if (folded) {
    const paragraphs = []
    let current = []
    for (const line of stripped) {
      if (line.length === 0) {
        if (current.length > 0) {
          paragraphs.push(current.join(' '))
          current = []
        }
        paragraphs.push('')
      } else {
        current.push(line)
      }
    }
    if (current.length > 0) paragraphs.push(current.join(' '))
    text = paragraphs.join('\n')
  } else {
    text = stripped.join('\n')
  }
  if (chomping === 'strip') text = text.replace(/\n+$/, '')
  else if (chomping === 'clip') text = `${text.replace(/\n+$/, '')}\n`
  return { value: text, nextIndex: cursor }
}

/**
 * Parse the flat YAML frontmatter used by SKILL.md files without adding a runtime dependency.
 * Unsupported nested keys are ignored; required routing and invocation fields are validated.
 */
function parseFrontmatterData(yaml) {
  const lines = yaml.split(/\r?\n/)
  const data = {}
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim().length === 0 || /^\s/.test(line) || line.trimStart().startsWith('#')) continue
    const match = /^([A-Za-z0-9_-]+):(?:\s*(.*))?$/.exec(line)
    if (!match) continue
    const key = match[1]
    const rawValue = (match[2] ?? '').trim()
    if (/^[>|][+-]?\d*$/.test(rawValue)) {
      const block = parseBlockScalar(lines, index + 1, rawValue)
      data[key] = block.value
      index = block.nextIndex - 1
      continue
    }
    if (rawValue.length === 0) {
      data[key] = ''
      continue
    }
    data[key] = unquoteScalar(rawValue)
  }
  return data
}

export function parseSkillMarkdown(raw) {
  const input = raw.startsWith('\uFEFF') ? raw.slice(1) : raw
  const firstLineEnd = input.indexOf('\n')
  if (firstLineEnd < 0) throw new Error('missing frontmatter')
  if (input.slice(0, firstLineEnd).replace(/\r$/, '') !== '---') throw new Error('missing frontmatter')
  const start = firstLineEnd + 1
  const closing = findClosingFrontmatter(input, start)
  if (!closing) throw new Error('unterminated frontmatter')
  const data = parseFrontmatterData(input.slice(start, closing.start))
  const name = typeof data.name === 'string' && data.name.length > 0 ? data.name : undefined
  const description = typeof data.description === 'string' && data.description.length > 0 ? data.description : undefined
  if (!name || !SKILL_NAME_PATTERN.test(name)) throw new Error('invalid or missing skill name')
  if (!description) throw new Error('missing skill description')
  const whenToUse = typeof data.whenToUse === 'string' && data.whenToUse.length > 0 ? data.whenToUse : undefined
  return {
    name,
    description,
    ...(whenToUse === undefined ? {} : { whenToUse }),
    invocation: parseInvocation(data),
    content: input.slice(closing.bodyStart),
  }
}

async function readSkill(file, logger, signal) {
  abortIfRequested(signal)
  try {
    const raw = await readFile(file, { encoding: 'utf8', signal })
    return parseSkillMarkdown(raw)
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted()
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return undefined
    warn(logger, `paper-agent skills: ${file} ignored: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

async function classifyEntry(entry, directory) {
  if (entry.isDirectory()) return 'directory'
  if (entry.isFile()) return entry.name.endsWith('.md') ? 'flat' : undefined
  if (!entry.isSymbolicLink()) return undefined
  try {
    const target = await stat(path.join(directory, entry.name))
    if (target.isDirectory()) return 'directory'
    if (target.isFile() && entry.name.endsWith('.md')) return 'flat'
  } catch {
    return undefined
  }
  return undefined
}

async function discoverRoot(root, providerName, logger, signal) {
  abortIfRequested(signal)
  let entries
  try {
    entries = await readdir(root.dir, { withFileTypes: true, encoding: 'utf8' })
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return []
    warn(logger, `paper-agent skills: root ${root.dir} skipped: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }
  const candidates = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    abortIfRequested(signal)
    if (entry.name.startsWith('.')) continue
    const kind = await classifyEntry(entry, root.dir)
    if (kind === undefined) continue
    const directory = kind === 'directory' ? path.join(root.dir, entry.name) : root.dir
    const file = kind === 'directory' ? path.join(directory, 'SKILL.md') : path.join(root.dir, entry.name)
    const parsed = await readSkill(file, logger, signal)
    if (!parsed) continue
    candidates.push({
      name: parsed.name,
      description: parsed.description,
      ...(parsed.whenToUse === undefined ? {} : { whenToUse: parsed.whenToUse }),
      invocation: parsed.invocation,
      provider: providerName,
      source: root.source,
      rank: root.rank,
      locator: { file, directory },
      resourceBase: { kind: 'directory', path: directory },
      path: file,
    })
  }
  return candidates
}

/**
 * Build a DSH skill provider over explicit local roots. The host plugin mounts it in the
 * global registry layer so ordinary sessions discover project skills without copying them
 * into $DSH_HOME or changing the session workspace.
 */
export function createPaperAgentSkillProvider(options = {}) {
  const roots = options.roots ?? DEFAULT_SKILL_ROOTS
  const providerName = options.providerName ?? PROJECT_SKILL_PROVIDER_NAME
  const logger = options.logger ?? null
  return {
    name: providerName,
    async list(lookup = {}) {
      const { signal } = lookup
      const byName = new Map()
      for (const root of roots) {
        for (const candidate of await discoverRoot(root, providerName, logger, signal)) {
          const existing = byName.get(candidate.name)
          if (!existing || candidate.rank < existing.rank) byName.set(candidate.name, candidate)
        }
      }
      return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name))
    },
    async get(candidate, lookup = {}) {
      const locator = candidate?.locator
      if (!locator || typeof locator.file !== 'string') return undefined
      const parsed = await readSkill(locator.file, logger, lookup.signal)
      if (!parsed) return undefined
      return {
        name: parsed.name,
        description: parsed.description,
        ...(parsed.whenToUse === undefined ? {} : { whenToUse: parsed.whenToUse }),
        invocation: parsed.invocation,
        source: candidate.source,
        provider: providerName,
        resourceBase: candidate.resourceBase ?? { kind: 'directory', path: locator.directory },
        path: candidate.path ?? locator.file,
        content: parsed.content,
      }
    },
  }
}
