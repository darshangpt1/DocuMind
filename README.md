## Performance and Retrieval Evaluation

DocuMind uses separate benchmark workloads for document ingestion, vector search performance, retrieval quality, and answer caching. Mock embeddings isolate infrastructure performance from external API latency and cost, while Gemini API benchmarks exercise provider-backed answer generation and caching.

### Asynchronous ingestion and indexing

The ingestion pipeline uses BullMQ for asynchronous job processing, SHA-256 content hashing for deduplication, and PostgreSQL transactions for consistent indexing. Document chunks and embeddings are stored in PostgreSQL using pgvector.

| Metric | Benchmark result |
| --- | ---: |
| Synthetic documents processed | 10,000 |
| Mock vector embeddings indexed | 60,000 |
| Average embeddings per document | 6 |

### Vector search performance

The vector retrieval benchmark compares exact nearest-neighbor search against approximate nearest-neighbor search using a Hierarchical Navigable Small World (HNSW) index in pgvector.

| Metric | Benchmark result |
| --- | ---: |
| Vector corpus size | 60,000 |
| p95 search latency reduction vs. exact search | 93% |
| Top-10 retrieval overlap with exact search | 96% |

The HNSW index reduces search latency by avoiding an exhaustive comparison against every vector. Top-10 overlap quantifies agreement with exact nearest-neighbor results, rather than semantic relevance or answer accuracy.

### Hybrid retrieval evaluation

Three retrieval strategies were evaluated across 50 queries:

- **Semantic retrieval:** vector similarity search using pgvector.
- **Keyword retrieval:** PostgreSQL full-text search.
- **Hybrid retrieval:** combines semantic and keyword rankings using Reciprocal Rank Fusion (RRF).

Evaluation metrics include **Recall@5**, which measures the fraction of relevant results retrieved in the first five positions, and **Mean Reciprocal Rank (MRR)**, which measures how highly the first relevant result is ranked. The evaluation compares retrieval strategies rather than assuming hybrid retrieval always performs best.

### Citation-backed RAG and Redis caching

DocuMind uses retrieved passages as context for Retrieval-Augmented Generation (RAG), provides source citations, enforces document-level authorization, and uses version-aware Redis caching to avoid redundant processing of eligible repeated queries.

| Gemini API benchmark | Mean latency |
| --- | ---: |
| Uncached query | 2.1 s |
| Repeated query (cache hit) | 8 ms |
| Mean latency reduction | ~99.62% |

Cache hits bypass redundant retrieval and generation work; the latency improvement does not represent faster Gemini inference.

### Benchmark scope

These results represent controlled benchmark workloads rather than production service-level guarantees. Synthetic documents and mock embeddings measure ingestion and database performance, not real-world semantic quality. Retrieval overlap, relevance metrics, and end-to-end answer latency measure different aspects of the system. Gemini-backed latency can vary with network conditions, provider response times, query complexity, and cache state.
