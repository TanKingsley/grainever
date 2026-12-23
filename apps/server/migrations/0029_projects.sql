-- 项目：用户侧稳定的聚合容器（与模型生成的主题/标签分离）
CREATE TABLE IF NOT EXISTS projects (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    aliases     TEXT[] NOT NULL DEFAULT '{}',
    color       TEXT NOT NULL DEFAULT '#2F6B5F',
    description TEXT NOT NULL DEFAULT '',
    archived_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_user_name
    ON projects (user_id, lower(name));
CREATE INDEX IF NOT EXISTS idx_projects_user ON projects (user_id, created_at);

ALTER TABLE fragments
    ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES projects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_fragments_user_project ON fragments (user_id, project_id);
