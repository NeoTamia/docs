export const docsSearchConfig = {
  indexVersion: 2,
  baseUrl: process.env.DOCS_SEARCH_BASE_URL ?? 'http://localhost:3000',
  contentDirectory: 'content',
  indexFile: 'server/data/docs-search-index.json',
  modelCacheDirectory: 'public/_docs-search-model',
  embeddingModel: 'Xenova/all-MiniLM-L6-v2',
  embeddingDimensions: 384,
  rerankerModel: 'Xenova/ms-marco-MiniLM-L-6-v2',
  chunking: {
    targetCharacters: 2_000,
    maximumCharacters: 3_400,
    overlapCharacters: 240,
  },
  retrieval: {
    defaultLimit: 5,
    maximumLimit: 10,
    candidateLimit: 40,
    rerankLimit: 20,
    rrfK: 30,
    minimumRelativeScore: 0.65,
    maximumResultsPerPage: 2,
  },
} as const
