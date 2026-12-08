# DocuMind

Document search and question answering with Node.js, PostgreSQL, pgvector, Redis and Gemini. Upload documents, compare keyword and semantic search, and ask questions with citations to retrieved passages.

## Features

- Background ingestion using BullMQ, with SHA-256 deduplication, retries and transactional chunk indexing.
- Semantic search with HNSW or exact cosine search, PostgreSQL full-text search, and hybrid retrieval using reciprocal rank fusion (RRF).
- Gemini embeddings (768 dimensions) and citation-backed answers.
- User-scoped documents and revision-aware Redis caching.
- React interface for upload, ingestion status, search and question answering.

## Architecture

```mermaid
flowchart TD
    UI[React UI] --> API[Express API]
    API --> DB[(PostgreSQL + pgvector)]
    API --> Q[BullMQ queue]
    Q --> W[Ingestion worker]
    W --> G[Gemini embeddings]
    W --> DB
    API --> R[Redis cache]
    API --> A[Gemini answer generation]
```

Uploads are stored in PostgreSQL. A worker extracts text, splits it into overlapping chunks and embeds them. Chunks become searchable only after the indexing transaction commits. At query time, the API retrieves relevant passages, optionally fuses ranked lists, and passes the selected context to Gemini. Cached answers are scoped to the user, document revision, model and retrieval settings.

## Results

Local synthetic benchmark: 500 documents, 3,000 chunks, 768-dimensional mock vectors, PostgreSQL 16 and pgvector 0.8.0. AMD Ryzen 7 4800H; 100 sequential requests per exact/indexed comparison, application cache disabled.

| Metric | Exact search | HNSW |
| --- | ---: | ---: |
| Database retrieval p95 | 20.66 ms | 3.45 ms |
| HTTP search p95 | 25.47 ms | 7.70 ms |

HNSW reduced database p95 by 83.3%; the index was confirmed in the query plan. Mean top-5 overlap with exact search was 88.7%. This measures agreement with exact search, not relevance accuracy.

Real Gemini embedding evaluation on 40 scored questions over 10 self-authored documents (before the final keyword-query optimization):

| Retrieval | Recall@5 | MRR |
| --- | ---: | ---: |
| Semantic | 100% | 1.000 |
| Keyword | 97.5% | 0.946 |
| Hybrid | 100% | 0.988 |

These are controlled fixtures with one labeled relevant document per question, not an independent public benchmark or a measure of answer accuracy. See `fixtures/corpus.json` and `scripts/evaluate.js`.

A subsequent real Gemini smoke run reported 11/11 successful checks, including two unsupported questions. Mean latency was 2.03 s for three uncached requests and 6.58 ms for five warm repeats of the same question. The warm response cache bypassed embedding, retrieval and generation. This is a small single-document experiment, not a general latency benchmark.

## Getting started

Requires Docker Desktop with Linux containers. In PowerShell:

```powershell
git clone https://github.com/anonymatee/DocuMind.git
cd DocuMind
Copy-Item .env.example .env
```

Set a random `JWT_SECRET` in `.env`. To use Gemini, set `AI_PROVIDER=gemini`, add your own `GEMINI_API_KEY`, and choose available models for `EMBED_MODEL` and `GEN_MODEL`. The real smoke run used `gemini-embedding-001` and `gemini-3.5-flash-lite`. The default mock provider requires no key and returns excerpts using deterministic lexical hash vectors; it is not a semantic model or LLM.

```powershell
docker compose up -d --build --wait
```

Open http://localhost:8080 (or the host port configured in `compose.yaml`, e.g. 8081). Register, upload `fixtures/sample.txt`, wait for Ready, and ask about the reactor warmup duration. Use Inspect retrieval to compare methods.

When switching providers or embedding models, recreate both API and worker containers and reindex existing documents. Stop with `docker compose down` to retain local data.

## API

All routes are prefixed with `/api`. Except health and registration/login, requests require a Bearer JWT.

| Method | Route | Purpose |
| --- | --- | --- |
| POST | `/auth/register`, `/auth/login` | Account and token |
| GET | `/health` | Service health |
| GET / POST | `/documents` | List or upload documents |
| GET / DELETE | `/documents/:id` | Status or delete |
| POST | `/documents/:id/reindex` | Reindex document |
| POST | `/search` | Retrieve passages |
| POST | `/ask` | Generate a cited answer |

## Tests and benchmarks

```powershell
powershell -ExecutionPolicy Bypass -File .\validate.ps1 test
powershell -ExecutionPolicy Bypass -File .\validate.ps1 experiments
powershell -ExecutionPolicy Bypass -File .\validate.ps1 evaluate
$env:BENCH_DOCS='500'; $env:BENCH_REPS='100'; $env:BENCH_CONCURRENCY='10'
powershell -ExecutionPolicy Bypass -File .\validate.ps1 benchmark
```

These commands use a disposable Compose project (`documind-validation`) with mock AI, real PostgreSQL and Redis. Run sequentially; each run recreates the validation volumes and writes reports locally. Do not use that project name for your application data. CI runs unit and integration tests and the frontend build.

With Gemini configured in the application stack, run `docker compose run --rm -T api npm run evaluate` for real embedding evaluation or `docker compose run --rm -T api node scripts/real-e2e.js` for an answer/cache smoke test. These use the API and may incur charges. Raw reports and credentials are excluded from Git.

## Limitations

Supports text PDFs, TXT, Markdown and CSV as text; no OCR or spreadsheet analytics. Citations are checked against retrieved passage IDs, not independently verified for factual entailment. Gemini can still make mistakes. Local deployment only; public deployment would require additional security, privacy and operational controls.

See [engineering notes](docs/ENGINEERING.md) for indexing, consistency and retrieval details.
