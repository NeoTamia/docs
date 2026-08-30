import MiniSearch from 'minisearch'
import type { DocsChunk } from './types'
import { tokenizeTechnicalText } from './text'

export interface LexicalDocument extends DocsChunk {
  path: string
  aliasesText: string
  identifiersText: string
  commandsText: string
}

export const lexicalOptions = {
  fields: ['heading', 'title', 'path', 'aliasesText', 'identifiersText', 'commandsText', 'content'],
  storeFields: ['page', 'sectionId', 'part'],
  tokenize: tokenizeTechnicalText,
  searchOptions: {
    boost: { commandsText: 10, aliasesText: 9, identifiersText: 8, heading: 7, title: 3.5, path: 2.5, content: 1 },
    prefix: (term: string) => term.length >= 4,
    fuzzy: false,
    weights: { prefix: 0.55, fuzzy: 0 },
    combineWith: 'OR' as const,
  },
}

export function createLexicalIndex(chunks: DocsChunk[]): MiniSearch<LexicalDocument> {
  const index = new MiniSearch<LexicalDocument>(lexicalOptions)
  index.addAll(chunks.map(chunk => ({
    ...chunk,
    path: chunk.page,
    aliasesText: chunk.aliases.join(' '),
    identifiersText: chunk.rawIdentifiers.join(' '),
    commandsText: chunk.commands.join(' '),
  })))
  return index
}
