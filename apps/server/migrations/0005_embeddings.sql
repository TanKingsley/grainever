-- 语义检索向量（不依赖 pgvector，float 数组即可；个人规模在服务端算余弦相似度足够快）
-- 未来启用 pgvector 时可迁移到 fragment_embeddings 的 vector 列 + HNSW 索引。
CREATE TABLE embeddings (
    fragment_id UUID PRIMARY KEY REFERENCES fragments(id) ON DELETE CASCADE,
    model       TEXT NOT NULL,
    dim         INT NOT NULL,
    vec         DOUBLE PRECISION[] NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
