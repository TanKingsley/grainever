-- 主题别名映射：合并主题后记录旧名称 -> 规范主题，供后续 AI 打标归一化复用
CREATE TABLE IF NOT EXISTS topic_aliases (
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    alias      TEXT NOT NULL,
    canonical  TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, alias)
);
CREATE INDEX IF NOT EXISTS idx_topic_aliases_canonical
    ON topic_aliases (user_id, lower(canonical));
