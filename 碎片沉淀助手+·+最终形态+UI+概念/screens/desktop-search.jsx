/* 屏 5 · 电脑端 · 自然语言检索：问过去的自己 */
function DesktopSearch() {
  return (
    <div className="dk" data-screen-label="05 电脑·自然语言检索">
      <DeskSidebar active="search"></DeskSidebar>
      <main className="dk-main">
        <div className="dk-top" style={{ paddingBottom: 18 }}>
          <div>
            <h1>智能检索</h1>
            <div className="sub">用平常说话的方式，问过去的自己</div>
          </div>
          <div className="dk-avatar" style={{ marginLeft: 'auto' }}>常</div>
        </div>

        <div className="dk-cols">
          <div className="dk-left">
            <div className="dk-search-hero">
              <div className="dk-query">
                <Icon name="search" size={19} color="#33604F"></Icon>
                上周我说过什么关于外呼的？
                <span className="kbd">回车</span>
              </div>
              <div className="dk-query-hint">也可以试试：「上个月关于时间管理的想法」「那篇讲降噪的文章」</div>
            </div>

            <div className="dk-answer" style={{ maxWidth: 660 }}>
              <div className="h"><Icon name="spark" size={14} sw={1.6}></Icon>拾穗的回答 · 基于你的原文</div>
              <p>上周你留下 <b>4 条</b>与「外呼」相关的碎片：2 条项目进展、1 条思考、1 条知识。焦点集中在 <b>ASR 选型</b> 和 <b>试点节奏</b>——你反复提到「按时段分组做对照试验」。</p>
            </div>

            <div className="dk-hits-h" style={{ maxWidth: 660 }}>
              命中碎片 · 4 条
              <div className="filters"><span className="on">全部</span><span>项目</span><span>思考</span><span>知识</span></div>
            </div>

            <div style={{ maxWidth: 660 }}>
              <div className="frag-card dk-frag dk-hit" style={{ '--strat-c': CATS.proj.color }}>
                <div className="top"><CatChip cat="proj" topic="外呼项目"></CatChip><span className="time">12.15 · 11:32</span></div>
                <div className="txt"><mark>外呼</mark>接通率不能只看号码质量，时段和开场白话术的影响可能更大，值得做对照试验。</div>
                <div className="foot"><span className="tag">#对照试验</span><span className="tag">#话术</span><span className="src"><Icon name="mic" size={12} sw={1.6}></Icon>语音转写 · 1:05</span></div>
              </div>
              <div className="frag-card dk-frag dk-hit" style={{ '--strat-c': CATS.todo.color }}>
                <div className="top"><CatChip cat="todo" topic="外呼项目"></CatChip><span className="time">12.16 · 16:20</span></div>
                <div className="txt">周五前把三家 ASR 供应商的报价整理成一页对比，发给<mark>外呼</mark>试点组。</div>
                <div className="foot"><span className="tag">#周五</span><span className="tag">#报价</span><span className="src"><Icon name="pen" size={12} sw={1.6}></Icon>文字 · 手机</span></div>
              </div>
              <div className="frag-card dk-frag dk-hit" style={{ '--strat-c': CATS.know.color }}>
                <div className="top"><CatChip cat="know" topic="ASR选型"></CatChip><span className="time">12.16 · 21:03</span></div>
                <div className="txt">ASR 在嘈杂环境下的识别优化实践：前端降噪 + 热词表能明显提升专有名词准确率，适用于<mark>外呼</mark>录音质检。</div>
                <div className="foot"><span className="tag">#降噪</span><span className="tag">#热词</span><span className="src"><Icon name="link" size={12} sw={1.6}></Icon>网页剪藏 · 电脑</span></div>
              </div>
            </div>
          </div>

          <div className="dk-rail" style={{ width: 292 }}>
            <div className="dk-panel">
              <div className="h"><Icon name="link" size={14}></Icon>相关串联 · 思考的演进</div>
              <div className="dk-thread">
                <div className="node" style={{ '--nc': CATS.think.color }}>
                  <div className="d">11.02</div>
                  <div className="t">「接通率低的根因，可能不在号码本身。」</div>
                  <div className="cat"><CatChip cat="think"></CatChip></div>
                </div>
                <div className="node" style={{ '--nc': CATS.proj.color }}>
                  <div className="d">11.20</div>
                  <div className="t">外呼接通率的三个假设：号码、时段、话术。</div>
                  <div className="cat"><CatChip cat="proj" topic="外呼项目"></CatChip></div>
                </div>
                <div className="node" style={{ '--nc': CATS.proj.color }}>
                  <div className="d">12.15</div>
                  <div className="t">决定做对照试验，只换开场白话术。</div>
                  <div className="cat"><CatChip cat="proj" topic="外呼项目"></CatChip></div>
                </div>
              </div>
            </div>
            <div className="dk-month">
              <span className="ic"><Icon name="folder" size={16}></Icon></span>
              <div>
                <div className="t">12 月主题聚合 · 外呼项目</div>
                <div className="d">本月已沉淀 12 条，查看演进全貌</div>
              </div>
              <Icon name="chev" size={14} color="#96A29A" style={{ marginLeft: 'auto' }}></Icon>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

Object.assign(window, { DesktopSearch });