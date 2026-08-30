import type { Collections } from '@nuxt/content'
import { queryCollection } from '@nuxt/content/server'
import { joinURL } from 'ufo'
import { z } from 'zod'

export default defineMcpTool({
  description: `List the available documentation pages and their paths.

WHEN TO USE: Use this tool to discover pages, browse the documentation structure, or find an exact path.

WHEN NOT TO USE: Do not scan this list to answer questions about documentation content. Use search_docs FIRST for content questions. Use get_page only after search_docs when more surrounding context is necessary.`,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    locale: z.string().optional().describe('Reserved locale filter; this documentation currently uses the default collection'),
  },
  inputExamples: [{}],
  cache: '1h',
  handler: async () => {
    const event = useEvent()
    const config = useRuntimeConfig(event)
    const siteUrl = getRequestURL(event).origin
    const baseURL = config.app?.baseURL || '/'

    try {
      const pages = await queryCollection(event, 'docs' as keyof Collections)
        .where('path', 'NOT LIKE', '%.navigation')
        .select('title', 'path', 'description')
        .all()

      return pages.map(page => ({
        title: page.title,
        path: page.path,
        description: page.description,
        locale: 'docs',
        url: joinURL(siteUrl, baseURL, page.path),
      }))
    }
    catch {
      throw createError({ statusCode: 500, message: 'Failed to list pages' })
    }
  },
})
