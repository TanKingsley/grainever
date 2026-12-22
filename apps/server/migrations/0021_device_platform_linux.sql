-- 允许桌面端登记 linux 平台
ALTER TABLE devices DROP CONSTRAINT IF EXISTS devices_platform_check;
ALTER TABLE devices
    ADD CONSTRAINT devices_platform_check
    CHECK (platform IN ('macos', 'windows', 'linux', 'ios', 'android', 'web'));
