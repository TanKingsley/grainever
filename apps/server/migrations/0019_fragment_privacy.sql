-- 局部敏感内容保护：私密碎片不参与 AI 加工 / 向量 / 检索 / 报告 / 重温
ALTER TABLE fragments ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_fragments_private_pool
    ON fragments (user_id, is_private)
    WHERE deleted_at IS NULL;
