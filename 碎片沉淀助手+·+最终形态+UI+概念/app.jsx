/* 拾穗 · 入口：交互原型（默认）与概念图 双模式切换 */
function ConceptCanvas() {
  return (
    <DesignCanvas>
      <DCSection id="mobile" title="手机端 · 采集、理解与周报" subtitle="像给自己发消息一样丢进碎片 · AI 当场转写分类打标 · 周报把旧思考捞回来">
        <DCArtboard id="ph-capture" label="01 捕捉" chromeless>
          <IOSDevice width={390} height={844}><PhoneCapture></PhoneCapture></IOSDevice>
        </DCArtboard>
        <DCArtboard id="ph-ai" label="02 AI 理解" chromeless>
          <IOSDevice width={390} height={844}><PhoneAICard></PhoneAICard></IOSDevice>
        </DCArtboard>
        <DCArtboard id="ph-weekly" label="03 周报" chromeless>
          <IOSDevice width={390} height={844}><PhoneWeekly></PhoneWeekly></IOSDevice>
        </DCArtboard>
        <DCPostIt left={1330} top={150} width={210}>
          采集层刻意做成「给自己发消息」：零学习成本，语音是第一入口。分错了一句话就能纠正，AI 永远保留原文可回放。
        </DCPostIt>
      </DCSection>

      <DCSection id="desktop" title="电脑 / 平板端 · 沉淀库与检索" subtitle="碎片沉进四分区沉淀库 · 用平常说话的方式问过去的自己 · 附全产品设计语言">
        <DCArtboard id="dk-library" label="04 · 沉淀库总览" width={1200}>
          <DesktopLibrary></DesktopLibrary>
        </DCArtboard>
        <DCArtboard id="dk-search" label="05 · 自然语言检索" width={1200}>
          <DesktopSearch></DesktopSearch>
        </DCArtboard>
        <DCArtboard id="kn" label="06 · 视觉基调板" width={480}>
          <Keynote></Keynote>
        </DCArtboard>
        <DCPostIt left={3010} top={24} width={230} rotate={-1}>
          分类口径可在设置里改，四分区只是默认。检索命中永远带原文，AI 只做归纳与串联、不改写你的话。双击任意画板可全屏细看。
        </DCPostIt>
      </DCSection>
    </DesignCanvas>
  );
}

function App() {
  const [mode, setMode] = React.useState(() => {
    try { return localStorage.getItem('shisui-mode') || 'proto'; } catch (e) { return 'proto'; }
  });
  const switchMode = m => {
    try { localStorage.setItem('shisui-mode', m); } catch (e) { /* 隐私模式下忽略 */ }
    setMode(m);
  };
  if (mode === 'concept') {
    return (
      <React.Fragment>
        <ConceptCanvas></ConceptCanvas>
        <button className="mode-back" onClick={() => switchMode('proto')}>
          <Icon name="back" size={14} sw={2}></Icon>返回交互原型
        </button>
      </React.Fragment>
    );
  }
  return <InteractiveApp onMode={switchMode}></InteractiveApp>;
}

ReactDOM.createRoot(document.getElementById('root')).render(<App></App>);