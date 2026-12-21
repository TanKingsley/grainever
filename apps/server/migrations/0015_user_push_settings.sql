-- 每用户独立设置表（先用于推送配置，避免多账号共享 Webhook / 邮箱等个人信息）
CREATE TABLE IF NOT EXISTS user_settings (
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    value      TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key)
);

-- 把旧版本全局 settings 中的 push.* 迁移给开发账号
INSERT INTO user_settings (user_id, key, value, updated_at)
SELECT u.id, s.key, s.value, s.updated_at
FROM settings s
JOIN users u ON u.id = '00000000-0000-0000-0000-000000000001'::uuid
WHERE s.key LIKE 'push.%'
ON CONFLICT (user_id, key) DO NOTHING;

DELETE FROM settings s
WHERE s.key LIKE 'push.%'
  AND EXISTS (SELECT 1 FROM users WHERE id = '00000000-0000-0000-0000-000000000001'::uuid);
