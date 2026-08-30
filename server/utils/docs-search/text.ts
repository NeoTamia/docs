const WORD_PATTERN = /\/?[\p{L}\p{N}%:.<>]+(?:[-_][\p{L}\p{N}%:.<>]+)*|[\p{L}\p{N}]+/gu

function removeDiacritics(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '')
}

export function splitCamelCase(value: string): string {
  return value
    .replace(/([\p{Ll}\d])([\p{Lu}])/gu, '$1 $2')
    .replace(/([\p{Lu}]+)([\p{Lu}][\p{Ll}])/gu, '$1 $2')
}

/**
 * Keeps exact technical tokens (`model-id`, `/zm`, `item_model`) while also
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
