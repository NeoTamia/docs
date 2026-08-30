import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createLexicalIndex } from '../server/utils/docs-search/lexical'
import { chunkMarkdownDocument } from '../server/utils/docs-search/markdown'
import { searchDocumentation } from '../server/utils/docs-search/search'
import type { DocsChunk } from '../server/utils/docs-search/types'

function chunk(overrides: Partial<DocsChunk> & Pick<DocsChunk, 'id' | 'page' | 'title' | 'heading' | 'content'>): DocsChunk {
  return {
    headingPath: [overrides.heading],
    sectionId: `${overrides.page}#${overrides.heading}`,
    part: 0,
    ...overrides,
  }
}

describe('Markdown chunking', () => {
  it('uses headings as boundaries and preserves technical Markdown blocks', () => {
    const contentRoot = resolve('/virtual/content')
    const chunks = chunkMarkdownDocument({
      absolutePath: resolve(contentRoot, 'items/item.md'),
      contentRoot,
      source: `---
title: Items
---
# Items

Introduction.

### Custom Model Data

Use these exact properties:

\`\`\`yaml
model-id: 1234
item-model: "example:test"
\`\`\`
`,
    })

    const result = chunks.find(chunk => chunk.heading === 'Custom Model Data')
    expect(result).toMatchObject({
      page: '/items/item',
      title: 'Items',
      headingPath: ['Items', 'Custom Model Data'],
    })
    expect(result?.content).toContain('```yaml\nmodel-id: 1234\nitem-model: "example:test"\n```')
  })
})

describe('lexical retrieval', () => {
  it('ranks an exact technical property above noisy pages', () => {
    const chunks = [
      chunk({ id: 'noise-1', page: '/noise/install', title: 'Installation', heading: 'Setup', content: 'Install the server and select a version.' }),
      chunk({ id: 'target', page: '/items/item', title: 'Items', heading: 'Custom Model Data', content: '```yaml\nmodel-id: 1234\nitem-model: "example:test"\n```' }),
      chunk({ id: 'noise-2', page: '/noise/data', title: 'Player Data', heading: 'Data storage', content: 'Store player values in a database.' }),
      chunk({ id: 'noise-3', page: '/noise/models', title: 'Domain Models', heading: 'Identifiers', content: 'Models have numeric identifiers.' }),
    ]

    const results = createLexicalIndex(chunks).search('model-id')
    expect(results[0]?.id).toBe('target')
  })
})

describe.sequential('hybrid retrieval on the generated documentation index', () => {
  it('retrieves the exact model-id configuration despite noise', async () => {
    const response = await searchDocumentation({ query: 'model-id', limit: 5 })
    expect(response.results.slice(0, 3)).toContainEqual(expect.objectContaining({
      page: '/configurations/items/item',
      heading: 'model-id',
    }))
  }, 30_000)

  it('retrieves custom item model documentation for a semantic question', async () => {
    const response = await searchDocumentation({
      query: 'how to use a custom minecraft model on an item',
      limit: 5,
    })
    expect(response.results.some(result =>
      result.page === '/configurations/items/item'
      && /model/i.test(result.heading),
    )).toBe(true)
  }, 30_000)

  it('retrieves the inventory command and keeps noise behind relevant passages', async () => {
    const response = await searchDocumentation({
      query: 'how do I open a menu using a command',
      limit: 5,
    })
    expect(response.results.some(result =>
      result.page === '/configurations/commands-permissions'
      && result.content.includes('/zm open <inventory>'),
    )).toBe(true)
    expect(response.results[0]?.page).not.toBe('/installation')
  }, 30_000)

  it('supports exact page filtering and compact debug ranks', async () => {
    const response = await searchDocumentation({
      query: '/zm open',
      page: '/configurations/commands-permissions',
      limit: 2,
      debug: true,
    })
    expect(response.results).toHaveLength(2)
    expect(response.results.every(result => result.page === '/configurations/commands-permissions')).toBe(true)
    expect(response.results[0]?.debug).toMatchObject({ finalRank: 1 })
  }, 30_000)
})
