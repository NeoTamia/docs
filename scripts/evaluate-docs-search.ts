import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'
import { searchDocumentation } from '../server/utils/docs-search/search'

const evaluationSchema = z.object({
  cases: z.array(z.object({
    query: z.string().min(1),
    expected: z.object({
      page: z.string().min(1),
      heading: z.string().min(1).optional(),
    }),
  })).min(1),
})

async function main(): Promise<void> {
  const evaluationPath = process.argv[2] ?? 'docs-search.eval.json'

  const evaluation = evaluationSchema.parse(JSON.parse(await readFile(resolve(evaluationPath), 'utf8')))
  const ranks: number[] = []

  for (const testCase of evaluation.cases) {
    const response = await searchDocumentation({ query: testCase.query, limit: 5 })
    const offset = response.results.findIndex(result =>
      result.page === testCase.expected.page
      && (!testCase.expected.heading || result.heading === testCase.expected.heading),
    )
    const rank = offset < 0 ? 0 : offset + 1
    ranks.push(rank)
    console.log(`Query: ${testCase.query}`)
    console.log(`Expected: ${testCase.expected.page}${testCase.expected.heading ? ` > ${testCase.expected.heading}` : ''}`)
    console.log(`Rank: ${rank || 'not found'} — ${rank > 0 ? 'PASS' : 'FAIL'}\n`)
  }

  const ratio = (predicate: (rank: number) => boolean) => ranks.filter(predicate).length / ranks.length
  const mrr = ranks.reduce((sum, rank) => sum + (rank > 0 ? 1 / rank : 0), 0) / ranks.length
  console.log(`MRR: ${mrr.toFixed(3)}`)
  console.log(`Recall@5: ${ratio(rank => rank > 0 && rank <= 5).toFixed(3)}`)
  console.log(`HitRate@1: ${ratio(rank => rank === 1).toFixed(3)}`)
  console.log(`HitRate@3: ${ratio(rank => rank > 0 && rank <= 3).toFixed(3)}`)

  if (ranks.some(rank => rank === 0)) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
