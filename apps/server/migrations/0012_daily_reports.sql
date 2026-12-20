-- 报告支持日报与周报：同一张表用 period_type 区分
ALTER TABLE weekly_reports ADD COLUMN IF NOT EXISTS period_type TEXT NOT NULL DEFAULT 'weekly';
ALTER TABLE weekly_reports DROP CONSTRAINT IF EXISTS weekly_reports_user_id_week_start_key;
ALTER TABLE weekly_reports ADD CONSTRAINT weekly_reports_user_period_key UNIQUE (user_id, period_type, week_start);
CREATE INDEX IF NOT EXISTS idx_reports_user_period ON weekly_reports (user_id, period_type, week_start DESC);
