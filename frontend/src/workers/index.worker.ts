// Entry point of the indexing worker. Keep it this small: nothing may import
// from this file. The grammar chunks import whatever chunk holds
// @codemirror/language, and if that is this entry script, WebKit evaluates it a
// second time. The worker then has two copies of the library, every
// `instanceof LRLanguage` fails and nothing gets indexed.
import type { IndexRequest } from '../lib/indexProtocol'

const indexer = import('./indexer')

self.onmessage = (e: MessageEvent<IndexRequest>) =>
  indexer.then(
    (m) => m.enqueue(e.data.files, e.data.front),
    // Rethrow outside the promise so the main thread's onerror hears of it.
    (err) => setTimeout(() => { throw err }),
  )
