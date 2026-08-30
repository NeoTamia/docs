export interface DocsChunk {
  id: string
  page: string
  title: string
  heading: string
  headingPath: string[]
  content: string
  sectionId: string
  part: number
}

export interface DocsSearchIndex {
  version: 1
  sourceHash: string
  model: string
  dimensions: number
  chunks: DocsChunk[]
  lexicalIndex: string
  embeddings: string
}

export interface SearchDocsInput {
  query: string
  limit?: number
  page?: string
  debug?: boolean
}

export interface SearchDocsResult {
  page: string
  title: string
  heading: string
  headingPath: string[]
  content: string
  score: number
  debug?: {
    lexicalRank?: number
    semanticRank?: number
    finalRank: number
    lexicalScore?: number
    semanticScore?: number
  }
}
