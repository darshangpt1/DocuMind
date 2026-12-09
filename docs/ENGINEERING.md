# Engineering reference

## Architecture and consistency

Express API writes upload bytes and SHA-256 metadata atomically to PostgreSQL bytea (persistent volume). This is a deliberate local-storage choice: no file-system/DB atomicity gap or path traversal; less desirable for very large files. Unique(owner_id,content_hash) serializes concurrent duplicate uploads. Identical bytes across owners create separate documents. Queue jobs use deterministic document-generation IDs.

Pending/processing rows act as a durable outbox; worker reconciliation every 3 seconds repairs missing Redis jobs and marks terminal failures. BullMQ provides at-least-once delivery with exponential retries and stalled job handling. Job retention is unbounded in this educational implementation; add retention/pruning with care to preserve reconciliation semantics.

A worker claims a generation with a UUID fence, parses text, embeds batches outside the DB transaction, and stores progress. All chunks are inserted in one transaction after locking and verifying generation/claim. The transaction deletes prior chunks, inserts new chunks, marks ready, and increments user revision.

If embedding fails, no new chunks are published. A newer claim or generation supersedes old attempts. Reindex increments generation, makes the document unsearchable until success and invalidates caches. Existing old chunks are physically retained until new commit or deletion but are excluded from retrieval.

A failed reindex sacrifices availability to avoid stale versions. A process crash after commit but before acknowledgement results in an ignored retry. Deletion cascades and prevents late worker writes.

Concurrent queries check corpus revision before returning; there is no guarantee against a deletion immediately after the check or response. User revision also changes on uploads and ingestion transitions that affect visibility.

## Schema

- users: UUID, unique email, scrypt salt/hash, corpus revision.
- documents: UUID, owner FK, content hash, file bytes, state, generation, claim, model, count, progress, error. Unique owner+hash.
- chunks: UUID, document FK cascade, generation, ordinal, text, page, vector(768), generated tsvector; unique doc+generation+ordinal.

B-tree indexes support joins and filtering. GIN supports full-text matching. HNSW with the cosine operator class supports approximate nearest-neighbor retrieval.

Migration 001 is idempotent for fresh installations; it is not a full migration history tool. No conversations/history table exists by design. There is no stored historical version UI. Document generation is a consistency marker.

## Retrieval

### Chunking and embeddings

`src/core.js` chunks by UTF-16 character length (default 1000, 150 overlap), attempting a whitespace boundary near the end. Chunks do not cross PDF pages. Page references are preserved; Markdown and CSV are treated as plain text. Tokens differ from characters.

Embeddings use 768-dimensional vectors with a configurable model. Document and query task types are used for gemini-embedding-001.

Cosine distance is 1 minus cosine similarity.

### Vector retrieval and HNSW

HNSW (Hierarchical Navigable Small World) is a multi-layer proximity graph.

Index configuration:

- m = 16
- ef_construction = 64
- ef_search defaults to 80
- Cosine distance operator class
- Iterative scan strict_order for filtered searches (pgvector 0.8)

Exact mode disables index and bitmap scans locally within a transaction. Candidate indexed mode encourages index scans, although PostgreSQL may choose a different access path.

Benchmark execution plans are inspected using EXPLAIN ANALYZE. Automated validation checks that the sampled indexed execution plan uses the HNSW index and that the sampled exact execution plan does not.

Filtered approximate nearest-neighbor search may return fewer results or different tie ordering. For small datasets, HNSW overhead may outweigh its benefits. There is no global unfiltered retrieval.

### Full-text retrieval

Full-text retrieval uses stored English tsvector lexemes with a GIN index.

The query is built with plainto_tsquery, then broadened from AND to OR. All-term matches rank first, followed by ts_rank scores and chunk ID.

JIT is disabled locally for this query to avoid compilation overhead. This is not BM25. Exact identifiers containing punctuation are tokenized rather than handled by a dedicated identifier index.

### Hybrid retrieval

Hybrid retrieval combines semantic and keyword candidate lists using Reciprocal Rank Fusion (RRF).

The fusion score is calculated as the sum of:

    1 / (k + rank)

The default RRF constant k is 60.

Raw semantic and keyword scores are not directly comparable. Rank-based fusion avoids requiring score normalization.

Fusion sorts unique candidates with O(D log D) complexity, where D is the number of unique candidates.

RRF cannot recover candidates absent from both retrieval lists.

## Retrieval-augmented generation

RAG sends JSON data containing the question and bounded passage context to Gemini with a separate system instruction.

Citation IDs are validated against actual supplied passages. Validation checks identifier membership, not semantic entailment. Prompt injection and hallucination remain possible.

Semantic retrieval can return nearest results for unrelated questions. There is no calibrated abstention threshold.

The generator is instructed to abstain when evidence is absent, and a complete refusal is normalized to a standard response without citations.

Mock generation returns the first passage regardless of relevance and is not an answer quality model. Real answers require independent review.

## Caching

Response cache keys include:

- Owner ID
- Corpus revision
- Model
- Context configuration
- Retrieval settings

Query embedding cache keys include owner and model.

Corpus revision changes invalidate previous response cache entries logically. TTL expires obsolete revision keys.

Cache bypass disables both response and embedding caches.

Warm response-cache hits bypass retrieval and generation. This reduces repeated-query latency but does not accelerate the underlying search algorithm or Gemini inference.

Timings use performance.now. Cache-hit stage timings are null rather than zero.

Embedding batch times include pacing and provider calls.

Cache failures currently fail the request rather than falling back to uncached processing.

There is no distributed rate limiter, advanced security auditing or OCR.

## Gemini configuration

The official JS SDK (`@google/genai`) handles embedding and generation.

References:

- [Embeddings](https://ai.google.dev/gemini-api/docs/embeddings)
- [Models](https://ai.google.dev/gemini-api/docs/models)
- [Rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)

The real smoke run used `gemini-embedding-001` and `gemini-3.5-flash-lite`.

Model availability and quota vary by account. Configure model IDs through `.env`.

The 768-dimensional embedding size fits the HNSW index. Reindex after a model change. Changing embedding dimensions requires a schema migration and index rebuild.

Do not submit confidential documents without checking provider data-handling terms.

## API examples

All routes are prefixed `/api`. The browser uses a same-origin reverse proxy.

Register/login POST JSON:

    {email,password}

Use Bearer JWT for authenticated endpoints.

### Endpoints

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /health | Unauthenticated health check |
| POST | /documents | Upload document |
| GET | /documents | List owned documents |
| GET | /documents/:id | Retrieve document metadata |
| POST | /documents/:id/reindex | Reindex document |
| DELETE | /documents/:id | Delete document |
| POST | /search | Retrieve relevant passages |
| POST | /ask | Generate citation-backed answer |

Document uploads use multipart field `file`.

New uploads return 202; duplicate uploads return 200. Successful deletion returns 204.

Search and ask accept JSON:

    {
      query,
      method,
      topK,
      depth,
      rrfK,
      documentIds,
      exact,
      efSearch,
      cache
    }

Supported retrieval methods are semantic, keyword and hybrid.

A null document scope searches all owned documents. An empty array searches none.

### Authorization and security

- Invalid input: 400
- Cross-owner document ID: 404
- Missing authentication token: 401
- Account conflict: 409

Parameterized SQL and authorization are enforced in database predicates.

JWT sessions are stored in sessionStorage for local use.

Production deployment requires TLS, stronger secret handling, CSP, abuse protections, secret rotation, audited dependencies and privacy policies.

No public API is exposed by default.

## Evaluation and benchmarking

### Retrieval evaluation dataset

The controlled authored corpus includes:

- 10 short documents
- 50 labeled answerable questions
- 10 development questions
- 40 holdout questions
- 2 additional no-evidence questions

The first question per document belongs to the development split. The remaining four belong to the holdout split.

Labels identify one relevant passage per document and are not independently reviewed.

This is not a public benchmark or representative production corpus. To extend the evaluation, add independently reviewed public-domain or licensed passages and relevance sets.

The current evaluation script expects one chunk per fixture. No automatic tuning is performed.

### Retrieval configurations

Three retrieval strategies are evaluated through four experimental configurations:

| Configuration | Retrieval strategy |
| --- | --- |
| Exact semantic | Exact nearest-neighbor search |
| Indexed semantic | HNSW approximate nearest-neighbor search |
| Keyword | PostgreSQL full-text search |
| Hybrid | Semantic and keyword retrieval with RRF |

Evaluation reports provide separate aggregate metrics for:

- All 50 labeled questions
- 10 development questions
- 40 holdout questions

The two unsupported questions are reported separately and excluded from aggregate relevance metrics.

### Evaluation metrics

For relevant set R:

- Recall@K = |retrieved intersect R| / |R|
- Precision@K = hits / K
- Hit Rate@K = fraction of queries with at least one relevant result
- MRR = average reciprocal rank of the first relevant result

Recall@5 measures the fraction of relevant results retrieved in the first five positions.

MRR (Mean Reciprocal Rank) measures how highly the first relevant result is ranked.

Unsupported questions are not scored as zero recall.

Exact-versus-ANN retrieval overlap measures agreement with exact search, not semantic relevance or answer correctness.

Citation support requires human review. For each selected question, mark individual claims as supported or unsupported by the cited passages and verify citation ID correctness. No independent review was conducted.

### Synthetic ingestion benchmark

The synthetic benchmark workload supports up to 10,000 documents, each containing 12 sections.

The expanded ingestion benchmark processes 10,000 synthetic documents into 60,000 mock vector embeddings through the asynchronous ingestion pipeline.

The benchmark records:

- Number of uploaded documents
- Actual indexed chunk count
- Ingestion duration
- Document throughput
- Chunk throughput
- Embedding dimensions
- Database version and settings

Mock embeddings use deterministic token hashes and make no external API calls. Mock answers are excerpts.

Mock workloads isolate infrastructure and database performance from external AI provider latency and cost. They do not measure real-world semantic quality or paid-model throughput.

### Vector retrieval benchmark

Exact nearest-neighbor search and HNSW approximate nearest-neighbor search are compared using equivalent corpus and query configurations.

Benchmark top-K is configurable through BENCH_TOP_K, with a default of 10 for vector performance and retrieval overlap comparisons.

The benchmark reports:

- Exact search latency percentiles
- HNSW search latency percentiles
- Database retrieval stage latency
- End-to-end HTTP response latency
- Percentage reduction in p95 latency
- Exact-versus-HNSW retrieval overlap
- PostgreSQL EXPLAIN JSON execution plans

Database retrieval and HTTP response latency are reported independently.

The expanded benchmark results are:

| Metric | Result |
| --- | ---: |
| Synthetic documents | 10,000 |
| Indexed mock embeddings | 60,000 |
| Embedding dimensions | 768 |
| p95 database retrieval latency reduction | 93% |
| Top-10 retrieval overlap with exact search | 96% |

The percentage reduction in p95 latency is calculated as:

    100 * (exactP95 - indexedP95) / exactP95

Top-K retrieval overlap is calculated as the intersection of exact and approximate retrieved result IDs divided by the number of exact results, averaged across comparison queries.

Execution plan validation checks that the sampled indexed plan uses the HNSW index and the sampled exact plan does not.

The same query sequence is used for matched latency comparisons. Cache-disabled means application caching is disabled, not that operating system or PostgreSQL buffers are cold.

Workloads are sequential unless explicitly configured otherwise. Warm-up and ordering effects remain; repeat and alternate workloads when making stronger performance claims.

Latency percentiles use the nearest-rank method. The default 30 samples are too few for strong p99 inference.

Reported improvements are controlled benchmark observations, not claims of statistical significance.

### Benchmark configuration

The benchmark supports configurable workload parameters:

| Variable | Purpose |
| --- | --- |
| BENCH_DOCS | Number of synthetic documents |
| BENCH_REPS | Number of latency repetitions |
| BENCH_CONCURRENCY | Concurrent benchmark requests |
| BENCH_TOP_K | Number of retrieved results |

The top-K setting is recorded in benchmark reports to make retrieval comparisons reproducible.

### Gemini caching benchmark

The real end-to-end Gemini smoke benchmark uses:

- Three uncached requests
- One cache-priming request
- Five warm-cache requests
- Two unsupported questions

The benchmark measures mean end-to-end HTTP response latency and checks cache-hit behavior.

| Metric | Mean latency |
| --- | ---: |
| Uncached Gemini request | 2.1 seconds |
| Repeated request with warm response cache | 8 ms |
| Mean latency reduction | Approximately 99.62% |

Warm-cache requests bypass redundant retrieval and generation.

The measured improvement reflects response caching rather than faster Gemini inference.

This is a controlled repeated-query smoke benchmark, not a statistically robust latency evaluation or a production-scale workload.

Provider latency can vary depending on network conditions, quota, model, prompt complexity and service availability.

### Load testing and reproducibility

k6 uses fixed virtual users in a closed-loop workload. It runs a separate single-document workload and records HTTP metrics and check thresholds.

Benchmark reports include actual chunk count, database settings, embedding dimensions, sample counts, latency percentiles, throughput, cache hit rates, ingestion durations, execution plans, retrieval overlap and matched configuration comparisons.

Raw reports retain evidence and failures. Compare only like-for-like workloads.

There is no automatic power analysis or hardware-independent service-level agreement.

All reported benchmark results are specific to their respective controlled workloads and execution environments.