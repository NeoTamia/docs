import { z } from 'zod'
import { beforeAll, describe, expect, it, vi } from 'vitest'

describe('search_docs MCP definition', () => {
  let definition: Awaited<typeof import('../server/mcp/tools/search-docs')>['searchDocsDefinition']

  beforeAll(async () => {
    vi.stubGlobal('defineMcpTool', <T>(value: T) => value)
    definition = (await import('../server/mcp/tools/search-docs')).searchDocsDefinition
  })

  it('instructs clients to search before loading pages', () => {
    expect(definition.name).toBe('search_docs')
    expect(definition.description).toContain('Use this tool FIRST')
    expect(definition.description).toContain('Use get_page only')
    expect(definition.description).toContain('Use list_pages only')
  })

  it('validates and defaults input with Zod', () => {
    const schema = z.object(definition.inputSchema)
    expect(schema.parse({ query: 'model-id' })).toMatchObject({ query: 'model-id', limit: 5, debug: false })
    expect(schema.safeParse({ query: '' }).success).toBe(false)
    expect(schema.safeParse({ query: 'item', limit: 11 }).success).toBe(false)
  })

  it('returns the documented compact result shape', async () => {
    const result = await definition.handler({ query: 'model-id', limit: 1, debug: false })
    expect(result).toMatchObject({
      query: 'model-id',
      results: [expect.objectContaining({
        page: expect.any(String),
        title: expect.any(String),
        heading: expect.any(String),
        content: expect.any(String),
        score: expect.any(Number),
      })],
    })
    expect(result.results[0]).not.toHaveProperty('debug')
  }, 30_000)
})
