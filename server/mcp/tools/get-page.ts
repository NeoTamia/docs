import type { Collections } from '@nuxt/content'
import { queryCollection } from '@nuxt/content/server'
import { joinURL } from 'ufo'
import { z } from 'zod'
import { slugifyHeading } from '../../utils/docs-search/text'

function extractHeadingSection(markdown: string, requestedHeading: string): string | undefined {
  const lines = markdown.split(/\r?\n/)
  const requestedSlug = slugifyHeading(requestedHeading)
  let start = -1
  let level = 0
  let fence: string | undefined

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]?.[0]
      if (!fence) fence = marker
      else if (fence === marker) fence = undefined
      continue
    }
    if (fence) continue

    const match = line.match(/^(#{1,6})\s+(.+?)\s*$/)
    if (!match) continue
    const currentLevel = match[1]!.length
    const currentSlug = slugifyHeading(match[2]!.replace(/\s+#+\s*$/, ''))

    if (start === -1 && currentSlug === requestedSlug) {
      start = index
      level = currentLevel
      continue
    }
    if (start !== -1 && currentLevel <= level) return lines.slice(start, index).join('\n').trim()
  }

  return start === -1 ? undefined : lines.slice(start).join('\n').trim()
}

export default defineMcpTool({
  description: `Retrieve a documentation page, or one section of it, when its exact path is known.

WHEN TO USE: Use this after search_docs when a returned excerpt needs more surrounding context, or when the user explicitly asks for a known page. Pass heading to keep the response focused on one section.

WHEN NOT TO USE: For questions about documentation content, use search_docs FIRST. Use list_pages only to discover paths or browse the structure.`,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    path: z.string().trim().min(1).describe('Exact documentation page path (for example /configurations/items/item)'),
    heading: z.string().trim().min(1).optional().describe('Optional heading text or anchor; returns only that Markdown section'),
  },
  inputExamples: [
    { path: '/configurations/items/item', heading: 'Custom Model Item' },
    { path: '/getting-started' },
  ],
  cache: '1h',
  handler: async ({ path, heading }) => {
    if (path.endsWith('.navigation') || path.includes('/.navigation/')) {
      throw createError({ statusCode: 404, message: 'Page not found' })
    }

    const event = useEvent()
    const config = useRuntimeConfig(event)
    const siteUrl = getRequestURL(event).origin
    const baseURL = config.app?.baseURL || '/'

    try {
      const page = await queryCollection(event, 'docs' as keyof Collections)
        .where('path', '=', path)
        .select('title', 'path', 'description')
        .first()

      if (!page) throw createError({ statusCode: 404, message: 'Page not found' })

      const fullContent = await event.$fetch<string>(`/raw${path}.md`)
      const content = heading ? extractHeadingSection(fullContent, heading) : fullContent
      if (heading && !content) throw createError({ statusCode: 404, message: `Heading not found: ${heading}` })

      return {
        title: page.title,
        path: page.path,
        description: page.description,
        ...(heading ? { heading } : {}),
        content,
        url: joinURL(siteUrl, baseURL, page.path),
      }
    }
    catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) throw error
      throw createError({ statusCode: 500, message: 'Failed to get page' })
    }
  },
})
