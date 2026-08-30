import MiniSearch from 'minisearch'
import type { DocsChunk } from './types'
import { tokenizeTechnicalText } from './text'

export interface LexicalDocument extends DocsChunk {
  path: string
}

export const lexicalOptions = {
  fields: ['heading', 'title', 'path', 'content'],
  storeFields: ['page', 'sectionId', 'part'],
  tokenize: tokenizeTechnicalText,
  searchOptions: {
    boost: { heading: 6, title: 3.5, path: 2.5, content: 1 },
    prefix: (term: string) => term.length >= 4,
    fuzzy: false,
    weights: { prefix: 0.55, fuzzy: 0 },
    combineWith: 'OR' as const,
  },
}

export function createLexicalIndex(chunks: DocsChunk[]): MiniSearch<LexicalDocument> {
  const index = new MiniSearch<LexicalDocument>(lexicalOptions)
  index.addAll(chunks.map(chunk => ({ ...chunk, path: chunk.page })))
  return index
}
