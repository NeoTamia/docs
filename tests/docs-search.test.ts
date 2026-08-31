import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { docsSearchConfig } from '../docs-search.config'
import { embedTexts, encodeEmbeddings } from '../server/utils/docs-search/embeddings'
import { createLexicalIndex } from '../server/utils/docs-search/lexical'
import { chunkMarkdownDocument, semanticTextForChunk } from '../server/utils/docs-search/markdown'
import { searchDocumentationIndex } from '../server/utils/docs-search/search'
import type { DocsChunk, DocsSearchIndex } from '../server/utils/docs-search/types'

const contentRoot = resolve('/virtual/content')

function markdown(path: string, source: string): DocsChunk[] {
  return chunkMarkdownDocument({
    absolutePath: resolve(contentRoot, path),
    contentRoot,
    source,
  })
}

async function createSyntheticIndex(): Promise<DocsSearchIndex> {
  const chunks = [
    ...markdown('reference/cache.md', `---
title: Cache Reference
---
# Cache Reference

### cache-policy

Aliases:
- cache-policy
- cacheControl
- cache-control
- cache_control

Set the cache behavior directly on a service.

\`\`\`yaml
service:
  cache-policy: strict
\`\`\`

### Request filtering

Filter incoming requests according to their cache control value.

\`\`\`yaml
rule:
  type: cache-control
  values: [public, private]
\`\`\`

### Cache metadata fields

Configure advanced cache metadata using TTL and stale response windows.

\`\`\`yaml
cache-metadata:
  ttl: 300
  stale: 60
\`\`\`
`),
    ...markdown('reference/commands.md', `# Command Reference

### Deployment command

Deploy an application to an environment from the command line.

| Command | Description |
|---|---|
| \`/tool deploy <environment>\` | Deploy the current application |

### Command hooks

Run custom hooks before or after other commands.
`),
    ...markdown('guides/overview.md', `# Overview

This guide introduces projects, users, dashboards, and general terminology for \`AcmeDocs\`.
`),
  ]
  const vectors = await embedTexts(chunks.map(semanticTextForChunk))
  return {
    version: docsSearchConfig.indexVersion,
    sourceHash: 'synthetic-test-index',
    model: docsSearchConfig.embeddingModel,
    dimensions: docsSearchConfig.embeddingDimensions,
    chunks,
    lexicalIndex: JSON.stringify(createLexicalIndex(chunks)),
    embeddings: encodeEmbeddings(vectors),
  }
}

describe('Markdown chunking and technical metadata', () => {
  it('uses headings as boundaries and preserves config blocks with their identifiers', () => {
    const chunks = markdown('reference/service.md', `# Service

### retry-policy

Aliases:
- retryPolicy
- retry-policy

Use this property to configure retries:

\`\`\`yaml
service:
  retry-policy: exponential
\`\`\`
`)
    const result = chunks.find(chunk => chunk.heading === 'retry-policy')

    expect(result).toMatchObject({
      page: '/reference/service',
      headingPath: ['Service', 'retry-policy'],
    })
    expect(result?.content).toContain('retry-policy: exponential')
    expect(result?.aliases).toEqual(expect.arrayContaining(['retryPolicy', 'retry-policy']))
    expect(result?.rawIdentifiers).toContain('retry-policy')
    expect(result?.normalizedIdentifiers).toContain('retry policy')
    expect(result?.codeLanguages).toContain('yaml')
  })

  it('extracts command syntax and placeholders without synthesizing content', () => {
    const source = `# CLI

### Publish

Run \`/tool publish <channel>\` to publish an artifact.
`
    const [result] = markdown('cli.md', source).filter(chunk => chunk.heading === 'Publish')

    expect(result?.commands).toContain('/tool publish <channel>')
    expect(source).toContain(result!.content)
  })
})

describe.sequential('hybrid retrieval on a synthetic documentation index', () => {
  let index: DocsSearchIndex

  beforeAll(async () => {
    index = await createSyntheticIndex()
  }, 30_000)

  it.each(['cacheControl', 'cache-control', 'cache control', 'cache_control', 'cache-policy'])(
    'ranks a directly documented property first for identifier variant %s',
    async (query) => {
      const response = await searchDocumentationIndex(index, { query, limit: 5 }, { baseUrl: 'https://docs.example.test' })
      expect(response.results[0]).toMatchObject({ page: '/reference/cache', heading: 'cache-policy' })
    },
    30_000,
  )

  it('distinguishes configuration, filtering, and advanced metadata intentions', async () => {
    const configure = await searchDocumentationIndex(index, { query: 'how to set cache control on a service' })
    const filter = await searchDocumentationIndex(index, { query: 'filter requests by cache control' })
    const metadata = await searchDocumentationIndex(index, { query: 'configure cache metadata ttl and stale values' })

    expect(configure.results[0]).toMatchObject({ heading: 'cache-policy' })
    expect(filter.results[0]).toMatchObject({ heading: 'Request filtering' })
    expect(metadata.results[0]).toMatchObject({ heading: 'Cache metadata fields' })
  }, 30_000)

  it('matches reversed natural-language concepts to a technical identifier without boosting a product qualifier', async () => {
    const response = await searchDocumentationIndex(index, {
      query: 'how to add a policy to the cache with AcmeDocs',
      debug: true,
    })

    expect(response.results[0]).toMatchObject({
      page: '/reference/cache',
      heading: 'cache-policy',
      debug: {
        identifierCoverageScore: 10,
      },
    })
  }, 30_000)

  it('ranks explicit command syntax above general command discussion', async () => {
    const response = await searchDocumentationIndex(index, {
      query: 'how do I deploy an application from a command',
      debug: true,
    }, { baseUrl: 'https://docs.example.test' })

    expect(response.results[0]).toMatchObject({
      page: '/reference/commands',
      heading: 'Deployment command',
      url: 'https://docs.example.test/reference/commands#deployment-command',
    })
    expect(response.results[0]?.content).toContain('/tool deploy <environment>')
    expect(response.results[0]?.debug).toMatchObject({
      finalRank: 1,
      exactMatchScore: expect.any(Number),
      matchedTerms: expect.any(Array),
      fusedScore: expect.any(Number),
    })
  }, 30_000)

  it('returns content verbatim from the synthetic index', async () => {
    const response = await searchDocumentationIndex(index, { query: 'cache control', limit: 3 })
    for (const result of response.results) {
      expect(index.chunks.some(chunk => chunk.content === result.content)).toBe(true)
    }
  }, 30_000)
})
