import { createHash } from 'node:crypto'
import { relative, sep } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { docsSearchConfig } from "~/docs-search.config.ts"
import type { DocsChunk } from './types'
import { normalizePagePath, normalizeTechnicalIdentifier, slugifyHeading } from './text'

interface MarkdownDocument {
  absolutePath: string
  contentRoot: string
  source: string
}

interface Section {
  heading: string
  headingPath: string[]
  body: string
}

export interface TechnicalMetadata {
  aliases: string[]
  rawIdentifiers: string[]
  normalizedIdentifiers: string[]
  commands: string[]
  codeLanguages: string[]
}

function unique(values: string[]): string[] {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))]
}

function collectObjectKeys(value: unknown, output: string[]): void {
  if (Array.isArray(value)) {
    value.forEach(entry => collectObjectKeys(entry, output))
    return
  }
  if (!value || typeof value !== 'object') return

  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    output.push(key)
    collectObjectKeys(child, output)
  }
}

function extractAliases(markdown: string): string[] {
  const aliases: string[] = []
  const lines = markdown.split(/\r?\n/)
  let readingAliasList = false

  for (const line of lines) {
    const label = line.match(/^\s*(?:\*\*)?Aliases?(?:\*\*)?\s*:\s*(.*)$/i)
    if (label) {
      readingAliasList = true
      aliases.push(...(label[1]?.match(/`([^`]+)`/g) ?? []).map(value => value.slice(1, -1)))
      if (label[1] && !label[1].includes('`')) aliases.push(...label[1].split(/\s*,\s*/))
      continue
    }

    if (readingAliasList) {
      const item = line.match(/^\s*[-*]\s+`?([^`]+?)`?\s*$/)
      if (item?.[1]) aliases.push(item[1])
      else if (line.trim()) readingAliasList = false
    }
  }

  // Docus commonly represents aliases as tabs containing alternative property
  // spellings. Preserve those declared values as strong metadata.
  for (const match of markdown.matchAll(/<TabItem\b[^>]*\b(?:value|label)=["']([^"']+)["']/gi)) {
    if (match[1]) aliases.push(match[1].replace(/\s*\(Alias\)\s*$/i, ''))
  }

  return unique(aliases)
}

export function extractTechnicalMetadata(markdown: string, heading = ''): TechnicalMetadata {
  const identifiers: string[] = []
  const commands: string[] = []
  const codeLanguages: string[] = []
  const aliases = extractAliases(markdown)

  for (const match of markdown.matchAll(/`([^`\n]+)`/g)) {
    const value = match[1]?.trim()
    if (value && value.length <= 120) {
      identifiers.push(value)
      if (value.startsWith('/')) commands.push(value)
    }
  }

  for (const match of markdown.matchAll(/(?:^|[ \t])(\/[\p{L}\p{N}_:-]+(?:[ \t]+(?:<[^>]+>|\[[^\]]+\]|--?[\w-]+|[\w:.-]+))*)/gmu)) {
    if (match[1]) commands.push(match[1].trim())
  }

  for (const match of markdown.matchAll(/(?:^|\s)((?:--?[a-z][\w-]*|[\w.-]+\/[\w./-]+))/gim)) {
    if (match[1]) identifiers.push(match[1])
  }

  for (const match of markdown.matchAll(/(?:class|interface|enum|record|fun|function)\s+([A-Za-z_$][\w$]*)|\b([A-Za-z_$][\w$]*)\s*\([^\n)]*\)\s*(?:[:{=>]|$)/gm)) {
    const value = match[1] ?? match[2]
    if (value) identifiers.push(value)
  }

  for (const fence of markdown.matchAll(/^\s*(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)^\s*\1\s*$/gm)) {
    const language = (fence[2] ?? '').trim().split(/\s+/)[0]?.toLocaleLowerCase('en-US') ?? ''
    const code = fence[3] ?? ''
    if (language) codeLanguages.push(language)

    if (['yaml', 'yml', 'json'].includes(language)) {
      try {
        const parsed = language === 'json' ? JSON.parse(code) : parseYaml(code)
        collectObjectKeys(parsed, identifiers)
      }
      catch {
        // Templated documentation examples may not parse; the conservative
        // line-level fallback below still extracts configuration keys.
      }
    }

    if (['yaml', 'yml', 'json', 'json5', 'toml', 'ini', 'properties', ''].includes(language)) {
      for (const line of code.split(/\r?\n/)) {
        const key = line.match(/^\s*["']?([A-Za-z_][\w.-]*)["']?\s*(?::|=)/)?.[1]
        if (key) identifiers.push(key)
      }
    }

    for (const line of code.split(/\r?\n/)) {
      const command = line.trim().match(/^(\/[\w:-]+(?:\s+.*)?)$/)?.[1]
      if (command) commands.push(command)
    }
  }

  if (heading) identifiers.push(heading)
  identifiers.push(...aliases, ...commands)
  const rawIdentifiers = unique(identifiers)
  return {
    aliases,
    rawIdentifiers,
    normalizedIdentifiers: unique(rawIdentifiers.map(normalizeTechnicalIdentifier)),
    commands: unique(commands),
    codeLanguages: unique(codeLanguages),
  }
}

function extractFrontmatter(source: string): { attributes: Record<string, unknown>, markdown: string } {
  const match = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/)
  if (!match) return { attributes: {}, markdown: source }

  const attributes = parseYaml(match[1] ?? '')
  return {
    attributes: attributes && typeof attributes === 'object' ? attributes as Record<string, unknown> : {},
    markdown: source.slice(match[0].length),
  }
}

function cleanHeading(value: string): string {
  return value
    .replace(/\s+#+\s*$/, '')
    .replace(/<[^>]+>/g, '')
    .replace(/[`*_~]/g, '')
    .trim()
}

function splitSections(markdown: string, fallbackHeading: string): Section[] {
  const lines = markdown.split(/\r?\n/)
  const sections: Section[] = []
  const headingStack: string[] = []
  let heading = fallbackHeading
  let headingPath = [fallbackHeading]
  let bodyLines: string[] = []
  let fence: string | undefined

  const flush = () => {
    const body = bodyLines.join('\n').trim()
    if (body) sections.push({ heading, headingPath: [...headingPath], body })
    bodyLines = []
  }

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]?.[0]
      if (!fence) fence = marker
      else if (fence === marker) fence = undefined
      bodyLines.push(line)
      continue
    }

    const headingMatch = !fence && line.match(/^(#{1,6})\s+(.+?)\s*$/)
    if (!headingMatch) {
      bodyLines.push(line)
      continue
    }

    flush()
    const level = headingMatch[1]!.length
    heading = cleanHeading(headingMatch[2]!) || fallbackHeading
    headingStack.length = level - 1
    headingStack[level - 1] = heading
    headingPath = headingStack.filter(Boolean)
  }

  flush()
  return sections
}

function splitIntoMarkdownBlocks(markdown: string): string[] {
  const lines = markdown.split('\n')
  const blocks: string[] = []
  let current: string[] = []
  let fence: string | undefined

  const flush = () => {
    const value = current.join('\n').trim()
    if (value) blocks.push(value)
    current = []
  }

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]?.[0]
      if (!fence) fence = marker
      else if (fence === marker) fence = undefined
      current.push(line)
      continue
    }

    if (!fence && line.trim() === '') {
      flush()
      continue
    }

    current.push(line)
  }

  flush()
  return blocks
}

function splitOversizedBlock(block: string, maximumCharacters: number): string[] {
  if (block.length <= maximumCharacters || /^(?:```|~~~)/.test(block)) return [block]

  const lines = block.split('\n')
  const isTable = lines.length > 2 && lines[0]?.includes('|') && /^\s*\|?\s*:?-+/.test(lines[1] ?? '')
  const prefix = isTable ? lines.slice(0, 2) : []
  const body = isTable ? lines.slice(2) : lines
  const parts: string[] = []
  let current = [...prefix]

  for (const line of body) {
    if (current.length > prefix.length && current.join('\n').length + line.length + 1 > maximumCharacters) {
      parts.push(current.join('\n'))
      current = [...prefix]
    }
    current.push(line)
  }
  if (current.length > prefix.length) parts.push(current.join('\n'))

  return parts.length > 0 ? parts : [block]
}

function chunkSection(body: string): string[] {
  const { targetCharacters, maximumCharacters, overlapCharacters } = docsSearchConfig.chunking
  const blocks = splitIntoMarkdownBlocks(body)
    .flatMap(block => splitOversizedBlock(block, maximumCharacters))
  const chunks: string[] = []
  let current: string[] = []

  const flush = () => {
    const value = current.join('\n\n').trim()
    if (value) chunks.push(value)

    const overlap: string[] = []
    let overlapLength = 0
    for (let index = current.length - 1; index >= 0; index--) {
      const block = current[index]!
      if (block.length > overlapCharacters || overlapLength + block.length > overlapCharacters) break
      overlap.unshift(block)
      overlapLength += block.length
    }
    current = overlap
  }

  for (const block of blocks) {
    const projectedLength = current.join('\n\n').length + block.length + 2
    if (current.length > 0 && projectedLength > targetCharacters) flush()
    current.push(block)
    if (current.join('\n\n').length >= maximumCharacters) flush()
  }
  flush()

  return chunks
}

function pageFromFile(absolutePath: string, contentRoot: string): string {
  const path = relative(contentRoot, absolutePath).split(sep).join('/')
  return normalizePagePath(path.replace(/(?:^|\/)index\.md$/i, '').replace(/\.md$/i, ''))
}

export function chunkMarkdownDocument(document: MarkdownDocument): DocsChunk[] {
  const { attributes, markdown } = extractFrontmatter(document.source)
  const page = pageFromFile(document.absolutePath, document.contentRoot)
  const firstHeading = markdown.match(/^#\s+(.+)$/m)?.[1]
  const title = String(attributes.title ?? (firstHeading ? cleanHeading(firstHeading) : page.split('/').at(-1) ?? 'Documentation'))
  const sections = splitSections(markdown, title)
  const chunks: DocsChunk[] = []

  for (const section of sections) {
    const headingPath = section.headingPath.length > 0 ? section.headingPath : [title]
    const sectionId = `${page}#${headingPath.map(slugifyHeading).join('/')}`
    const sectionMetadata = extractTechnicalMetadata(section.body, section.heading)
    for (const [part, content] of chunkSection(section.body).entries()) {
      const chunkMetadata = extractTechnicalMetadata(content, section.heading)
      const id = createHash('sha256').update(`${sectionId}:${part}:${content}`).digest('hex').slice(0, 20)
      chunks.push({
        id,
        page,
        title,
        heading: section.heading,
        headingPath,
        content,
        aliases: sectionMetadata.aliases,
        rawIdentifiers: unique([...sectionMetadata.aliases, ...chunkMetadata.rawIdentifiers]),
        normalizedIdentifiers: unique([
          ...sectionMetadata.aliases.map(normalizeTechnicalIdentifier),
          ...chunkMetadata.normalizedIdentifiers,
        ]),
        commands: chunkMetadata.commands,
        codeLanguages: chunkMetadata.codeLanguages,
        sectionId,
        part,
      })
    }
  }

  return chunks
}

export function semanticTextForChunk(chunk: DocsChunk): string {
  return `${chunk.title}\n${chunk.headingPath.join(' > ')}\n${chunk.content}`
}
