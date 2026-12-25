-- 邀请制注册：一次性邀请链接（数据库只保存 token 哈希）
CREATE TABLE IF NOT EXISTS account_invites (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    inviter_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email           TEXT NOT NULL,
    token_hash      TEXT NOT NULL UNIQUE,
    expires_at      TIMESTAMPTZ NOT NULL,
    used_at         TIMESTAMPTZ,
    used_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    revoked_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_account_invites_inviter
    ON account_invites (inviter_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_account_invites_email
    ON account_invites (lower(email), created_at DESC);
