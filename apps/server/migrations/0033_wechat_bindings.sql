-- 微信粉丝 openid ↔ 拾穗用户绑定关系（多用户路由）
CREATE TABLE IF NOT EXISTS wechat_bindings (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    channel    TEXT NOT NULL,
    openid     TEXT NOT NULL,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (channel, openid)
);
CREATE INDEX IF NOT EXISTS idx_wechat_bindings_user
    ON wechat_bindings (user_id, created_at DESC);

-- 一次性微信绑定码（在拾穗内生成，用微信发送“绑定 码”完成绑定）
CREATE TABLE IF NOT EXISTS wechat_bind_codes (
    code       TEXT PRIMARY KEY,
    channel    TEXT NOT NULL,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wechat_bind_codes_user
    ON wechat_bind_codes (user_id, channel, created_at DESC);
