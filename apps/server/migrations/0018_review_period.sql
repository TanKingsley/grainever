-- 昨日/上周重温周期信息（周一生成上周回顾）
ALTER TABLE daily_reviews ADD COLUMN IF NOT EXISTS period_kind TEXT NOT NULL DEFAULT 'daily';
ALTER TABLE daily_reviews ADD COLUMN IF NOT EXISTS range_start DATE;
ALTER TABLE daily_reviews ADD COLUMN IF NOT EXISTS range_end DATE;
