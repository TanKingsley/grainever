/* 电脑端 · 可交互沉淀库窗口：时间线 / 检索 / 分类 / 主题 / 待办 / 周报 */
function DesktopLive({ store, view, setView }) {
  const [kindFilter, setKindFilter] = React.useState('全部');
  const [topicFilter, setTopicFilter] = React.useState(null);
  const [query, setQuery] = React.useState('');
  const [submitted, setSubmitted] = React.useState(null);

  const fs = store.fragments;
  const done = fs.filter(f => f.status === 'done');
  const counts = Object.fromEntries(Object.keys(CATS).map(k => [k, done.filter(f => f.cat === k).length]));
  const todos = done.filter(f => f.cat === 'todo');
  const topics = Object.entries(done.reduce((m, f) => { m[f.topic] = (m[f.topic] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);

  const nav = [
    { k: 'timeline', icon: 'list', t: '时间线' },
    { k: 'search', icon: 'search', t: '智能检索' },
    { k: 'cats', icon: 'folder', t: '分类视图' },
    { k: 'topics', icon: 'tag', t: '主题' },
    { k: 'todo', icon: 'check', t: '待办看板', n: todos.filter(t => !t.done).length },
    { k: 'weekly', icon: 'chart', t: '每周报告' },
  ];
  const heat = Array.from({ length: 112 }, (_, i) => Math.floor(Math.abs(Math.sin(i * 3.7 + 1)) * 3.99));
  const hc = ['#E8EAE3', '#CBDCCF', '#9DBFA9', '#5F8F74'];
  const streakHeat = [2, 1, 3, 0, 2, 3, 1, 2, 1, 2, 2, 3, 1, 0, 2, 3];

  const kindMap = { 语音: 'voice', 文字: 'text', 图片: 'image', 链接: 'link' };
  const timeline = fs.filter(f =>
    (kindFilter === '全部' || f.kind === kindMap[kindFilter]) &&
    (!topicFilter || f.topic === topicFilter));
  const days = ['今天', '昨天', '本周早些'];

  const TERMS = ['外呼', 'ASR', '话术', '降噪', '报价', '时间', '碎片', '接通率', '试点'];
  const terms = submitted ? TERMS.filter(t => submitted.includes(t)) : [];
  const hits = submitted ? done.filter(f => terms.some(t => f.text.includes(t) || (f.topic || '').includes(t))) : [];
  const mark = (text, term) => {
    if (!term || !text.includes(term)) return text;
    const parts = text.split(term);
    return parts.map((p, i) => (
      <React.Fragment key={i}>{p}{i < parts.length - 1 && <mark>{term}</mark>}</React.Fragment>
    ));
  };

  const rail = (
    <div className="dk-rail">
      <div className="dk-panel">
        <div className="h"><Icon name="tag" size={14}></Icon>主题<span className="more">点击筛选</span></div>
        <div className="dk-topics">
          {topics.slice(0, 6).map(([t, n]) => (
            <span key={t} className={'dk-topic' + (topicFilter === t ? ' big on' : '')} style={{ cursor: 'pointer' }}
              onClick={() => { setTopicFilter(topicFilter === t ? null : t); setView('timeline'); }}>
              #{t}<span className="x">{n}</span>
            </span>
          ))}
        </div>
      </div>
      <div className="dk-panel">
        <div className="h"><Icon name="calendar" size={14}></Icon>记录热力<span className="more">近 16 周</span></div>
        <div className="dk-heatgrid">{heat.map((v, i) => <i key={i} style={{ background: hc[v] }}></i>)}</div>
        <div className="dk-heat-lab"><span>08.25</span><span>10.13</span><span>12.17</span></div>
      </div>
      <div className="dk-panel">
        <div className="h"><Icon name="clock" size={14}></Icon>到期待办<span className="more" style={{ cursor: 'pointer' }} onClick={() => setView('todo')}>看板<Icon name="chev" size={11}></Icon></span></div>
        {todos.slice(0, 3).map(t => (
          <div className="dk-duerow" key={t.id}>
            <span className="wk-check" style={{ cursor: 'pointer', ...(t.done ? { background: 'var(--pine)', borderColor: 'var(--pine)' } : {}) }} onClick={() => store.toggleTodo(t.id)}></span>
            <span className="t" style={t.done ? { textDecoration: 'line-through', color: 'var(--ink-3)' } : {}}>{t.text}</span>
            <span className="due">{t.due || '待办'}</span>
          </div>
        ))}
        {!todos.length && <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>暂无待办，AI 会从碎片里自动识别时限。</div>}
      </div>
    </div>
  );

  return (
    <div className="dk" data-screen-label="电脑·可交互沉淀库">
      <aside className="dk-side">
        <div className="dk-brand">
          <Logo size={30}></Logo>
          <div><div className="name">拾穗</div><div className="sub">碎片沉淀助手</div></div>
        </div>
        <nav className="dk-nav">
          {nav.map(it => (
            <span key={it.k} className={'it' + (view === it.k ? ' on' : '')} onClick={() => setView(it.k)}>
              <Icon name={it.icon} size={16} sw={1.6}></Icon>{it.t}
              {it.n ? <span className="n">{it.n}</span> : null}
            </span>
          ))}
        </nav>
        <div className="dk-side-sep"></div>
        <div className="dk-side-h">分类</div>
        {Object.entries(CATS).map(([k, c]) => (
          <span key={k} className="dk-cat" style={{ cursor: 'pointer' }} onClick={() => setView('cats')}>
            <i className="dot" style={{ background: c.color }}></i>{c.label}
            <span className="n">{counts[k]}</span>
          </span>
        ))}
        <div className="dk-streak">
          <div className="t"><Icon name="chart" size={14}></Icon>连续记录 23 天</div>
          <div className="heat">{streakHeat.map((v, i) => <i key={i} style={{ background: hc[v] }}></i>)}</div>
          <div className="d">近 16 天 · 手机 / 平板 / 电脑</div>
        </div>
      </aside>

      <main className="dk-main">
        {view === 'timeline' && (
          <React.Fragment>
            <div className="dk-top">
              <div>
                <h1>沉淀库</h1>
                <div className="sub"><Icon name="refresh" size={12} sw={1.8}></Icon>{fs.length} 条碎片 · 三端已同步 · 刚刚</div>
              </div>
              <div className="dk-searchpill" onClick={() => setView('search')}><Icon name="search" size={16}></Icon>问问过去的自己…</div>
              <div className="dk-avatar">常</div>
            </div>
            <div className="dk-strata">
              <div className="lab"><b>沉积构成</b>共 {done.length} 条 · 四色分层即四类归属</div>
              <StratBar counts={[counts.proj || 1, counts.think || 1, counts.know || 1, counts.todo || 1]} height={10}></StratBar>
              <div className="legend">
                {Object.entries(CATS).map(([k, c]) => (
                  <span key={k}><i className="dot" style={{ background: c.color }}></i>{c.label} <span className="c">{counts[k]}</span></span>
                ))}
              </div>
            </div>
            <div className="dk-cols">
              <div className="dk-left" style={{ overflowY: 'auto', scrollbarWidth: 'none' }}>
                <div className="dk-tl-h" style={{ marginTop: 0 }}>
                  <span className="t">时间线{topicFilter ? ' · #' + topicFilter : ''}</span>
                  {topicFilter && <span className="tag" style={{ cursor: 'pointer' }} onClick={() => setTopicFilter(null)}>清除筛选 ✕</span>}
                  <div className="seg">
                    {['全部', '语音', '文字', '图片', '链接'].map(k => (
                      <span key={k} className={kindFilter === k ? 'on' : ''} style={{ cursor: 'pointer' }} onClick={() => setKindFilter(k)}>{k}</span>
                    ))}
                  </div>
                </div>
                {days.map(d => {
                  const list = timeline.filter(f => f.day === d);
                  if (!list.length) return null;
                  return (
                    <React.Fragment key={d}>
                      <div className="dk-day">{d}{d === '今天' ? ' · 12.17' : d === '昨天' ? ' · 12.16' : ' · 12.15'}</div>
                      <div className="dk-frags">
                        {list.map(f => f.status === 'processing'
                          ? (
                            <div key={f.id} className="frag-card dk-frag fresh" style={{ '--strat-c': '#C4CABF' }}>
                              <div className="top"><span className="cap-ai"><span className="spin"></span>AI 理解中…</span><span className="time">{f.time}</span></div>
                              <div className="txt">{f.text}</div>
                            </div>
                          )
                          : <FragCard key={f.id} cat={f.cat} topic={f.topic} time={f.time} text={f.text}
                              tags={f.tags} src={f.src} srcIcon={f.srcIcon} fresh={f.fresh} from={f.from}></FragCard>)}
                      </div>
                    </React.Fragment>
                  );
                })}
                {!timeline.length && <div className="dk-empty">这个筛选下还没有碎片，去手机或桌面宠物记一条试试。</div>}
              </div>
              {rail}
            </div>
          </React.Fragment>
        )}

        {view === 'search' && (
          <React.Fragment>
            <div className="dk-top" style={{ paddingBottom: 18 }}>
              <div><h1>智能检索</h1><div className="sub">用平常说话的方式，问过去的自己</div></div>
              <div className="dk-avatar" style={{ marginLeft: 'auto' }}>常</div>
            </div>
            <div className="dk-cols">
              <div className="dk-left" style={{ overflowY: 'auto', scrollbarWidth: 'none' }}>
                <div className="dk-search-hero">
                  <div className="dk-query">
                    <Icon name="search" size={19} color="#33604F"></Icon>
                    <input value={query} onChange={e => setQuery(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter' && query.trim()) setSubmitted(query.trim()); }}
                      placeholder="上周我说过什么关于外呼的？"></input>
                    <span className="kbd" style={{ cursor: 'pointer' }} onClick={() => query.trim() && setSubmitted(query.trim())}>回车</span>
                  </div>
                  <div className="dk-query-hint">
                    试试：
                    {['上周我说过什么关于外呼的？', '关于 ASR 降噪的文章', '时间管理的想法'].map(q => (
                      <span key={q} style={{ cursor: 'pointer', color: 'var(--pine)', marginRight: 12 }}
                        onClick={() => { setQuery(q); setSubmitted(q); }}>{q}</span>
                    ))}
                  </div>
                </div>
                {submitted && (
                  <React.Fragment>
                    <div className="dk-answer" style={{ maxWidth: 660 }}>
                      <div className="h"><Icon name="spark" size={14} sw={1.6}></Icon>拾穗的回答 · 基于你的原文</div>
                      {hits.length
                        ? <p>找到 <b>{hits.length} 条</b>与「{terms.join('、') || submitted}」相关的碎片，涉及 {Array.from(new Set(hits.map(h => CATS[h.cat].label))).join('、')}。命中的原文都在下方，AI 只做归纳、不改写你的话。</p>
                        : <p>没有找到相关碎片。换个说法试试，或先去捕捉一条。</p>}
                    </div>
                    <div className="dk-hits-h" style={{ maxWidth: 660 }}>命中碎片 · {hits.length} 条</div>
                    <div style={{ maxWidth: 660 }}>
                      {hits.map(f => (
                        <div key={f.id} className="frag-card dk-frag dk-hit" style={{ '--strat-c': CATS[f.cat].color }}>
                          <div className="top"><CatChip cat={f.cat} topic={f.topic}></CatChip><span className="time">{f.day} · {f.time}</span></div>
                          <div className="txt">{mark(f.text, terms[0])}</div>
                          <div className="foot">{f.tags.map(t => <span key={t} className="tag">#{t}</span>)}<span className="src"><Icon name={f.srcIcon} size={12} sw={1.6}></Icon>{f.src} · {f.from}</span></div>
                        </div>
                      ))}
                    </div>
                  </React.Fragment>
                )}
              </div>
              {rail}
            </div>
          </React.Fragment>
        )}

        {view === 'cats' && (
          <React.Fragment>
            <div className="dk-top" style={{ paddingBottom: 18 }}>
              <div><h1>分类视图</h1><div className="sub">四个分区是默认口径，可在设置中调整</div></div>
              <div className="dk-avatar" style={{ marginLeft: 'auto' }}>常</div>
            </div>
            <div className="dk-catlist">
              {Object.entries(CATS).map(([k, c]) => (
                <div key={k} className="col" style={{ '--cc': c.color }}>
                  <div className="h"><Icon name={c.icon} size={15} sw={1.7}></Icon>{c.label}<span className="n">{counts[k]}</span></div>
                  {done.filter(f => f.cat === k).map(f => (
                    <div key={f.id} className="dk-mini"><div className="d">{f.day} {f.time} · {f.from}</div>{f.text}</div>
                  ))}
                </div>
              ))}
            </div>
          </React.Fragment>
        )}

        {view === 'topics' && (
          <React.Fragment>
            <div className="dk-top" style={{ paddingBottom: 18 }}>
              <div><h1>主题</h1><div className="sub">同一主题的碎片聚拢在一起，看见思考的演进</div></div>
              <div className="dk-avatar" style={{ marginLeft: 'auto' }}>常</div>
            </div>
            <div className="dk-topics" style={{ paddingBottom: 16 }}>
              {topics.map(([t, n]) => (
                <span key={t} className="dk-topic big" onClick={() => { setTopicFilter(t); setView('timeline'); }}>#{t}<span className="x">{n}</span></span>
              ))}
            </div>
            <div className="dk-frags">
              {done.filter(f => !topicFilter || f.topic === topicFilter).slice(0, 8).map(f => (
                <FragCard key={f.id} cat={f.cat} topic={f.topic} time={f.time} text={f.text} tags={f.tags} src={f.src} srcIcon={f.srcIcon} from={f.from}></FragCard>
              ))}
            </div>
          </React.Fragment>
        )}

        {view === 'todo' && (
          <React.Fragment>
            <div className="dk-top" style={{ paddingBottom: 18 }}>
              <div><h1>待办看板</h1><div className="sub">AI 从碎片里识别时限，勾选即完成，全端同步</div></div>
              <div className="dk-avatar" style={{ marginLeft: 'auto' }}>常</div>
            </div>
            <div style={{ maxWidth: 660 }}>
              {todos.map(t => (
                <div key={t.id} className={'dk-todorow' + (t.done ? ' done' : '')}>
                  <span className="ck" onClick={() => store.toggleTodo(t.id)}>{t.done && <Icon name="check" size={12} sw={2.4}></Icon>}</span>
                  <span className="t">{t.text}</span>
                  <CatChip cat="todo" topic={t.topic}></CatChip>
                  <span className="due">{t.due || '待办'}</span>
                </div>
              ))}
              {!todos.length && <div className="dk-empty">还没有待办。试着记一条「周五前把报价整理好」。</div>}
            </div>
          </React.Fragment>
        )}

        {view === 'weekly' && (
          <React.Fragment>
            <div className="dk-top" style={{ paddingBottom: 14 }}>
              <div><h1>每周报告</h1><div className="sub">周日 20:00 自动生成，也会推送到手机</div></div>
              <div className="dk-avatar" style={{ marginLeft: 'auto' }}>常</div>
            </div>
            <div style={{ '--ios-safe-top': '0px', '--ios-safe-bottom': '0px', width: 390, height: 660, margin: '0 auto' }}>
              <PhoneWeekly></PhoneWeekly>
            </div>
          </React.Fragment>
        )}
      </main>
    </div>
  );
}

Object.assign(window, { DesktopLive });