-- AI 加工扩展字段：一句话摘要、关键实体
ALTER TABLE fragments ADD COLUMN IF NOT EXISTS summary TEXT;
ALTER TABLE fragments ADD COLUMN IF NOT EXISTS entities TEXT[] NOT NULL DEFAULT '{}';
