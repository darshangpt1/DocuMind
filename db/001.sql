CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL, password_hash text NOT NULL, revision bigint NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS documents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, title text NOT NULL, content_hash text NOT NULL, file_type text NOT NULL, content bytea NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','ready','failed')), generation integer NOT NULL DEFAULT 1, claim uuid, progress integer NOT NULL DEFAULT 0, error text, model text, chunk_count integer NOT NULL DEFAULT 0, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), UNIQUE(owner_id,content_hash));
CREATE INDEX IF NOT EXISTS documents_owner_status ON documents(owner_id,status);
CREATE TABLE IF NOT EXISTS chunks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), document_id uuid NOT NULL REFERENCES documents ON DELETE CASCADE, generation integer NOT NULL, ordinal integer NOT NULL, page integer, text text NOT NULL, embedding vector(768) NOT NULL, search_text tsvector GENERATED ALWAYS AS (to_tsvector('simple',text)) STORED, UNIQUE(document_id,generation,ordinal));
CREATE INDEX IF NOT EXISTS chunks_document ON chunks(document_id,generation);
CREATE INDEX IF NOT EXISTS chunks_fts ON chunks USING gin(search_text);
CREATE INDEX IF NOT EXISTS chunks_hnsw ON chunks USING hnsw(embedding vector_cosine_ops) WITH (m=16,ef_construction=64);

-- English stemming and stop-word removal; expression index works with existing rows.
CREATE INDEX IF NOT EXISTS chunks_fts_english ON chunks USING gin(to_tsvector('english'::regconfig,text));

-- Materialize English lexemes for ranking as well as indexing. Existing rows
-- are populated by PostgreSQL; no embedding regeneration is required.
ALTER TABLE chunks ADD COLUMN IF NOT EXISTS search_text_english tsvector
 GENERATED ALWAYS AS (to_tsvector('english'::regconfig,text)) STORED;
CREATE INDEX IF NOT EXISTS chunks_fts_english_stored ON chunks USING gin(search_text_english);
