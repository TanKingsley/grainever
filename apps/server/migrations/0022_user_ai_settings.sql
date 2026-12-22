-- AI 模型配置改为按用户保存在 user_settings（ai.* 前缀）。
-- 把旧版全局 settings 表中的配置迁移给开发种子用户，避免本地已有配置丢失。
INSERT INTO user_settings (user_id, key, value, updated_at)
SELECT '00000000-0000-0000-0000-000000000001', 'ai.' || key, value, updated_at
FROM settings
WHERE key IN (
    'chat.base', 'chat.key', 'chat.model',
    'embed.base', 'embed.key', 'embed.model',
    'asr.base', 'asr.key', 'asr.model',
    'vision.base', 'vision.key', 'vision.model'
)
ON CONFLICT (user_id, key) DO NOTHING;
