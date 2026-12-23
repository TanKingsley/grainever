-- 清理历史重复登记的设备（同用户、同名称、同平台只保留最近活跃的一条）
DELETE FROM devices d
USING devices keep
WHERE d.user_id = keep.user_id
  AND d.name = keep.name
  AND d.platform = keep.platform
  AND (
      keep.last_seen_at > d.last_seen_at
      OR (keep.last_seen_at = d.last_seen_at AND keep.id < d.id)
  );
