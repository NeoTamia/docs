import MiniSearch from 'minisearch'
import rawIndex from '../../data/docs-search-index.json'
import { docsSearchConfig } from "~/docs-search.config.ts"
import { cosineSimilarity, decodeEmbeddings, embedQuery } from './embeddings'
import { lexicalOptions } from './lexical'
import { intentAlignment, queryTermCoverage, rerankerText, structuralSignals } from './ranking'
import { rerankDocuments } from './reranker'
import { expandTechnicalQuery, normalizePagePath, slugifyHeading } from './text'
import type { DocsSearchIndex, SearchDocsInput, SearchDocsResult } from './types'

type ScoreField = 'aliasScore' | 'identifierScore' | 'headingScore' | 'titleScore' | 'bodyScore'

interface RankedCandidate {
  index: number
  lexicalRank?: number
  semanticRank?: number
  rerankerRank?: number
  lexicalScore?: number
  semanticScore?: number
  rerankerScore?: number
  aliasScore?: number
  identifierScore?: number
  headingScore?: number
  titleScore?: number
  bodyScore?: number
  exactMatchScore: number
  structuralAliasScore: number
  headingExactScore: number
  identifierCoverageScore: number
  matchedTerms: string[]
  intentScore: number
  termCoverage: number
  fusedScore: number
}

export interface SearchDocumentationResponse {
  [key: string]: unknown
  query: string
  normalizedQuery?: string
  expandedTerms?: string[]
  results: SearchDocsResult[]
}

const persistedIndex = rawIndex as DocsSearchIndex
const loadedIndexes = new WeakMap<DocsSearchIndex, { lexical: MiniSearch, vectors: Float32Array }>()

function getLoadedIndex(index: DocsSearchIndex) {
  let loadedIndex = loadedIndexes.get(index)
  if (!loadedIndex) {
    loadedIndex = {
      lexical: MiniSearch.loadJSON(index.lexicalIndex, lexicalOptions),
      vectors: decodeEmbeddings(index.embeddings),
    }
    loadedIndexes.set(index, loadedIndex)
  }
  return loadedIndex
}

function normalizeScore(score: number, maximum: number): number {
  return maximum > 0 ? score / maximum : 0
}

function resultUrl(page: string, heading: string, baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  const path = page === '/' ? '' : page
  const anchor = slugifyHeading(heading)
  return `${base}${path}${anchor ? `#${anchor}` : ''}`
}

export async function searchDocumentation(input: SearchDocsInput): Promise<SearchDocumentationResponse> {
  return searchDocumentationIndex(persistedIndex, input)
}

export async function searchDocumentationIndex(
  searchIndex: DocsSearchIndex,
  input: SearchDocsInput,
  options: { baseUrl?: string } = {},
): Promise<SearchDocumentationResponse> {
  const query = input.query.trim()
  if (!query) throw new Error('query must not be empty')

  const expanded = expandTechnicalQuery(query)
  const limit = Math.min(input.limit ?? docsSearchConfig.retrieval.defaultLimit, docsSearchConfig.retrieval.maximumLimit)
  const page = input.page ? normalizePagePath(input.page) : undefined
  const eligible = searchIndex.chunks
    .map((chunk, index) => ({ chunk, index }))
    .filter(candidate => !page || candidate.chunk.page === page)

  if (eligible.length === 0) return {
    query,
    ...(input.debug ? { normalizedQuery: expanded.normalizedQuery, expandedTerms: expanded.expandedTerms } : {}),
    results: [],
  }

  const eligibleIndexes = new Set(eligible.map(candidate => candidate.index))
  const chunkIndexById = new Map(searchIndex.chunks.map((chunk, chunkIndex) => [chunk.id, chunkIndex]))
  const { lexical, vectors } = getLoadedIndex(searchIndex)
  const candidateLimit = Math.min(docsSearchConfig.retrieval.candidateLimit, eligible.length)
  const rrfK = docsSearchConfig.retrieval.rrfK
  const candidates = new Map<number, RankedCandidate>()

  const ensureCandidate = (chunkIndex: number): RankedCandidate => {
    let candidate = candidates.get(chunkIndex)
    if (!candidate) {
      const signals = structuralSignals(searchIndex.chunks[chunkIndex]!, expanded)
      candidate = {
        index: chunkIndex,
        exactMatchScore: signals.exactMatchScore,
        structuralAliasScore: signals.aliasScore,
        headingExactScore: signals.headingExactScore,
        identifierCoverageScore: signals.identifierCoverageScore,
        matchedTerms: signals.matchedTerms,
        intentScore: intentAlignment(query, searchIndex.chunks[chunkIndex]!),
        termCoverage: queryTermCoverage(expanded.queryTerms, searchIndex.chunks[chunkIndex]!),
        fusedScore: 0,
      }
      candidates.set(chunkIndex, candidate)
    }
    return candidate
  }

  const searchField = (field: string, scoreField: ScoreField, weight: number) => {
    const results = lexical.search(query, {
      ...lexicalOptions.searchOptions,
      fields: [field],
      filter: result => !page || result.page === page,
    }).slice(0, candidateLimit)

    results.forEach((result, offset) => {
      const index = chunkIndexById.get(String(result.id))
      if (index === undefined || !eligibleIndexes.has(index)) return
      const candidate = ensureCandidate(index)
      candidate[scoreField] = Math.max(candidate[scoreField] ?? 0, result.score)
      candidate.fusedScore += weight / (rrfK + offset + 1)
    })
  }

  const lexicalResults = lexical.search(query, {
    ...lexicalOptions.searchOptions,
    filter: result => !page || result.page === page,
  }).slice(0, candidateLimit)

  lexicalResults.forEach((result, offset) => {
    const index = chunkIndexById.get(String(result.id))
    if (index === undefined || !eligibleIndexes.has(index)) return
    const candidate = ensureCandidate(index)
    candidate.lexicalRank = offset + 1
    candidate.lexicalScore = result.score
    candidate.fusedScore += 1.1 / (rrfK + offset + 1)
  })

  searchField('commandsText', 'identifierScore', 2.6)
  searchField('aliasesText', 'aliasScore', 2.2)
  searchField('identifiersText', 'identifierScore', 1.8)
  searchField('heading', 'headingScore', 1.6)
  searchField('title', 'titleScore', 0.6)
  searchField('content', 'bodyScore', 0.9)

  const structurallyRanked = eligible
    .map(({ chunk, index }) => ({ index, signals: structuralSignals(chunk, expanded) }))
    .filter(entry => entry.signals.exactMatchScore || entry.signals.aliasScore
      || entry.signals.headingExactScore || entry.signals.identifierCoverageScore)
    .sort((left, right) => {
      const leftScore = left.signals.exactMatchScore + left.signals.aliasScore
        + left.signals.headingExactScore + left.signals.identifierCoverageScore
      const rightScore = right.signals.exactMatchScore + right.signals.aliasScore
        + right.signals.headingExactScore + right.signals.identifierCoverageScore
      return rightScore - leftScore
    })

  structurallyRanked.slice(0, candidateLimit).forEach(({ index }, offset) => {
    const candidate = ensureCandidate(index)
    candidate.fusedScore += 2.6 / (rrfK + offset + 1)
  })

  const queryVector = await embedQuery(query)
  const semanticResults = eligible
    .map(({ index }) => ({
      index,
      score: cosineSimilarity(queryVector, vectors, index * searchIndex.dimensions),
    }))
    .sort((left, right) => right.score - left.score)
    .slice(0, candidateLimit)

  semanticResults.forEach((result, offset) => {
    const candidate = ensureCandidate(result.index)
    candidate.semanticRank = offset + 1
    candidate.semanticScore = result.score
    candidate.fusedScore += 1 / (rrfK + offset + 1)
  })

  for (const candidate of candidates.values()) {
    candidate.fusedScore += (candidate.exactMatchScore / 16) * 0.08
    candidate.fusedScore += (candidate.structuralAliasScore / 12) * 0.11
    candidate.fusedScore += (candidate.headingExactScore / 8) * 0.07
    candidate.fusedScore += (candidate.identifierCoverageScore / 10) * 0.12
    candidate.fusedScore += candidate.intentScore * 0.24
    candidate.fusedScore += candidate.termCoverage ** 2 * 0.18
  }

  const preliminary = [...candidates.values()].sort((left, right) => right.fusedScore - left.fusedScore)
  const rerankCandidates = preliminary.slice(0, Math.min(docsSearchConfig.retrieval.rerankLimit, preliminary.length))
  const rerankerScores = await rerankDocuments(
    query,
    rerankCandidates.map(candidate => rerankerText(searchIndex.chunks[candidate.index]!)),
  )
  const rerankerOrder = rerankCandidates
    .map((candidate, offset) => ({ candidate, score: rerankerScores[offset] ?? 0 }))
    .sort((left, right) => right.score - left.score)

  rerankerOrder.forEach(({ candidate, score }, offset) => {
    candidate.rerankerRank = offset + 1
    candidate.rerankerScore = score
    candidate.fusedScore += 2 / (rrfK + offset + 1)
  })

  const ordered = [...candidates.values()].sort((left, right) => {
    if (right.fusedScore !== left.fusedScore) return right.fusedScore - left.fusedScore
    return (right.lexicalScore ?? -1) - (left.lexicalScore ?? -1)
  })

  const maximumFusedScore = ordered[0]?.fusedScore ?? 1
  const seenSections = new Set<string>()
  const pageCounts = new Map<string, number>()
  const selected: RankedCandidate[] = []
  for (const candidate of ordered) {
    const chunk = searchIndex.chunks[candidate.index]!
    const relativeScore = normalizeScore(candidate.fusedScore, maximumFusedScore)
    if (selected.length > 0 && relativeScore < docsSearchConfig.retrieval.minimumRelativeScore) continue
    if (seenSections.has(chunk.sectionId)) continue
    if ((pageCounts.get(chunk.page) ?? 0) >= docsSearchConfig.retrieval.maximumResultsPerPage) continue
    seenSections.add(chunk.sectionId)
    pageCounts.set(chunk.page, (pageCounts.get(chunk.page) ?? 0) + 1)
    selected.push(candidate)
    if (selected.length >= limit) break
  }

  // Preserve strong vector-channel discoveries that structural/exact signals
  // may otherwise crowd out. When a page already reached its diversity cap,
  // replace its weakest vector candidate rather than adding another result.
  // This keeps genuinely related alternatives without lowering the global
  // anti-noise threshold for every candidate.
  const semanticFallbackThreshold = docsSearchConfig.retrieval.minimumRelativeScore * 0.65
  for (const candidate of ordered.filter(candidate => (candidate.semanticRank ?? Infinity) <= 3)) {
    if (selected.includes(candidate)) continue
    if (normalizeScore(candidate.fusedScore, maximumFusedScore) < semanticFallbackThreshold) continue

    const chunk = searchIndex.chunks[candidate.index]!
    if (seenSections.has(chunk.sectionId)) continue
    const samePageIndexes = selected
      .map((selectedCandidate, index) => ({ selectedCandidate, index }))
      .filter(entry => searchIndex.chunks[entry.selectedCandidate.index]!.page === chunk.page)

    if (samePageIndexes.length >= docsSearchConfig.retrieval.maximumResultsPerPage) {
      const replacement = samePageIndexes
        .filter(entry => (entry.selectedCandidate.semanticRank ?? Infinity) > candidate.semanticRank!)
        .sort((left, right) =>
          (right.selectedCandidate.semanticRank ?? Infinity) - (left.selectedCandidate.semanticRank ?? Infinity),
        )[0]
      if (!replacement) continue

      const replacedChunk = searchIndex.chunks[replacement.selectedCandidate.index]!
      seenSections.delete(replacedChunk.sectionId)
      seenSections.add(chunk.sectionId)
      selected[replacement.index] = candidate
    }
    else if (selected.length < limit) {
      seenSections.add(chunk.sectionId)
      pageCounts.set(chunk.page, (pageCounts.get(chunk.page) ?? 0) + 1)
      selected.push(candidate)
    }
    else {
      let replacementIndex = -1
      for (let index = selected.length - 1; index >= 0; index--) {
        if ((selected[index]!.semanticRank ?? Infinity) > candidate.semanticRank!) {
          replacementIndex = index
          break
        }
      }
      if (replacementIndex < 0) continue
      const replacedChunk = searchIndex.chunks[selected[replacementIndex]!.index]!
      seenSections.delete(replacedChunk.sectionId)
      pageCounts.set(replacedChunk.page, Math.max(0, (pageCounts.get(replacedChunk.page) ?? 1) - 1))
      seenSections.add(chunk.sectionId)
      pageCounts.set(chunk.page, (pageCounts.get(chunk.page) ?? 0) + 1)
      selected[replacementIndex] = candidate
    }
  }

  selected.sort((left, right) => right.fusedScore - left.fusedScore)

  return {
    query,
    ...(input.debug ? { normalizedQuery: expanded.normalizedQuery, expandedTerms: expanded.expandedTerms } : {}),
    results: selected.map((candidate, finalIndex) => {
      const chunk = searchIndex.chunks[candidate.index]!
      return {
        page: chunk.page,
        title: chunk.title,
        heading: chunk.heading,
        headingPath: chunk.headingPath,
        url: resultUrl(chunk.page, chunk.heading, options.baseUrl ?? docsSearchConfig.baseUrl),
        content: chunk.content,
        score: Number(normalizeScore(candidate.fusedScore, maximumFusedScore).toFixed(4)),
        ...(input.debug
          ? {
              debug: {
                normalizedQuery: expanded.normalizedQuery,
                expandedTerms: expanded.expandedTerms,
                matchedTerms: candidate.matchedTerms,
                exactMatchScore: candidate.exactMatchScore,
                aliasScore: candidate.structuralAliasScore,
                identifierCoverageScore: candidate.identifierCoverageScore,
                lexicalRank: candidate.lexicalRank,
                semanticRank: candidate.semanticRank,
                rerankerRank: candidate.rerankerRank,
                finalRank: finalIndex + 1,
                lexicalScore: candidate.lexicalScore && Number(candidate.lexicalScore.toFixed(4)),
                identifierScore: candidate.identifierScore && Number(candidate.identifierScore.toFixed(4)),
                headingScore: candidate.headingScore && Number(candidate.headingScore.toFixed(4)),
                titleScore: candidate.titleScore && Number(candidate.titleScore.toFixed(4)),
                bodyScore: candidate.bodyScore && Number(candidate.bodyScore.toFixed(4)),
                semanticScore: candidate.semanticScore && Number(candidate.semanticScore.toFixed(4)),
                rerankerScore: candidate.rerankerScore && Number(candidate.rerankerScore.toFixed(4)),
                intentScore: Number(candidate.intentScore.toFixed(4)),
                termCoverage: Number(candidate.termCoverage.toFixed(4)),
                fusedScore: Number(candidate.fusedScore.toFixed(6)),
              },
            }
          : {}),
      }
    }),
  }
}
