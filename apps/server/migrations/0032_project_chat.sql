CREATE TABLE IF NOT EXISTS project_chat_messages (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id    UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    role          TEXT NOT NULL,
    content       TEXT NOT NULL,
    sources       JSONB NOT NULL DEFAULT '[]',
    answer_source TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_chat_project
    ON project_chat_messages (project_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_project_chat_user
    ON project_chat_messages (user_id, created_at DESC);
