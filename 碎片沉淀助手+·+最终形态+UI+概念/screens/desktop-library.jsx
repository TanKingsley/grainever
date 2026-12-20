/* 屏 3 · 电脑 / 平板端 · 沉淀库总览（含共享侧栏） */
function DeskSidebar({ active }) {
  const nav = [
    { k: 'timeline', icon: 'list', t: '时间线' },
    { k: 'search', icon: 'search', t: '智能检索' },
    { k: 'cats', icon: 'folder', t: '分类视图' },
    { k: 'topics', icon: 'tag', t: '主题' },
    { k: 'todo', icon: 'check', t: '待办看板', n: 5 },
    { k: 'weekly', icon: 'chart', t: '每周报告' },
  ];
  const heat = [2,1,3,0,2,3,1,2, 1,2,2,3,1,0,2,3];
  const hc = ['#E8EAE3', '#CBDCCF', '#9DBFA9', '#5F8F74'];
  return (
    <aside className="dk-side">
      <div className="dk-brand">
        <Logo size={30}></Logo>
        <div>
          <div className="name">拾穗</div>
          <div className="sub">碎片沉淀助手</div>
        </div>
      </div>
      <nav className="dk-nav">
        {nav.map(it => (
          <span key={it.k} className={'it' + (active === it.k ? ' on' : '')}>
            <Icon name={it.icon} size={16} sw={1.6}></Icon>{it.t}
            {it.n ? <span className="n">{it.n}</span> : null}
          </span>
        ))}
      </nav>
      <div className="dk-side-sep"></div>
      <div className="dk-side-h">分类</div>
      {Object.entries(CATS).map(([k, c]) => (
        <span key={k} className="dk-cat">
          <i className="dot" style={{ background: c.color }}></i>{c.label}
          <span className="n">{{ proj: 128, think: 486, know: 371, todo: 5 }[k]}</span>
        </span>
      ))}
      <div className="dk-streak">
        <div className="t"><Icon name="chart" size={14}></Icon>连续记录 23 天</div>
        <div className="heat">{heat.map((v, i) => <i key={i} style={{ background: hc[v] }}></i>)}</div>
        <div className="d">近 16 天 · 手机 / 平板 / 电脑</div>
      </div>
    </aside>
  );
}

function FragCard({ cat, topic, time, text, tags, src, srcIcon, fresh, from }) {
  return (
    <div className={'frag-card dk-frag' + (fresh ? ' fresh' : '')} style={{ '--strat-c': CATS[cat].color }}>
      <div className="top">
        <CatChip cat={cat} topic={topic}></CatChip>
        <span className="time">{time}</span>
      </div>
      <div className="txt">{text}</div>
      <div className="foot">
        {tags.map(t => <span key={t} className="tag">#{t}</span>)}
        <span className="src"><Icon name={srcIcon} size={12} sw={1.6}></Icon>{src}{from ? ' · ' + from : ''}</span>
      </div>
    </div>
  );
}

function DesktopLibrary() {
  const cats = [
    { k: 'proj', n: 128, latest: '外呼试点先跑两周，按时段分组统计' },
    { k: 'think', n: 486, latest: '碎片工具的关键是被再次看见' },
    { k: 'know', n: 371, latest: 'ASR 在嘈杂环境下的识别优化实践' },
    { k: 'todo', n: 5, latest: '周五前整理 ASR 报价对比' },
  ];
  const heat = Array.from({ length: 112 }, (_, i) => Math.floor(Math.abs(Math.sin(i * 3.7 + 1)) * 3.99));
  const hc = ['#E8EAE3', '#CBDCCF', '#9DBFA9', '#5F8F74'];
  return (
    <div className="dk" data-screen-label="04 电脑·沉淀库总览">
      <DeskSidebar active="timeline"></DeskSidebar>
      <main className="dk-main">
        <div className="dk-top">
          <div>
            <h1>沉淀库</h1>
            <div className="sub"><Icon name="refresh" size={12} sw={1.8}></Icon>990 条碎片 · 三端已同步 · 刚刚</div>
          </div>
          <div className="dk-searchpill"><Icon name="search" size={16}></Icon>问问过去的自己…</div>
          <div className="dk-avatar">常</div>
        </div>

        <div className="dk-strata">
          <div className="lab"><b>本周沉积构成</b>新增 27 条 · 思考最多，占 33%</div>
          <StratBar counts={[8, 9, 7, 3]} height={10}></StratBar>
          <div className="legend">
            <span><i className="dot" style={{ background: CATS.proj.color }}></i>项目 <span className="c">8</span></span>
            <span><i className="dot" style={{ background: CATS.think.color }}></i>思考 <span className="c">9</span></span>
            <span><i className="dot" style={{ background: CATS.know.color }}></i>知识 <span className="c">7</span></span>
            <span><i className="dot" style={{ background: CATS.todo.color }}></i>待办 <span className="c">3</span></span>
          </div>
        </div>

        <div className="dk-cols">
          <div className="dk-left">
            <div className="dk-catgrid">
              {cats.map(c => (
                <div key={c.k} className="dk-catcard" style={{ '--cc': CATS[c.k].color }}>
                  <div className="h"><Icon name={CATS[c.k].icon} size={15} sw={1.7}></Icon>{CATS[c.k].label}</div>
                  <div className="n">{c.n}</div>
                  <div className="l">{c.latest}</div>
                </div>
              ))}
            </div>

            <div className="dk-tl-h">
              <span className="t">时间线</span>
              <div className="seg"><span className="on">全部</span><span>语音</span><span>文字</span><span>图片</span><span>链接</span></div>
            </div>

            <div className="dk-day">今天 · 12.17</div>
            <div className="dk-frags">
              <FragCard cat="proj" topic="外呼项目" time="14:40" srcIcon="scan" src="白板 OCR"
                text="会后白板：试点流程改为「先小流量验证，再放量」，风险点圈了两处。"
                tags={['试点节奏', '流程']}></FragCard>
              <FragCard cat="think" topic="产品构想" time="09:12" srcIcon="mic" src="语音 0:42"
                text="碎片工具的关键不是记下来，而是过几天还能被再次看见，否则和发给自己的微信没区别。"
                tags={['重现机制']}></FragCard>
            </div>

            <div className="dk-day">昨天 · 12.16</div>
            <div className="dk-frags">
              <FragCard cat="know" topic="ASR选型" time="21:03" srcIcon="link" src="网页剪藏"
                text="ASR 在嘈杂环境下的识别优化实践：前端降噪 + 热词表能明显提升专有名词准确率。"
                tags={['降噪', '热词']}></FragCard>
              <FragCard cat="todo" topic="外呼项目" time="16:20" srcIcon="pen" src="文字"
                text="周五前把三家 ASR 供应商的报价整理成一页对比，发给试点组。"
                tags={['周五', '报价']}></FragCard>
            </div>

            <div className="dk-day">本周早些 · 12.15</div>
            <div className="dk-frags">
              <FragCard cat="proj" topic="外呼项目" time="11:32" srcIcon="mic" src="语音 1:05"
                text="外呼接通率不能只看号码质量，时段和开场白话术的影响可能更大，值得做对照试验。"
                tags={['对照试验', '话术']}></FragCard>
              <FragCard cat="think" topic="时间管理" time="08:47" srcIcon="pen" src="文字"
                text="通勤路上的碎片思考最容易被丢掉，语音入口要在锁屏也一步可达。"
                tags={['入口设计']}></FragCard>
            </div>
          </div>

          <div className="dk-rail">
            <div className="dk-panel">
              <div className="h"><Icon name="tag" size={14}></Icon>主题<span className="more">全部<Icon name="chev" size={11}></Icon></span></div>
              <div className="dk-topics">
                <span className="dk-topic">#外呼项目<span className="x">42</span></span>
                <span className="dk-topic">#ASR选型<span className="x">18</span></span>
                <span className="dk-topic">#时间管理<span className="x">15</span></span>
                <span className="dk-topic">#产品构想<span className="x">12</span></span>
                <span className="dk-topic">#阅读笔记<span className="x">9</span></span>
              </div>
            </div>
            <div className="dk-panel">
              <div className="h"><Icon name="calendar" size={14}></Icon>记录热力<span className="more">近 16 周</span></div>
              <div className="dk-heatgrid">{heat.map((v, i) => <i key={i} style={{ background: hc[v] }}></i>)}</div>
              <div className="dk-heat-lab"><span>08.25</span><span>10.13</span><span>12.17</span></div>
            </div>
            <div className="dk-panel">
              <div className="h"><Icon name="clock" size={14}></Icon>到期待办<span className="more">看板<Icon name="chev" size={11}></Icon></span></div>
              <div className="dk-duerow"><span className="wk-check"></span><span className="t">整理 ASR 报价对比</span><span className="due">周五</span></div>
              <div className="dk-duerow"><span className="wk-check"></span><span className="t">发第一周数据小结</span><span className="due soft">下周一</span></div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

Object.assign(window, { DeskSidebar, FragCard, DesktopLibrary });