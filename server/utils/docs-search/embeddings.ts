import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { env, pipeline } from '@huggingface/transformers'
import type { FeatureExtractionPipelineType } from '@huggingface/transformers'
import { docsSearchConfig } from "~/docs-search.config.ts"

type Extractor = FeatureExtractionPipelineType

let extractorPromise: Promise<Extractor> | undefined

export function resolveModelCacheDirectory(root = process.cwd()): string {
  if (process.env.DOCS_SEARCH_MODEL_CACHE) return resolve(process.env.DOCS_SEARCH_MODEL_CACHE)

  const relativeDirectory = docsSearchConfig.modelCacheDirectory
  const candidates = [
    resolve(root, relativeDirectory),
    resolve(root, '.output', relativeDirectory),
    resolve(root, '..', relativeDirectory),
  ]
  return candidates.find(candidate => existsSync(candidate)) ?? candidates[0]!
}

async function getExtractor(allowRemoteModels: boolean): Promise<Extractor> {
  if (!extractorPromise) {
    env.cacheDir = resolveModelCacheDirectory()
    env.allowRemoteModels = allowRemoteModels
    // The generic pipeline overload is too large for TypeScript to represent
    // inside Nuxt's generated project, so narrow the known task explicitly.
    const loadPipeline = pipeline as unknown as (
      task: 'feature-extraction',
      model: string,
      options: { dtype: 'q8' },
    ) => Promise<Extractor>
    extractorPromise = loadPipeline('feature-extraction', docsSearchConfig.embeddingModel, {
      dtype: 'q8',
    })
  }
  return extractorPromise
}

export async function embedTexts(texts: string[], options: { allowRemoteModels?: boolean } = {}): Promise<Float32Array[]> {
  if (texts.length === 0) return []
  const extractor = await getExtractor(options.allowRemoteModels ?? false)
  const output = await extractor(texts, { pooling: 'mean', normalize: true })
  const dimensions = output.dims.at(-1) ?? docsSearchConfig.embeddingDimensions
  const vectors: Float32Array[] = []

  for (let index = 0; index < texts.length; index++) {
    const start = index * dimensions
    vectors.push(Float32Array.from(output.data.slice(start, start + dimensions) as ArrayLike<number>))
  }
  return vectors
}

export async function embedQuery(query: string): Promise<Float32Array> {
  const [vector] = await embedTexts([query])
  if (!vector) throw new Error('The embedding model returned no query vector')
  return vector
}

export function encodeEmbeddings(vectors: Float32Array[]): string {
  const dimensions = vectors[0]?.length ?? 0
  const flattened = new Float32Array(vectors.length * dimensions)
  vectors.forEach((vector, index) => flattened.set(vector, index * dimensions))
  return Buffer.from(flattened.buffer).toString('base64')
}

export function decodeEmbeddings(encoded: string): Float32Array {
  const buffer = Buffer.from(encoded, 'base64')
  return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / Float32Array.BYTES_PER_ELEMENT)
}

export function cosineSimilarity(left: Float32Array, right: Float32Array, rightOffset = 0): number {
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < left.length; index++) {
    const leftValue = left[index]!
    const rightValue = right[rightOffset + index]!
    dot += leftValue * rightValue
    leftNorm += leftValue * leftValue
    rightNorm += rightValue * rightValue
  }
  return leftNorm && rightNorm ? dot / Math.sqrt(leftNorm * rightNorm) : 0
}
