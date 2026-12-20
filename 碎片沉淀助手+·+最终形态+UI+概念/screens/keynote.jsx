/* 板 6 · 视觉基调：沉积纸感 设计语言速览 */
function Keynote() {
  const pal = [
    { n: '纸白 · 基底', c: '#F3F4F0', dark: false },
    { n: '墨绿 · 正文', c: '#26332D', dark: true },
    { n: '松绿 · 强调', c: '#33604F', dark: true },
    { n: '项目靛', c: '#4C5E9C', dark: true },
    { n: '思考赭', c: '#A8752C', dark: true },
    { n: '知识苔', c: '#2F7A68', dark: true },
    { n: '待办柿', c: '#BF5B3F', dark: true },
    { n: '灰绿 · 辅助', c: '#96A29A', dark: true },
    { n: '发丝线', c: '#E3E6DF', dark: false },
  ];
  return (
    <div className="kn" data-screen-label="06 视觉基调板">
      <div className="t">沉积纸感</div>
      <p className="sub" style={{ margin: '8px 0 0' }}>
        安静、克制的个人记录感：冷调纸白打底，墨绿代替纯黑，松绿只留给「拾起」与「存入」这两个最重要的动作。四个分类各占一层沉积色，全产品共用，不另加颜色。
      </p>

      <div className="kn-sec">
        <div className="h">色板</div>
        <div className="kn-pal">
          {pal.map(p => (
            <div key={p.n} className="kn-sw">
              <div className="c" style={{ background: p.c }}></div>
              <div className="m">{p.n}<span className="hex">{p.c}</span></div>
            </div>
          ))}
        </div>
      </div>

      <div className="kn-sec kn-type">
        <div className="h">字体</div>
        <div className="row">
          <span className="lab">思源宋体 · 标题</span>
          <span style={{ fontFamily: 'var(--serif)', fontSize: 20, fontWeight: 700 }}>拾穗，把碎片还给时间</span>
        </div>
        <div className="row">
          <span className="lab">思源黑体 · 界面</span>
          <span style={{ fontSize: 13.5 }}>像发消息一样，丢给自己</span>
        </div>
        <div className="row">
          <span className="lab">Plex Mono · 数字</span>
          <span className="mono" style={{ fontSize: 14 }}>12.17 · 0:42 · 990 条</span>
        </div>
      </div>

      <div className="kn-sec">
        <div className="h">签名元素 · 沉积层条</div>
        <StratBar counts={[8, 9, 7, 3]} height={10}></StratBar>
        <p className="kn-note">
          四色分层条呈现碎片的构成，出现在周报、沉淀库与侧栏；每张碎片卡片底缘的 3px 细色线，就是它所属的那一层沉积——扫一眼卡片底边，就知道它归在哪里。
        </p>
        <div className="kn-cats" style={{ marginTop: 12 }}>
          <CatChip cat="proj" topic="外呼项目"></CatChip>
          <CatChip cat="think" topic="产品构想"></CatChip>
          <CatChip cat="know" topic="ASR选型"></CatChip>
          <CatChip cat="todo" topic="周五"></CatChip>
        </div>
      </div>
    </div>
  );
}

Object.assign(window, { Keynote });