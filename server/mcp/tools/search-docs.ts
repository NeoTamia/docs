import { z } from 'zod'
import { docsSearchConfig } from "~/docs-search.config.ts"
import { searchDocumentation } from '../../utils/docs-search/search'

export const searchDocsDefinition = {
  name: 'search_docs',
  description: `Search the documentation for passages relevant to a question or technical topic.

WHEN TO USE: Use this tool FIRST when answering questions about documentation content. It combines exact technical-term search with local semantic search and returns only the most relevant excerpts, including their page and heading.

Prefer passages that directly document the requested configuration, command, API, property, or behavior over passages that only mention the same concept indirectly. Configuration keys, commands, paths, API names, and code examples in an answer must be grounded in the returned excerpts; never invent syntax.

If the excerpts do not explicitly contain the syntax needed to answer, search again with alternative technical terms. If it still cannot be found, say that the exact syntax was not found instead of inferring a property or command from a related section.

Use get_page only when a search result needs additional surrounding context or the complete page. Use list_pages only to discover available pages, browse the documentation tree, or find a path; it is not the primary content-search tool.

Technical identifiers, configuration keys, commands, class names, and code such as \`cache-control\` or \`/tool deploy\` can be searched verbatim.`,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    query: z.string().trim().min(1).max(500).describe('Question, exact identifier, command, or technical topic to find'),
    limit: z.number().int().min(1).max(docsSearchConfig.retrieval.maximumLimit).default(docsSearchConfig.retrieval.defaultLimit)
      .describe(`Maximum number of excerpts to return (default ${docsSearchConfig.retrieval.defaultLimit}, maximum ${docsSearchConfig.retrieval.maximumLimit})`),
    page: z.string().trim().min(1).optional().describe('Optional exact page path used to restrict the search (for example /guides/configuration)'),
    debug: z.boolean().default(false).describe('Include query expansion, exact/alias/field scores, lexical/vector/reranker ranks, intent alignment, and final fusion details'),
  },
  inputExamples: [
    { query: 'configure cache control', limit: 5 },
    { query: '/tool deploy', page: '/reference/commands' },
  ],
  cache: '1h' as const,
  handler: searchDocumentation,
}

export default defineMcpTool(searchDocsDefinition)
