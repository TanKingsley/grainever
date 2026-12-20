/* 屏 4 · 手机端 · 每周沉淀报告：让过去回来 */
function PhoneWeekly() {
  const heat = [3,1,2,0,2,3,1, 2,2,0,1,3,2,2, 1,3,2,2,0,2,3, 2,1,3,2,2,3,1];
  const hc = ['#E8EAE3', '#CBDCCF', '#9DBFA9', '#5F8F74'];
  return (
    <div className="ph" data-screen-label="03 手机·每周沉淀报告">
      <div className="wk-body">
        <div className="wk-head">
          <div className="t">每周沉淀报告</div>
          <div className="d">12.08 – 12.14 · 第 50 周 · 周日 20:00 生成</div>
        </div>

        <div className="wk-hero">
          <div className="n"><b>27</b><span>条新碎片 · 比上周多 6 条</span></div>
          <StratBar counts={[8, 9, 7, 3]} height={8}></StratBar>
          <div className="wk-legend">
            <span className="li"><i className="dot" style={{ background: CATS.proj.color }}></i>项目<span className="c">8</span></span>
            <span className="li"><i className="dot" style={{ background: CATS.think.color }}></i>思考<span className="c">9</span></span>
            <span className="li"><i className="dot" style={{ background: CATS.know.color }}></i>知识<span className="c">7</span></span>
            <span className="li"><i className="dot" style={{ background: CATS.todo.color }}></i>待办<span className="c">3</span></span>
          </div>
        </div>

        <div>
          <div className="wk-sec-t" style={{ paddingBottom: 8 }}>
            <Icon name="tag" size={14} color="#5C6B63"></Icon>反复浮现的主题
          </div>
          <div className="wk-themes">
            <span className="wk-theme" style={{ background: CATS.proj.soft, color: CATS.proj.color }}>#外呼项目<span className="x">×6</span></span>
            <span className="wk-theme" style={{ background: CATS.know.soft, color: CATS.know.color }}>#ASR选型<span className="x">×4</span></span>
            <span className="wk-theme" style={{ background: CATS.think.soft, color: CATS.think.color }}>#时间管理<span className="x">×3</span></span>
          </div>
        </div>

        <div>
          <div className="wk-sec-t" style={{ paddingBottom: 8 }}>
            <Icon name="clock" size={14} color="#5C6B63"></Icon>到期待办
          </div>
          <div className="wk-todo">
            <div className="row">
              <span className="wk-check"></span>
              整理 ASR 供应商报价对比
              <span className="wk-due">周五</span>
            </div>
            <div className="row">
              <span className="wk-check"></span>
              给试点组发第一周数据小结
              <span className="wk-due soft">下周一</span>
            </div>
          </div>
        </div>

        <div>
          <div className="wk-sec-t" style={{ paddingBottom: 8 }}>
            <Icon name="refresh" size={14} color="#5C6B63"></Icon>你可能忘了
          </div>
          <div className="wk-forgot">
            <div className="meta">
              <span>09.12 · 3 个月前</span>
              <CatChip cat="think"></CatChip>
            </div>
            <div className="q">「碎片工具的关键不是记下来，而是被再次看见。」</div>
            <div className="act">
              <span><Icon name="up" size={13} sw={2}></Icon>捞回时间线</span>
              <span><Icon name="link" size={13} sw={2}></Icon>看相关 3 条</span>
            </div>
          </div>
        </div>

        <div className="wk-foot">
          <Icon name="chart" size={14} color="#33604F"></Icon>
          已连续记录 4 周
          <span className="wk-heat">
            {heat.map((v, i) => <i key={i} style={{ background: hc[v] }}></i>)}
          </span>
        </div>
      </div>
    </div>
  );
}

Object.assign(window, { PhoneWeekly });