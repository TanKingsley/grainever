-- 语义检索向量表（bge-m3 等 1024 维模型；换模型时改维度或分表）。
-- 如果当前 Postgres 没装 pgvector 扩展（例如本地只有官方 postgres:16 镜像），
-- 这里跳过建表，其余功能不受影响；换用 pgvector/pgvector:pg16 镜像后重新跑迁移即可补建。
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
        CREATE EXTENSION IF NOT EXISTS vector;

        CREATE TABLE IF NOT EXISTS fragment_embeddings (
            fragment_id UUID PRIMARY KEY REFERENCES fragments(id) ON DELETE CASCADE,
            model       TEXT NOT NULL,
            embedding   vector(1024) NOT NULL,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        );

        CREATE INDEX IF NOT EXISTS idx_fragment_embeddings_hnsw
            ON fragment_embeddings USING hnsw (embedding vector_cosine_ops);
    ELSE
        RAISE NOTICE 'pgvector 未安装，跳过 fragment_embeddings 建表';
    END IF;
END
$$;
