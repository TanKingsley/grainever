-- 防遗忘间隔重温：打开统计 + 重温状态 + 每日精选记录
ALTER TABLE fragments ADD COLUMN IF NOT EXISTS opened_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fragments ADD COLUMN IF NOT EXISTS last_opened_at TIMESTAMPTZ;
ALTER TABLE fragments ADD COLUMN IF NOT EXISTS review_state TEXT NOT NULL DEFAULT 'active';
ALTER TABLE fragments ADD COLUMN IF NOT EXISTS review_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fragments ADD COLUMN IF NOT EXISTS last_reviewed_at TIMESTAMPTZ;
ALTER TABLE fragments ADD COLUMN IF NOT EXISTS next_review_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_fragments_review_pool
    ON fragments (user_id, review_state)
    WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS daily_reviews (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day         DATE NOT NULL,
    fragment_id UUID NOT NULL REFERENCES fragments(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL DEFAULT 0,
    feedback    TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, day, fragment_id)
);
CREATE INDEX IF NOT EXISTS idx_daily_reviews_user_day ON daily_reviews (user_id, day);
