# DocuMind — Hybrid Retrieval and RAG Engine

DocuMind is a document intelligence platform that enables users to upload, index, search and query documents using natural language.

It combines semantic vector search, PostgreSQL full-text search and Reciprocal Rank Fusion (RRF) to retrieve relevant passages and generate citation-backed answers using Gemini.

## Features

- Asynchronous document ingestion using BullMQ.
- SHA-256-based document deduplication.
- Transactional document indexing.
- Semantic similarity search using pgvector and HNSW.
- PostgreSQL full-text keyword search.
- Hybrid retrieval using Reciprocal Rank Fusion.
- Citation-backed Retrieval-Augmented Generation (RAG).
- Document-level authorization.
- Version-aware Redis caching.
- Document reindexing and deletion.
- Automated tests and performance benchmarks.
- Configurable mock and Gemini AI providers.

## Tech Stack

| Component | Technology |
| --- | --- |
| Frontend | React.js |
| Backend | Node.js, Express.js |
| Database | PostgreSQL |
| Vector Search | pgvector, HNSW |
| Caching | Redis |
| Job Processing | BullMQ |
| AI Integration | Google Gemini API |
| Authentication | JWT |
| Containerization | Docker |
| Testing | Jest, k6 |
| CI | GitHub Actions |

## System Architecture

    React Frontend
          |
      Express API
          |
          +------ PostgreSQL + pgvector
          |
          +------ Redis Cache
          |
          +------ BullMQ Queue
                       |
                  Indexing Worker
                       |
                  AI Provider

## Document Ingestion Pipeline

1. Authenticate the user and validate the uploaded file.
2. Generate a SHA-256 content hash.
3. Check for duplicate documents belonging to the user.
4. Store document metadata and content in PostgreSQL.
5. Schedule an asynchronous indexing job using BullMQ.
6. Parse the document and split it into overlapping chunks.
7. Generate vector embeddings in batches.
8. Insert chunks and embeddings transactionally.
9. Mark the document as ready.
10. Update the corpus revision for cache invalidation.

Generation identifiers and worker claim tokens prevent outdated jobs
from publishing stale document versions.

## Retrieval Pipeline

DocuMind supports three retrieval strategies.

### Semantic Search

Uses vector similarity and cosine distance to identify semantically
relevant passages.

Supports exact nearest-neighbor search and HNSW approximate
nearest-neighbor search.

### Keyword Search

Uses PostgreSQL full-text search with GIN indexes to retrieve
lexically relevant passages.

### Hybrid Search

Combines semantic and keyword rankings through Reciprocal Rank
Fusion (RRF).

The fusion score is calculated as:

    RRF(d) = sum(1 / (k + rank(d)))

Rank-based fusion avoids directly comparing incompatible semantic
and keyword relevance scores.

## Citation-Backed RAG

Retrieved passages are supplied to Gemini as bounded context for
answer generation.

The system validates returned citation identifiers against the
retrieved source passages and preserves document references.

Citation validation establishes identifier correctness, not
independent factual entailment.

Document ownership is enforced during retrieval.

## Redis Caching

DocuMind uses Redis for query embedding and response caching.

Response cache keys incorporate user identity, corpus revision,
model and retrieval configuration.

Document updates invalidate outdated cached responses through
corpus revision changes.

Warm response-cache hits bypass redundant retrieval and generation.

## Performance and Retrieval Evaluation

### Asynchronous Ingestion

The ingestion benchmark exercises the asynchronous document
processing pipeline using synthetic documents and mock embeddings.

| Metric | Result |
| --- | ---: |
| Synthetic documents processed | 10,000 |
| Mock vector embeddings indexed | 60,000 |
| Average embeddings per document | 6 |
| Embedding dimensions | 768 |

### HNSW Vector Search

The vector retrieval benchmark compares exact nearest-neighbor
search against HNSW approximate nearest-neighbor search.

| Metric | Result |
| --- | ---: |
| Vector corpus size | 60,000 |
| p95 database retrieval latency reduction | 93% |
| Top-10 overlap with exact search | 96% |

Sampled PostgreSQL execution plans are validated to confirm HNSW
usage during indexed search and its absence during exact search.

Top-10 overlap measures agreement with exact nearest-neighbor
results rather than semantic relevance or answer accuracy.

### Hybrid Retrieval Evaluation

Three retrieval strategies are evaluated through four configurations:

- Exact semantic search.
- HNSW semantic search.
- Keyword search.
- Hybrid RRF search.

The controlled evaluation dataset contains:

| Dataset component | Count |
| --- | ---: |
| Source documents | 10 |
| Labeled queries | 50 |
| Development queries | 10 |
| Holdout queries | 40 |
| Additional unsupported queries | 2 |

Evaluation metrics include:

- Recall@5
- Mean Reciprocal Rank (MRR)
- Precision@5
- Hit Rate@5
- Database retrieval latency
- End-to-end HTTP latency

Development, holdout and combined labeled-query metrics are reported
separately.

The evaluation compares retrieval strategies without assuming that
hybrid retrieval always performs best.

### Gemini Response Caching

| Metric | Mean latency |
| --- | ---: |
| Uncached Gemini request | 2.1 seconds |
| Warm response-cache request | 8 ms |
| Mean latency reduction | Approximately 99.62% |

The controlled benchmark consists of three uncached requests,
one cache-priming request and five warm-cache requests.

The improvement comes from bypassing redundant retrieval and
generation rather than accelerating Gemini inference.

### Benchmark Scope

These results represent controlled benchmark workloads rather than
production service-level guarantees.

Synthetic documents and mock embeddings measure infrastructure
performance, not real-world semantic quality.

The retrieval evaluation uses authored fixtures whose relevance
labels have not been independently reviewed.

Gemini response latency depends on model, network conditions,
prompt complexity and provider availability.

## Getting Started

### Prerequisites

- Docker Desktop or Docker Engine with Docker Compose
- Git
- Gemini API key for real AI generation (optional)

### Environment Configuration

Copy `.env.example` to `.env`.

For Windows PowerShell:

    Copy-Item .env.example .env

For Linux or macOS:

    cp .env.example .env

Configure a suitable JWT secret before using the application.

The default mock provider allows local testing without external
AI API calls.

To use Gemini, configure the following environment variables:

    AI_PROVIDER=gemini
    GEMINI_API_KEY=your_api_key
    EMBED_MODEL=gemini-embedding-001
    GEN_MODEL=your_available_generation_model

Do not commit API keys or local secrets.

### Start the Application

    docker compose up --build -d

Open the frontend:

    http://localhost:8081

### Stop the Application

    docker compose down

## API Reference

All endpoints are prefixed with `/api`.

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | /health | Health check |
| POST | /documents | Upload a document |
| GET | /documents | List documents |
| GET | /documents/:id | Get document metadata |
| POST | /documents/:id/reindex | Reindex a document |
| DELETE | /documents/:id | Delete a document |
| POST | /search | Retrieve relevant passages |
| POST | /ask | Generate citation-backed answers |

Authenticated endpoints require a Bearer JWT.

## Testing and Benchmarking

The repository includes:

- Offline unit tests.
- Integration tests using Jest.
- Synthetic ingestion benchmarks.
- Exact-versus-HNSW retrieval comparisons.
- Retrieval quality evaluation.
- Gemini end-to-end smoke testing.
- k6 HTTP load testing.

Benchmark configuration supports the following environment variables:

| Variable | Purpose |
| --- | --- |
| BENCH_DOCS | Number of synthetic documents |
| BENCH_REPS | Number of benchmark repetitions |
| BENCH_CONCURRENCY | Concurrent requests |
| BENCH_TOP_K | Number of retrieved results |

Benchmarks should be executed against an isolated test stack.

## Repository Structure

    DocuMind/
    ├── src/
    │   ├── app.js
    │   ├── config.js
    │   ├── core.js
    │   ├── db.js
    │   ├── ingest.js
    │   ├── parser.js
    │   ├── provider.js
    │   ├── retrieval.js
    │   ├── server.js
    │   └── worker.js
    ├── db/
    ├── frontend/
    ├── fixtures/
    ├── scripts/
    ├── tests/
    ├── docs/
    ├── compose.yaml
    ├── compose.test.yaml
    ├── Dockerfile
    └── README.md

## Engineering Documentation

See [Engineering Reference](docs/ENGINEERING.md) for detailed
information about architecture, consistency guarantees, database
schema, indexing, retrieval algorithms, caching, security
considerations and benchmark methodology.

## Limitations

- Controlled evaluation dataset with limited diversity.
- Mock embeddings do not represent real semantic quality.
- Approximate vector retrieval may miss relevant candidates.
- Citation identifier validation does not eliminate hallucinations.
- No OCR support for scanned documents.
- Local deployment is not hardened for production use.
- Cache failures currently fail the request rather than falling
  back to uncached processing.