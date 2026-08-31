import type { DocsChunk } from './types'
import type { ExpandedTechnicalQuery } from './text'
import { normalizeTechnicalIdentifier, technicalWords } from './text'

export interface StructuralSignals {
  exactMatchScore: number
  aliasScore: number
  headingExactScore: number
  identifierCoverageScore: number
  matchedTerms: string[]
}

function intersects(left: Iterable<string>, right: Set<string>): string[] {
  return [...new Set([...left].filter(value => right.has(value)))]
}

function significantWords(value: string): string[] {
  return [...new Set(technicalWords(value).filter(word => word.length > 1))]
}

function isStrongExactMatch(value: string, expanded: ExpandedTechnicalQuery): boolean {
  if (normalizeTechnicalIdentifier(value) === expanded.normalizedQuery) return true

  const queryTerms = new Set(expanded.queryTerms.filter(term => term.length > 1))
  if (queryTerms.size <= 1) return true

  const words = significantWords(value)
  return words.length >= 2 && words.every(word => queryTerms.has(word))
}

function identifierCoverage(chunk: DocsChunk, expanded: ExpandedTechnicalQuery): { score: number, match?: string } {
  const queryTerms = new Set(expanded.queryTerms.filter(term => term.length > 1))
  if (queryTerms.size < 2) return { score: 0 }

  let best = { score: 0, match: undefined as string | undefined }
  for (const value of [chunk.heading, ...chunk.aliases, ...chunk.rawIdentifiers]) {
    const words = significantWords(value)
    if (words.length < 2) continue

    const matched = words.filter(word => queryTerms.has(word))
    if (matched.length < 2) continue

    // Technical identifiers frequently reverse natural-language word order
    // (`response format` -> `format-response`). Compare their word sets while
    // still requiring at least two query concepts to avoid broad one-word boosts.
    const score = Math.min(10, (matched.length / words.length) * 8 + Math.min(matched.length, 2))
    if (score > best.score) best = { score, match: value }
  }
  return best
}

export function structuralSignals(chunk: DocsChunk, expanded: ExpandedTechnicalQuery): StructuralSignals {
  const rawCandidates = new Set(expanded.rawCandidates)
  const normalizedCandidates = new Set(expanded.normalizedCandidates)
  const rawIdentifiers = chunk.rawIdentifiers.map(value => value.toLocaleLowerCase('en-US'))
  const rawAliases = chunk.aliases.map(value => value.toLocaleLowerCase('en-US'))
  const rawCommands = chunk.commands.map(value => value.toLocaleLowerCase('en-US'))
  const normalizedAliases = chunk.aliases.map(normalizeTechnicalIdentifier)
  const rawIdentifierMatches = intersects(rawIdentifiers, rawCandidates).filter(value => isStrongExactMatch(value, expanded))
  const rawAliasMatches = intersects(rawAliases, rawCandidates).filter(value => isStrongExactMatch(value, expanded))
  const commandMatches = intersects(rawCommands, rawCandidates).filter(value => isStrongExactMatch(value, expanded))
  const normalizedIdentifierMatches = intersects(chunk.normalizedIdentifiers, normalizedCandidates)
    .filter(value => isStrongExactMatch(value, expanded))
  const normalizedAliasMatches = intersects(normalizedAliases, normalizedCandidates)
    .filter(value => isStrongExactMatch(value, expanded))
  const normalizedHeading = normalizeTechnicalIdentifier(chunk.heading)
  const headingMatches = normalizedCandidates.has(normalizedHeading) && normalizedHeading.length > 1
  const exactMatchScore = commandMatches.length > 0
    ? 16
    : rawIdentifierMatches.length > 0
      ? 12
      : normalizedIdentifierMatches.length > 0
        ? 9
        : 0
  const aliasScore = rawAliasMatches.length > 0 ? 12 : normalizedAliasMatches.length > 0 ? 10 : 0
  const headingExactScore = headingMatches ? 8 : 0
  const coverage = exactMatchScore || aliasScore || headingExactScore
    ? { score: 0, match: undefined }
    : identifierCoverage(chunk, expanded)

  return {
    exactMatchScore,
    aliasScore,
    headingExactScore,
    identifierCoverageScore: coverage.score,
    matchedTerms: [...new Set([
      ...rawIdentifierMatches,
      ...rawAliasMatches,
      ...commandMatches,
      ...normalizedIdentifierMatches,
      ...normalizedAliasMatches,
      ...(headingMatches ? [normalizedHeading] : []),
      ...(coverage.match ? [coverage.match] : []),
    ])],
  }
}

const INTENT_TERMS = {
  configure: /\b(?:add|apply|assign|configur\w*|define|set|use|ajout\w*|rajout\w*|configur\w*|défin\w*|defin\w*|attribu\w*|mettre|utilis\w*)\b/iu,
  filter: /\b(?:filter\w*|match\w*|validat\w*|condition\w*|rule\w*|range\w*|filtr\w*|correspond\w*|valid\w*|règle\w*|regle\w*)\b/iu,
  command: /\b(?:command\w*|cli|terminal|execute|run|commande\w*|exécut\w*|execut\w*)\b/iu,
  api: /\b(?:api|call|function|method|class|signature|appel\w*|fonction\w*|méthode\w*|methode\w*|classe\w*)\b/iu,
} as const

/**
 * Generic operation alignment complements the cross-encoder. It contains no
 * product vocabulary: it only distinguishes configuring, filtering, commands,
 * and APIs so a passage about the same noun but a different operation cannot
 * win solely through term frequency.
 */
export function intentAlignment(query: string, chunk: DocsChunk): number {
  const queryIntent = Object.fromEntries(Object.entries(INTENT_TERMS).map(([name, pattern]) => [name, pattern.test(query)]))
  const document = `${chunk.title}\n${chunk.heading}\n${chunk.content}`
  let score = 0
  let active = 0

  if (queryIntent.configure) {
    active++
    const hasConfigExample = chunk.codeLanguages.some(language => ['yaml', 'yml', 'json', 'toml', 'ini', 'properties'].includes(language))
      && chunk.rawIdentifiers.length > 0
    const directLanguage = /\b(?:set|sets|configur\w*|define|property|option|key|allows?)\b/iu.test(document)
    const indirectFilter = INTENT_TERMS.filter.test(document)
    score += (hasConfigExample ? 0.55 : 0) + (directLanguage ? 0.35 : 0) - (indirectFilter && !queryIntent.filter ? 0.65 : 0)
  }

  if (queryIntent.filter) {
    active++
    score += INTENT_TERMS.filter.test(document) ? 1 : -0.25
  }

  if (queryIntent.command) {
    active++
    const isCommandReference = chunk.commands.length > 0
    const isCommandDefinition = /\bcommands?\b/iu.test(`${chunk.title} ${chunk.heading}`)
      || /^\s*\|\s*Command\s*\|/imu.test(chunk.content)
    score += isCommandDefinition ? 0.85 : isCommandReference ? 0.25 : -0.15
    const queryWords = new Set(technicalWords(query))
    const commandWords = new Set(chunk.commands.flatMap(technicalWords))
    if ([...queryWords].some(word => commandWords.has(word))) score += 0.15
  }

  if (queryIntent.api) {
    active++
    score += /\b(?:class|interface|fun|function|method|return|public|private)\b/.test(document) ? 1 : -0.15
  }

  return active > 0 ? Math.max(-1, Math.min(1, score / active)) : 0
}

export function queryTermCoverage(queryTerms: string[], chunk: DocsChunk): number {
  if (queryTerms.length === 0) return 0
  const singular = (term: string) => term.length > 4 && term.endsWith('s') ? term.slice(0, -1) : term
  const documentTerms = new Set(technicalWords([
    chunk.title,
    chunk.heading,
    ...chunk.aliases,
    ...chunk.rawIdentifiers,
    chunk.content,
  ].join('\n')).flatMap(term => [term, singular(term)]))
  const matches = queryTerms.filter(term => documentTerms.has(term) || documentTerms.has(singular(term))).length
  return matches / queryTerms.length
}

export function rerankerText(chunk: DocsChunk): string {
  return [
    `${chunk.title} > ${chunk.headingPath.join(' > ')}`,
    chunk.aliases.length > 0 ? `Aliases: ${chunk.aliases.join(', ')}` : '',
    chunk.rawIdentifiers.length > 0 ? `Technical identifiers: ${chunk.rawIdentifiers.join(', ')}` : '',
    chunk.content,
  ].filter(Boolean).join('\n')
}
