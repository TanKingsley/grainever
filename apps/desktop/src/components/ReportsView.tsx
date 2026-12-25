import { useEffect, useState } from 'react';
import { api, fileUrl, getApiBase, type MeResponse, type PushResult, type ReviewDigest, type WeeklyReport } from '../lib/api';
import { Icon } from './Icon';
import { fmtDate, fmtTime } from './ui';
import ReportPoster from './ReportPoster';
import ReviewCard from './ReviewCard';

const CHANNEL_LABEL: Record<string, string> = { feishu: '飞书', dingtalk: '钉钉', wecom: '企业微信', email: '邮箱' };

export default function WeeklyView({
  me,
  onOpenAuth,
  onOpenFragment,
}: {
  me: MeResponse | null;
  onOpenAuth: () => void;
  onOpenFragment: (id: string, review?: ReviewDigest | null) => void;
}) {
  const [reportType, setReportType] = useState<'daily' | 'weekly'>('daily');
  const [reports, setReports] = useState<WeeklyReport[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [pushResults, setPushResults] = useState<PushResult[]>([]);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);

  const pad = (n: number) => String(n).padStart(2, '0');
  const fmtDateStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();
  // 日报：报告的是「昨天」的完整一天；周报：本周一
  const yesterdayStr = fmtDateStr(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1));
  const mondayStr = (() => {
    const mon = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
    return fmtDateStr(mon);
  })();
  const currentStart = reportType === 'daily' ? yesterdayStr : mondayStr;

  // 仅加载已有报告，不在打开页面时即时调用模型生成（由定时任务或手动按钮触发）
  const load = async (type: 'daily' | 'weekly') => {
    setLoading(true);
    try {
      const list = (await api.listReports(type)).filter((r) => (r.period_type ?? 'weekly') === type);
      setReports(list);
      const cur = list.find((r) => r.week_start === currentStart);
      setSelectedId(cur?.id ?? list[0]?.id ?? null);
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载报告失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSelectedId(null);
    setPushResults([]);
    void load(reportType);
  }, [reportType]);


  const regenerate = async () => {
    if (generating) return;
    setGenerating(true);
    setErr('');
    try {
      // 日报生成「昨天」的完整日报；周报生成本周周报
      if (reportType === 'daily') await api.generateReport('daily', yesterdayStr);
      else await api.generateReport('weekly');
      await load(reportType);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '生成失败');
      setGenerating(false);
    }
  };

  const selected = reports.find((r) => r.id === selectedId) ?? null;
  const isLlm = selected?.summary?.digest_source === 'llm';
  const isDailyReport = (selected?.period_type ?? reportType) === 'daily';

  const pushReport = async () => {
    if (!selected || pushing) return;
    setErr('');
    setPushing(true);
    setPushResults([]);
    try {
      // 推送到「设置 → 报告推送」里启用且已配置的所有通道
      const res = await api.pushWeeklyReport(selected.id);
      setPushResults(res.results);
      if (!res.results.length) {
        setErr('没有可用的推送通道：请到「设置 → 报告推送」配置并启用至少一个通道');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '推送失败');
    } finally {
      setPushing(false);
    }
  };

  const copyShare = async () => {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(`${getApiBase()}/r/${selected.id}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* 忽略 */
    }
  };

  const periodText = selected
    ? isDailyReport
      ? selected.week_start
      : `${selected.week_start} ~ ${selected.week_end}`
    : reportType === 'daily'
      ? '每天一份当日沉淀报告'
      : '每周一份本周沉淀报告';

  const weekdayLabel = (d: string) => '周' + '日一二三四五六'[new Date(`${d}T00:00:00`).getDay()];
  const weekNumOf = (d: string) => {
    const dt = new Date(`${d}T00:00:00`);
    const t = new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()));
    const dayNum = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return Math.ceil(((Number(t) - Number(yearStart)) / 86400000 + 1) / 7);
  };
  const monthGroups: { ym: string; items: WeeklyReport[] }[] = [];
  for (const r of reports) {
    const ym = r.week_start.slice(0, 7);
    let g = monthGroups.find((x) => x.ym === ym);
    if (!g) {
      g = { ym, items: [] };
      monthGroups.push(g);
    }
    g.items.push(r);
  }

  return (
    <>
      <div className="dk-top" style={{ paddingBottom: 12 }}>
        <div>
          <h1>报告</h1>
          <div className="sub">
            {selected
              ? `${periodText} · 生成于 ${fmtDate(selected.generated_at)} ${fmtTime(selected.generated_at)}`
              : '自动汇总本期碎片 · 生成刊物式沉淀报告'}
          </div>
        </div>

        <div className="report-tabs" style={{ marginLeft: 'auto' }}>
          <span className={reportType === 'daily' ? 'on' : ''} onClick={() => setReportType('daily')}>
            日报
          </span>
          <span className={reportType === 'weekly' ? 'on' : ''} onClick={() => setReportType('weekly')}>
            周报
          </span>
        </div>

        <button
          className="dk-btn ghost"
          disabled={!selected || pushing}
          onClick={() => void pushReport()}
          title="推送到设置里已启用且已配置的平台"
        >
          <Icon name="send" size={13} sw={1.8} />
          {pushing ? '推送中…' : '推送到平台'}
        </button>
        <button className="dk-btn ghost" disabled={generating} onClick={() => void regenerate()}>
          <Icon name="refresh" size={13} sw={1.9} />
          {generating ? '生成中…' : reportType === 'daily' ? '生成昨日日报' : '生成本周周报'}
        </button>
        <div className="dk-avatar" onClick={onOpenAuth} style={{ cursor: 'pointer' }} title={me ? '管理账户' : '点击登录'}>{me?.user.avatar_url ? <img className="dk-avatar-img" src={fileUrl(me.user.avatar_url)} alt="头像" /> : (me?.user.display_name || '拾').slice(0, 1)}</div>
      </div>

      {err && <div className="dk-error">{err}</div>}

      <div className="report-body">
        <aside className="report-timeline">
          <div className="rt-head">
            <span>{reportType === 'daily' ? '日报时间线' : '周报时间线'}</span>
            <em>{reports.length} 份</em>
          </div>
          <div className="rt-list">
            {loading && !reports.length && <div className="rt-empty">加载中…</div>}
            {!loading && !reports.length && (
              <div className="rt-empty">还没有{reportType === 'daily' ? '日报' : '周报'}</div>
            )}
            {monthGroups.map((g) => (
              <div key={g.ym} className="rt-group">
                <div className="rt-month">
                  {g.ym.slice(0, 4)} 年 {Number(g.ym.slice(5, 7))} 月
                </div>
                <div className="rt-items">
                  {g.items.map((r) => {
                    const on = r.id === selectedId;
                    const isCur = r.week_start === currentStart;
                    return (
                      <button
                        key={r.id}
                        className={'rt-item' + (on ? ' on' : '')}
                        onClick={() => setSelectedId(r.id)}
                      >
                        <span className="rt-card">
                          {reportType === 'daily' ? (
                            <span className="rt-row">
                              <span className="rt-day">{Number(r.week_start.slice(8, 10))}</span>
                              <span className="rt-daymeta">
                                <b>{weekdayLabel(r.week_start)}</b>
                                <i>日报</i>
                              </span>
                              {isCur && <em className="rt-badge">昨日</em>}
                            </span>
                          ) : (
                            <span className="rt-row">
                              <span className="rt-week">W{weekNumOf(r.week_start)}</span>
                              <span className="rt-daymeta">
                                <b>
                                  {fmtDate(r.week_start)} – {fmtDate(r.week_end)}
                                </b>
                                <i>周报</i>
                              </span>
                              {isCur && <em className="rt-badge">本周</em>}
                            </span>
                          )}
                          <span className="rt-foot">
                            {fmtDate(r.generated_at)} {fmtTime(r.generated_at)} 生成
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </aside>

        <div className="report-main">
          {pushResults.length > 0 && (
            <div className="report-push-results">
              {pushResults.map((r) => (
                <span key={r.channel} className={'push-chip' + (r.ok ? ' ok' : ' err')}>
                  {r.ok ? '✓' : '✗'} {CHANNEL_LABEL[r.channel] ?? r.channel}：{r.detail}
                </span>
              ))}
            </div>
          )}

          <div className="dk-scroll report-scroll">
            {loading ? (
              <div className="report-skel">
                <div className="sk-line" style={{ width: 220, height: 26 }} />
                <div className="sk-line" style={{ width: '100%', height: 120, marginTop: 16 }} />
                <div className="sk-line" style={{ width: '100%', height: 160 }} />
              </div>
            ) : !selected ? (
              <div className="dk-empty">
                <span className="dk-empty-ic">
                  <Icon name="chart" size={22} color="var(--ink-3)" />
                </span>
                <span className="dk-empty-title">还没有{reportType === 'daily' ? '日报' : '周报'}</span>
                <span className="dk-empty-sub">
                  {reportType === 'daily'
                    ? '每日报告会在次日上午 06:00 自动生成（可在设置里改时间）；也可以现在手动生成昨天的日报'
                    : '点右上角可立即生成本周报告，或在设置里开启每周自动生成'}
                </span>
                <button className="dk-empty-btn" onClick={() => void regenerate()}>
                  {reportType === 'daily' ? '生成昨日日报' : '生成本周报告'}
                </button>
              </div>
            ) : (
              <>
                <ReportPoster report={selected} onOpenFragment={(id) => onOpenFragment(id)} />
                <div className="report-foot">
                  <span className={'report-src' + (isLlm ? ' ai' : '')}>
                    <i />
                    {isLlm ? 'AI 生成报告' : '规则汇总报告'}
                  </span>
                  <span className="report-share">
                    分享链接：
                    <code>
                      {getApiBase()}/r/{selected.id}
                    </code>
                    <button onClick={() => void copyShare()}>{copied ? '已复制' : '复制'}</button>
                  </span>
                </div>
                {isDailyReport && <ReviewCard onOpen={onOpenFragment} />}
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
