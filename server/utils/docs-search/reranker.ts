import { AutoModelForSequenceClassification, AutoTokenizer, env } from '@huggingface/transformers'
import { docsSearchConfig } from "~/docs-search.config.ts"
import { resolveModelCacheDirectory } from './embeddings'

type Tokenizer = (texts: string[], options: {
  text_pair: string[]
  padding: boolean
  truncation: boolean
}) => unknown

type SequenceClassifier = (inputs: unknown) => Promise<{
  logits: { data: ArrayLike<number> }
}>

let tokenizerPromise: Promise<unknown> | undefined
let modelPromise: Promise<unknown> | undefined

async function loadReranker(allowRemoteModels: boolean): Promise<{ tokenizer: Tokenizer, model: SequenceClassifier }> {
  env.cacheDir = resolveModelCacheDirectory()
  env.allowRemoteModels = allowRemoteModels
  tokenizerPromise ??= AutoTokenizer.from_pretrained(docsSearchConfig.rerankerModel)
  modelPromise ??= AutoModelForSequenceClassification.from_pretrained(docsSearchConfig.rerankerModel, {
    dtype: 'q8',
  })

  const [tokenizer, model] = await Promise.all([tokenizerPromise, modelPromise])
  return {
    tokenizer: tokenizer as Tokenizer,
    model: model as SequenceClassifier,
  }
}

function sigmoid(value: number): number {
  return 1 / (1 + Math.exp(-value))
}

export async function rerankDocuments(
  query: string,
  documents: string[],
  options: { allowRemoteModels?: boolean } = {},
): Promise<number[]> {
  if (documents.length === 0) return []
  const { tokenizer, model } = await loadReranker(options.allowRemoteModels ?? false)
  const features = tokenizer(documents.map(() => query), {
    text_pair: documents,
    padding: true,
    truncation: true,
  })
  const output = await model(features)
  return Array.from(output.logits.data, value => sigmoid(Number(value)))
}

export async function ensureReranker(options: { allowRemoteModels?: boolean } = {}): Promise<void> {
  await loadReranker(options.allowRemoteModels ?? false)
}
