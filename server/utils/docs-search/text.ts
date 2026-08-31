const WORD_PATTERN = /\/?[\p{L}\p{N}%:.<>]+(?:[-_][\p{L}\p{N}%:.<>]+)*|[\p{L}\p{N}]+/gu

function removeDiacritics(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '')
}

export function technicalWords(value: string): string[] {
  return splitCamelCase(removeDiacritics(value))
    .replace(/^\//, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLocaleLowerCase('en-US')
    .split(/\s+/)
    .filter(Boolean)
}

export function normalizeTechnicalIdentifier(value: string): string {
  return technicalWords(value).join(' ')
}

export function technicalIdentifierVariants(value: string): string[] {
  const words = technicalWords(value)
  if (words.length === 0) return []

  const original = removeDiacritics(value).trim()
  const camel = words[0]! + words.slice(1).map(word => word[0]!.toUpperCase() + word.slice(1)).join('')
  return [...new Set([
    original,
    original.toLocaleLowerCase('en-US'),
    words.join(' '),
    words.join('-'),
    words.join('_'),
    words.join(''),
    camel,
  ].filter(Boolean))]
}

export interface ExpandedTechnicalQuery {
  normalizedQuery: string
  expandedTerms: string[]
  normalizedCandidates: string[]
  rawCandidates: string[]
  queryTerms: string[]
}

const QUERY_STOP_WORDS = new Set([
  'a', 'an', 'and', 'by', 'do', 'for', 'from', 'how', 'i', 'in', 'is', 'of', 'on', 'the', 'to', 'with',
  'add', 'apply', 'assign', 'command', 'configure', 'define', 'execute', 'filter', 'match', 'run', 'set', 'use', 'using',
  'au', 'aux', 'avec', 'ce', 'cette', 'comment', 'dans', 'de', 'des', 'du', 'en', 'et', 'je', 'la', 'le', 'les', 'par', 'pour', 'sur', 'un', 'une',
  'ajouter', 'rajouter', 'commande', 'configurer', 'définir', 'definir', 'exécuter', 'executer', 'filtrer', 'utilisant', 'utiliser',
])

/**
 * Expands only short contiguous phrases. This covers identifier spelling
 * variants without turning a natural-language question into an unbounded bag
 * of speculative synonyms.
 */
export function expandTechnicalQuery(query: string): ExpandedTechnicalQuery {
  const words = technicalWords(query)
  const phrases = new Set<string>()
  const initialQueryTerms = words.filter(word => !QUERY_STOP_WORDS.has(word))
  const explicitTechnicalTokens = removeDiacritics(query).match(
    /\/?[\p{L}\p{N}%:.<>]+(?:[-_][\p{L}\p{N}%:.<>]+)+|[\p{Ll}][\p{L}\p{N}]*[\p{Lu}][\p{L}\p{N}]*/gu,
  ) ?? []
  const technicalTokenParts = new Set(explicitTechnicalTokens.flatMap(technicalWords))
  const termsOutsideTechnicalTokens = initialQueryTerms.filter(term => !technicalTokenParts.has(term))
  // In a natural-language question, a camel/kebab/snake token is generally a
  // product or symbol qualifier. Keep it searchable as a whole, but do not let
  // its component words masquerade as independent query concepts. If it is the
  // only useful term, retain its parts so direct symbol queries still work.
  const queryTerms = termsOutsideTechnicalTokens.length > 0 ? termsOutsideTechnicalTokens : initialQueryTerms
  const runs: string[][] = []
  let run: string[] = []
  for (const word of words) {
    if (QUERY_STOP_WORDS.has(word)) {
      if (run.length > 0) runs.push(run)
      run = []
    }
    else {
      run.push(word)
    }
  }
  if (run.length > 0) runs.push(run)

  for (const terms of runs) {
    for (let length = 1; length <= Math.min(4, terms.length); length++) {
      for (let start = 0; start + length <= terms.length; start++) {
        phrases.add(terms.slice(start, start + length).join(' '))
      }
    }
  }

  const hasExplicitTechnicalSyntax = explicitTechnicalTokens.length > 0
  for (const token of explicitTechnicalTokens) phrases.add(normalizeTechnicalIdentifier(token))

  const identifierPhrases = [...phrases].filter(phrase =>
    phrase.includes(' ') || queryTerms.length === 1 || explicitTechnicalTokens.some(token =>
      phrase === normalizeTechnicalIdentifier(token)),
  )
  const expandedTerms = [...new Set(identifierPhrases.flatMap(technicalIdentifierVariants))]
  return {
    normalizedQuery: normalizeTechnicalIdentifier(query),
    expandedTerms,
    normalizedCandidates: identifierPhrases,
    rawCandidates: [...new Set([query.trim(), ...expandedTerms].map(value => value.toLocaleLowerCase('en-US')))],
    queryTerms: [...new Set(queryTerms)],
  }
}

export function splitCamelCase(value: string): string {
  return value
    .replace(/([\p{Ll}\d])([\p{Lu}])/gu, '$1 $2')
    .replace(/([\p{Lu}]+)([\p{Lu}][\p{Ll}])/gu, '$1 $2')
}

/**
 * Keeps exact technical tokens (`cache-control`, `/tool`, `retry_policy`) while also
 * indexing their joined and component forms. This makes kebab, snake and camel
 * spellings comparable without fuzzy-matching unrelated short identifiers.
 */
export function tokenizeTechnicalText(text: string): string[] {
  const camelExpanded = splitCamelCase(removeDiacritics(text))
  const rawTokens = camelExpanded.match(WORD_PATTERN) ?? []
  const tokens: string[] = []

  for (const rawToken of rawTokens) {
    const token = rawToken.toLocaleLowerCase('en-US')
    tokens.push(token)

    const withoutCommandPrefix = token.startsWith('/') ? token.slice(1) : token
    if (withoutCommandPrefix !== token && withoutCommandPrefix) tokens.push(withoutCommandPrefix)

    const parts = withoutCommandPrefix.split(/[-_]+/).filter(Boolean)
    if (parts.length > 1) {
      tokens.push(...parts, parts.join(''))
    }
  }

  return tokens
}

export function normalizePagePath(page: string): string {
  const normalized = `/${page.trim().replace(/^\/+|\/+$/g, '').replace(/\.md$/i, '')}`
  return normalized === '/' ? '/' : normalized.replace(/\/{2,}/g, '/')
}

export function slugifyHeading(value: string): string {
  return removeDiacritics(value)
    .toLocaleLowerCase('en-US')
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
}
