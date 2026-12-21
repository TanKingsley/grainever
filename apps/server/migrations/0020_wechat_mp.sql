-- 微信公众号消息源：测试号(sandbox) / 个人订阅号(subscription) 双配置槽
CREATE TABLE IF NOT EXISTS wechat_mp_configs (
    channel           TEXT PRIMARY KEY CHECK (channel IN ('sandbox', 'subscription')),
    enabled           BOOLEAN NOT NULL DEFAULT FALSE,
    app_id            TEXT NOT NULL DEFAULT '',
    app_secret        TEXT NOT NULL DEFAULT '',
    token             TEXT NOT NULL DEFAULT '',
    allow_active_push BOOLEAN NOT NULL DEFAULT FALSE,
    bind_user_id      UUID REFERENCES users(id) ON DELETE SET NULL,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO wechat_mp_configs (channel, allow_active_push) VALUES ('sandbox', TRUE) ON CONFLICT DO NOTHING;
INSERT INTO wechat_mp_configs (channel, allow_active_push) VALUES ('subscription', FALSE) ON CONFLICT DO NOTHING;
