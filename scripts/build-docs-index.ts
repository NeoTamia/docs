import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { glob } from 'tinyglobby'
import { docsSearchConfig } from '../docs-search.config'
import { embedTexts, encodeEmbeddings, resolveModelCacheDirectory } from '../server/utils/docs-search/embeddings'
import { createLexicalIndex } from '../server/utils/docs-search/lexical'
import { chunkMarkdownDocument, semanticTextForChunk } from '../server/utils/docs-search/markdown'
import { ensureReranker } from '../server/utils/docs-search/reranker'
import type { DocsSearchIndex } from '../server/utils/docs-search/types'

async function main() {
  const root = resolve(import.meta.dirname, '..')
  const contentRoot = resolve(root, docsSearchConfig.contentDirectory)
  const indexPath = resolve(root, docsSearchConfig.indexFile)
  const force = process.argv.includes('--force')

  const markdownFiles = (await glob('**/*.md', { cwd: contentRoot, absolute: true })).sort()
  const sources = await Promise.all(markdownFiles.map(async absolutePath => ({
    absolutePath,
    source: await readFile(absolutePath, 'utf8'),
  })))
  const indexingImplementationPaths = [
    'docs-search.config.ts',
    'scripts/build-docs-index.ts',
    'server/utils/docs-search/lexical.ts',
    'server/utils/docs-search/markdown.ts',
    'server/utils/docs-search/text.ts',
    'server/utils/docs-search/types.ts',
  ]
  const indexingImplementation = await Promise.all(indexingImplementationPaths.map(async path => ({
    path,
    source: await readFile(resolve(root, path), 'utf8'),
  })))

  const sourceHash = createHash('sha256')
    .update(JSON.stringify(docsSearchConfig))
    .update(indexingImplementation.map(file => `${file.path}\0${file.source}`).join('\0'))
    .update(sources.map(file => `${relative(contentRoot, file.absolutePath)}\0${file.source}`).join('\0'))
    .digest('hex')

  let current: DocsSearchIndex | undefined
  try {
    current = JSON.parse(await readFile(indexPath, 'utf8')) as DocsSearchIndex
  }
  catch {
    // Missing or invalid index: build it below.
  }

  if (!force) {
    if (current) {
      const modelFile = resolve(
        resolveModelCacheDirectory(root),
        docsSearchConfig.embeddingModel,
        'onnx/model_quantized.onnx',
      )
      const rerankerFile = resolve(
        resolveModelCacheDirectory(root),
        docsSearchConfig.rerankerModel,
        'onnx/model_quantized.onnx',
      )
      if (
        current.version === docsSearchConfig.indexVersion
        && current.sourceHash === sourceHash
        && current.model === docsSearchConfig.embeddingModel
        && existsSync(modelFile)
        && existsSync(rerankerFile)
      ) {
        console.log(`Documentation search index is current (${current.chunks.length} chunks).`)
        return
      }
    }
  }

  const chunks = sources.flatMap(file => chunkMarkdownDocument({ ...file, contentRoot }))
  if (chunks.length === 0) throw new Error(`No Markdown chunks found in ${contentRoot}`)

  const canReuseEmbeddings = !force
    && current?.model === docsSearchConfig.embeddingModel
    && current.dimensions === docsSearchConfig.embeddingDimensions
    && current.chunks.length === chunks.length
    && chunks.every((chunk, index) => semanticTextForChunk(chunk) === semanticTextForChunk(current!.chunks[index]!))

  let dimensions = current?.dimensions ?? 0
  let encodedEmbeddings = current?.embeddings ?? ''
  if (canReuseEmbeddings) {
    console.log(`Reusing ${chunks.length} unchanged document embeddings.`)
  }
  else {
    console.log(`Embedding ${chunks.length} chunks locally with ${docsSearchConfig.embeddingModel}...`)
    const batchSize = 16
    const embeddings: Float32Array[] = []
    for (let offset = 0; offset < chunks.length; offset += batchSize) {
      const batch = chunks.slice(offset, offset + batchSize).map(semanticTextForChunk)
      embeddings.push(...await embedTexts(batch, { allowRemoteModels: true }))
      console.log(`Embedded ${Math.min(offset + batchSize, chunks.length)}/${chunks.length}`)
    }
    dimensions = embeddings[0]?.length ?? 0
    encodedEmbeddings = encodeEmbeddings(embeddings)
  }

  if (dimensions !== docsSearchConfig.embeddingDimensions) {
    throw new Error(`Expected ${docsSearchConfig.embeddingDimensions} embedding dimensions, received ${dimensions}`)
  }

  const lexicalIndex = createLexicalIndex(chunks)
  await ensureReranker({ allowRemoteModels: true })
  const index: DocsSearchIndex = {
    version: docsSearchConfig.indexVersion,
    sourceHash,
    model: docsSearchConfig.embeddingModel,
    dimensions,
    chunks,
    lexicalIndex: JSON.stringify(lexicalIndex),
    embeddings: encodedEmbeddings,
  }

  await mkdir(dirname(indexPath), { recursive: true })
  await writeFile(indexPath, `${JSON.stringify(index)}\n`)
  console.log(`Wrote ${relative(root, indexPath)} (${chunks.length} chunks).`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
