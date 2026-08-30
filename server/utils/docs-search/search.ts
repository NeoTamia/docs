import MiniSearch from 'minisearch'
import rawIndex from '../../data/docs-search-index.json'
import { docsSearchConfig } from "~/docs-search.config.ts"
import { cosineSimilarity, decodeEmbeddings, embedQuery } from './embeddings'
import { lexicalOptions } from './lexical'
import { normalizePagePath } from './text'
import type { DocsSearchIndex, SearchDocsInput, SearchDocsResult } from './types'

interface RankedCandidate {
  index: number
  lexicalRank?: number
  semanticRank?: number
  lexicalScore?: number
  semanticScore?: number
  fusedScore: number
}

const persistedIndex = rawIndex as DocsSearchIndex
let loadedIndex: { lexical: MiniSearch, vectors: Float32Array } | undefined

function getLoadedIndex() {
  loadedIndex ??= {
    lexical: MiniSearch.loadJSON(persistedIndex.lexicalIndex, lexicalOptions),
    vectors: decodeEmbeddings(persistedIndex.embeddings),
  }
  return loadedIndex
}

function normalizeScore(score: number, maximum: number): number {
  return maximum > 0 ? score / maximum : 0
}

export async function searchDocumentation(input: SearchDocsInput): Promise<{ query: string, results: SearchDocsResult[] }> {
  const query = input.query.trim()
  if (!query) throw new Error('query must not be empty')

  const limit = Math.min(input.limit ?? docsSearchConfig.retrieval.defaultLimit, docsSearchConfig.retrieval.maximumLimit)
  const page = input.page ? normalizePagePath(input.page) : undefined
  const eligible = persistedIndex.chunks
    .map((chunk, index) => ({ chunk, index }))
    .filter(candidate => !page || candidate.chunk.page === page)

  if (eligible.length === 0) return { query, results: [] }

  const eligibleIndexes = new Set(eligible.map(candidate => candidate.index))
  const chunkIndexById = new Map(persistedIndex.chunks.map((chunk, index) => [chunk.id, index]))
  const { lexical, vectors } = getLoadedIndex()
  const candidateLimit = Math.min(docsSearchConfig.retrieval.candidateLimit, eligible.length)

  const lexicalResults = lexical.search(query, {
    ...lexicalOptions.searchOptions,
    filter: result => !page || result.page === page,
  }).slice(0, candidateLimit)

  const queryVector = await embedQuery(query)
  const semanticResults = eligible
    .map(({ index }) => ({
      index,
      score: cosineSimilarity(queryVector, vectors, index * persistedIndex.dimensions),
    }))
    .sort((left, right) => right.score - left.score)
    .slice(0, candidateLimit)

  const candidates = new Map<number, RankedCandidate>()
  const rrfK = docsSearchConfig.retrieval.rrfK
  const lexicalWeight = 0.6
  const semanticWeight = 0.4

  lexicalResults.forEach((result, offset) => {
    const index = chunkIndexById.get(String(result.id))
    if (index === undefined || !eligibleIndexes.has(index)) return
    const candidate = candidates.get(index) ?? { index, fusedScore: 0 }
    candidate.lexicalRank = offset + 1
    candidate.lexicalScore = result.score
    candidate.fusedScore += lexicalWeight / (rrfK + offset + 1)
    candidates.set(index, candidate)
  })

  semanticResults.forEach((result, offset) => {
    const candidate = candidates.get(result.index) ?? { index: result.index, fusedScore: 0 }
    candidate.semanticRank = offset + 1
    candidate.semanticScore = result.score
    candidate.fusedScore += semanticWeight / (rrfK + offset + 1)
    candidates.set(result.index, candidate)
  })

  // RRF avoids comparing incomparable BM25+ and cosine score scales. A small
  // literal bonus keeps exact technical identifiers/commands ahead of merely
  // similar terms, which matters for names such as `model-id` and `/zm open`.
  if (/[-_/:.`]/.test(query)) {
    const literal = query.toLocaleLowerCase('en-US')
    for (const candidate of candidates.values()) {
      const chunk = persistedIndex.chunks[candidate.index]!
      const heading = chunk.heading.toLocaleLowerCase('en-US')
      const title = chunk.title.toLocaleLowerCase('en-US')
      const content = chunk.content.toLocaleLowerCase('en-US')
      const literalWeight = heading === literal ? 0.25 : heading.includes(literal) ? 0.18 : title.includes(literal) ? 0.1 : content.includes(literal) ? 0.06 : 0
      candidate.fusedScore += literalWeight / (rrfK + 1)
    }
  }

  const ordered = [...candidates.values()].sort((left, right) => {
    if (right.fusedScore !== left.fusedScore) return right.fusedScore - left.fusedScore
    return (right.semanticScore ?? -1) - (left.semanticScore ?? -1)
  })

  // Multiple parts of one heading usually repeat context. Keep only the best
  // part from each section so the MCP response stays compact and diverse.
  const seenSections = new Set<string>()
  const selected: RankedCandidate[] = []
  for (const candidate of ordered) {
    const chunk = persistedIndex.chunks[candidate.index]!
    if (seenSections.has(chunk.sectionId)) continue
    seenSections.add(chunk.sectionId)
    selected.push(candidate)
    if (selected.length >= limit) break
  }

  const maximumFusedScore = selected[0]?.fusedScore ?? 1
  return {
    query,
    results: selected.map((candidate, finalIndex) => {
      const chunk = persistedIndex.chunks[candidate.index]!
      return {
        page: chunk.page,
        title: chunk.title,
        heading: chunk.heading,
        headingPath: chunk.headingPath,
        content: chunk.content,
        score: Number(normalizeScore(candidate.fusedScore, maximumFusedScore).toFixed(4)),
        ...(input.debug
          ? {
              debug: {
                lexicalRank: candidate.lexicalRank,
                semanticRank: candidate.semanticRank,
                finalRank: finalIndex + 1,
                lexicalScore: candidate.lexicalScore && Number(candidate.lexicalScore.toFixed(4)),
                semanticScore: candidate.semanticScore && Number(candidate.semanticScore.toFixed(4)),
              },
            }
          : {}),
      }
    }),
  }
}
