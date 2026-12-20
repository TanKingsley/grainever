-- 移除早期为界面预览写入的示例（mock）碎片，保留用户真实记录
DELETE FROM fragments
WHERE user_id = '00000000-0000-0000-0000-000000000001'
  AND (client_id LIKE 'dev-seed-%' OR client_id IS NULL);
