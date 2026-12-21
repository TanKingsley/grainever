-- 用户资料：头像与密码（密码使用 PBKDF2-SHA256 哈希存储）
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
