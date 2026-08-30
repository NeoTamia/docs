export const docsSearchConfig = {
  contentDirectory: 'content',
  indexFile: 'server/data/docs-search-index.json',
  modelCacheDirectory: 'public/_docs-search-model',
  embeddingModel: 'Xenova/all-MiniLM-L6-v2',
  embeddingDimensions: 384,
  chunking: {
    targetCharacters: 2_000,
    maximumCharacters: 3_400,
    overlapCharacters: 240,
  },
  retrieval: {
    defaultLimit: 5,
    maximumLimit: 10,
    candidateLimit: 40,
    rrfK: 60,
  },
} as const
