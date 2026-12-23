-- 邮箱验证码用途：reset=找回/重置密码（历史 login 用于旧版验证码登录）
ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'login';
CREATE INDEX IF NOT EXISTS idx_otp_target_purpose ON otp_codes (target, purpose, created_at DESC);
