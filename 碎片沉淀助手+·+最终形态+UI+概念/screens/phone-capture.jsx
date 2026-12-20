/* 屏 1 · 手机端 · 捕捉首页：像给自己发消息一样随手记 */
function PhoneCapture() {
  return (
    <div className="ph" data-screen-label="01 手机·捕捉首页">
      <div className="ph-head">
        <div className="ph-brand">
          <Logo size={27}></Logo>
          <span className="name">拾穗</span>
        </div>
        <span className="ph-sync"><Icon name="refresh" size={12} sw={2}></Icon>三端已同步</span>
      </div>
      <div className="ph-datebar">
        <span className="mono">12.17</span> 周三 · 今天已拾起 4 条碎片
      </div>

      <div className="cap-stream">
        <div className="cap-divider">上午 9:12</div>

        <div className="cap-item">
          <div className="cap-bubble voice">
            <Icon name="play" size={16} fill color="#33604F"></Icon>
            <Wave n={26} seed={1.3}></Wave>
            <span className="dur">0:42</span>
          </div>
          <span className="cap-ai">
            <Icon name="spark" size={12} sw={1.5}></Icon>
            已转写 · 归入
            <i className="dot" style={{ background: CATS.think.color }}></i>
            思考 · #产品构想
          </span>
        </div>

        <div className="cap-item">
          <div className="cap-bubble">
            外呼的接通率不能只看号码质量，时段和开场白话术的影响可能更大，值得做个对照试验。
          </div>
          <span className="cap-ai">
            <Icon name="spark" size={12} sw={1.5}></Icon>
            <i className="dot" style={{ background: CATS.proj.color }}></i>
            项目 · #外呼项目 · 2 个标签
          </span>
        </div>

        <div className="cap-item">
          <div className="cap-bubble link">
            <div className="cap-link-row">
              <span className="cap-link-ic"><Icon name="link" size={17}></Icon></span>
              <div>
                <div className="cap-link-t">ASR 在嘈杂环境下的识别优化实践</div>
                <div className="cap-link-d">tech-notes.cn · 已抓取摘要</div>
              </div>
            </div>
          </div>
          <span className="cap-ai">
            <Icon name="spark" size={12} sw={1.5}></Icon>
            <i className="dot" style={{ background: CATS.know.color }}></i>
            知识 · #ASR 选型
          </span>
        </div>

        <div className="cap-divider">下午 2:40</div>

        <div className="cap-item">
          <div className="cap-img">
            <img src="/spark/app/app_17m54yf4a44/runtime/api/v1/storage/object/bucket_aadleojvllo3w_static/static%2Faadleof2klmeg_ve_miaoda" alt="会后白板照片"></img>
          </div>
          <span className="cap-ai">
            <Icon name="scan" size={12} sw={1.5}></Icon>
            OCR 完成 · 提取 3 段要点
            <i className="dot" style={{ background: CATS.proj.color }}></i>
            项目 · #外呼项目
          </span>
        </div>
      </div>

      <div className="cap-composer">
        <div className="cap-hint">按住说话，松手即存 · 也可以像发消息一样打字</div>
        <div className="cap-bar">
          <div className="cap-input">
            <span className="sp">记点什么…</span>
            <Icon name="image" size={19}></Icon>
            <Icon name="link" size={18}></Icon>
            <Icon name="plus" size={19}></Icon>
          </div>
          <div className="cap-mic"><Icon name="mic" size={24} sw={1.8}></Icon></div>
        </div>
      </div>
    </div>
  );
}

Object.assign(window, { PhoneCapture });