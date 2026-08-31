export interface DocsChunk {
  id: string
  page: string
  title: string
  heading: string
  headingPath: string[]
  content: string
  aliases: string[]
  rawIdentifiers: string[]
  normalizedIdentifiers: string[]
  commands: string[]
  codeLanguages: string[]
  sectionId: string
  part: number
}

export interface DocsSearchIndex {
  version: number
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
  url: string
  content: string
  score: number
  debug?: {
    normalizedQuery: string
    expandedTerms: string[]
    matchedTerms: string[]
    exactMatchScore: number
    aliasScore: number
    identifierCoverageScore: number
    identifierScore?: number
    headingScore?: number
    titleScore?: number
    bodyScore?: number
    lexicalRank?: number
    semanticRank?: number
    rerankerRank?: number
    finalRank: number
    lexicalScore?: number
    semanticScore?: number
    rerankerScore?: number
    intentScore: number
    termCoverage: number
    fusedScore: number
  }
}
