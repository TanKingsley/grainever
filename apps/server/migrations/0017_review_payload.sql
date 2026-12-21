-- 昨日重温：模型梳理后的结构化内容（标题 / 凝练要点 / 入选理由 / 重要性）
ALTER TABLE daily_reviews ADD COLUMN IF NOT EXISTS payload JSONB NOT NULL DEFAULT '{}'::jsonb;
