-- 拾穗 · 初始表结构
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE users (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email        TEXT UNIQUE,
    phone        TEXT UNIQUE,
    display_name TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE devices (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    platform     TEXT NOT NULL CHECK (platform IN ('macos', 'windows', 'ios', 'android', 'web')),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 每一条碎片（语音 / 文字 / 图片 / 链接）
CREATE TABLE fragments (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id   UUID REFERENCES devices(id) ON DELETE SET NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('voice', 'text', 'image', 'link')),
    status      TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'done', 'failed')),
    raw_text    TEXT NOT NULL DEFAULT '',            -- 原始转写 / 原文，永远保留
    content     TEXT NOT NULL,                       -- AI 去掉口癖后的整理文本
    cat         TEXT CHECK (cat IN ('proj', 'think', 'know', 'todo')),
    topic       TEXT,
    tags        TEXT[] NOT NULL DEFAULT '{}',
    due_at      TIMESTAMPTZ,
    due_label   TEXT,
    done        BOOLEAN NOT NULL DEFAULT FALSE,      -- 待办是否完成
    source      TEXT NOT NULL DEFAULT '手机',        -- 手机 / 电脑 / 宠物 / 选中即送 ...
    meta        JSONB NOT NULL DEFAULT '{}'::jsonb,  -- 音频、图片、链接等附加信息
    client_id   TEXT,                                -- 客户端生成的幂等 id，离线同步用
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at  TIMESTAMPTZ,
    UNIQUE (user_id, client_id)
);

CREATE INDEX idx_fragments_sync ON fragments (user_id, updated_at DESC);
CREATE INDEX idx_fragments_cat ON fragments (user_id, cat) WHERE deleted_at IS NULL;
CREATE INDEX idx_fragments_tags ON fragments USING GIN (tags);
CREATE INDEX idx_fragments_content_trgm ON fragments USING GIN (content gin_trgm_ops);

-- 语义检索向量表见 0003_pgvector_optional.sql（需要 pgvector 扩展）

-- 每周沉淀报告
CREATE TABLE weekly_reports (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    week_start   DATE NOT NULL,
    week_end     DATE NOT NULL,
    summary      JSONB NOT NULL DEFAULT '{}'::jsonb,
    generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, week_start)
);

-- 登录验证码（邮箱 / 手机，第一版只存哈希）
CREATE TABLE otp_codes (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    target      TEXT NOT NULL,
    code_hash   TEXT NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER fragments_touch_updated_at
    BEFORE UPDATE ON fragments
    FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
