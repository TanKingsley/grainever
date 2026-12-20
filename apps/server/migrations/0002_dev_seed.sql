-- 开发期种子用户：鉴权上线前，服务端用 DEV_USER_ID 直接归属到这个用户
INSERT INTO users (id, email, display_name)
VALUES ('00000000-0000-0000-0000-000000000001', 'dev@grainever.local', '开发者')
ON CONFLICT (id) DO NOTHING;
