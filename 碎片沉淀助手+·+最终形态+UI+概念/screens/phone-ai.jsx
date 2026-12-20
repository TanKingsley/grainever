/* 屏 2 · 手机端 · AI 理解结果：转写、分类、打标、纠正 */
function PhoneAICard() {
  return (
    <div className="ph" data-screen-label="02 手机·AI理解结果">
      <div className="ph-nav">
        <span className="icon-btn"><Icon name="back" size={20}></Icon></span>
        <span className="t">刚刚拾起的一条</span>
        <span className="icon-btn"><Icon name="more" size={20}></Icon></span>
      </div>

      <div className="ai-body">
        <div className="ai-raw">
          <Icon name="play" size={15} fill color="#5C6B63"></Icon>
          <Wave n={22} seed={2.1} color="#96A29A"></Wave>
          <span className="dur">0:42</span>
          <span className="lab" style={{ marginLeft: 'auto' }}>原始语音 · 保留可回放</span>
        </div>

        <div className="ai-step">
          <Icon name="spark" size={14} sw={1.5}></Icon>
          AI 已转写并整理 · 去掉了口癖与重复
        </div>

        <div className="ai-card">
          <div className="ai-card-head">
            <Icon name="spark" size={15} sw={1.6} color="#33604F"></Icon>
            <span className="t">整理后的文字</span>
            <span className="icon-btn" style={{ width: 28, height: 28 }}><Icon name="pen" size={15}></Icon></span>
          </div>
          <p className="ai-text" style={{ margin: 0 }}>
            外呼试点先跑两周：接通率按时段分组统计，对照组只更换开场白话术。周五前把三家 ASR 供应商的报价整理成一页对比。
          </p>
          <div className="ai-sep"></div>
          <div className="ai-row">
            <span className="k">分类</span>
            <span className="v"><CatChip cat="proj" topic="外呼项目" lg></CatChip></span>
          </div>
          <div className="ai-row">
            <span className="k">标签</span>
            <span className="v">
              <span className="tag">#试点节奏</span>
              <span className="tag">#ASR选型</span>
              <span className="tag">#话术</span>
            </span>
          </div>
          <div className="ai-due">
            <Icon name="clock" size={15} sw={1.8}></Icon>
            识别到时限「周五前」· 已自动生成 1 条待办
          </div>
        </div>

        <div className="ai-fix">
          <Icon name="pen" size={14}></Icon>
          分错了？一句话纠正，比如「这是思考不是项目」
        </div>

        <div className="ai-save">
          <Icon name="inbox" size={18} sw={1.8}></Icon>
          存入沉淀库
        </div>

        <div className="ai-rel">
          <div className="h">
            <Icon name="link" size={13} sw={1.6}></Icon>
            找到 2 条相关碎片
          </div>
          <div className="r">
            <span className="d">11.20</span>
            <i className="dot" style={{ width: 5, height: 5, borderRadius: '50%', background: CATS.proj.color, flexShrink: 0 }}></i>
            <span className="t">外呼接通率的三个假设</span>
            <Icon name="chev" size={13} color="#96A29A"></Icon>
          </div>
        </div>
      </div>
    </div>
  );
}

Object.assign(window, { PhoneAICard });