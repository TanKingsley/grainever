/* 拾穗 · 可交互原型主舞台：手机 + 电脑窗口 + 桌面宠物，多端实时打通 */
function InteractiveApp({ onMode }) {
  const store = useFragmentStore();
  const [t, setTweak] = useTweaks(window.TWEAK_DEFAULTS);
  const [qcap, setQcap] = React.useState(null); // null | {autoRec}
  const [menu, setMenu] = React.useState(null);
  const [scanning, setScanning] = React.useState(false);
  const [view, setView] = React.useState('timeline');
  const [vp, setVp] = React.useState({ w: window.innerWidth, h: window.innerHeight });

  React.useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    const onKey = e => {
      if (e.altKey && e.code === 'Space') { e.preventDefault(); setQcap(q => (q ? null : {})); }
      if (e.key === 'Escape') { setQcap(null); setMenu(null); }
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('resize', onResize); window.removeEventListener('keydown', onKey); };
  }, []);

  const availH = vp.h - 56 - 52 - 30;
  const s1 = Math.max(0.5, Math.min(0.92, availH / 880));
  const phoneW = 392 * s1;
  const s2 = Math.max(0.4, Math.min(0.72, (availH - 168) / 846, (vp.w - phoneW - 140) / 1204));
  const winW = 1204 * s2, winH = 846 * s2;

  const runOcr = () => {
    if (scanning) return;
    setScanning(true);
    setTimeout(() => {
      setScanning(false);
      store.addFragment({ text: IMAGE_TEXT, kind: 'image', from: '电脑', meta: { img: WHITEBOARD_IMG, src: '截图 OCR', srcIcon: 'scan' } });
    }, 1200);
  };

  const petMenu = e => setMenu({
    x: e.clientX, y: e.clientY,
    items: [
      { label: '记一条碎片', icon: 'pen', primary: true, fn: () => setQcap({}) },
      { label: '语音输入', icon: 'mic', fn: () => setQcap({ autoRec: true }) },
      { label: '截图 OCR', icon: 'scan', fn: runOcr },
      { sep: true },
      { label: '打开沉淀库', icon: 'inbox', fn: () => setView('timeline') },
      { label: '隐藏宠物', icon: 'back', fn: () => setTweak('pet', false) },
    ],
  });

  const phoneToasts = store.toasts.filter(x => x.device === 'phone');
  const deskToasts = store.toasts.filter(x => x.device === 'desk');

  return (
    <div className="proto">
      <header className="pt-top">
        <div className="pt-brand">
          <Logo size={28}></Logo>
          <span className="name">拾穗</span>
          <span className="tag">可交互原型</span>
        </div>
        <div className="pt-sync">
          <span key={store.pulse} className={'pulse' + (store.pulse ? ' on' : '')}></span>
          云端已同步 · 手机 / 平板 / 电脑 3 端在线
        </div>
        <span className="pt-kbd">Alt+Space 唤醒宠物</span>
        <div className="pt-modes">
          <button className="on">交互原型</button>
          <button onClick={() => onMode('concept')}>概念图</button>
        </div>
      </header>

      <div className="pt-stage" style={{ backgroundColor: t.wallpaper }}>
        {/* 手机 */}
        <div>
          <div className="pt-scaler" style={{ width: phoneW, height: 846 * s1 }}>
            <div className="pt-inner" style={{ transform: 'scale(' + s1 + ')', width: 392, height: 846 }}>
              <IOSDevice width={390} height={844}><PhoneLive store={store}></PhoneLive></IOSDevice>
              {phoneToasts.map(x => (
                <div key={x.id} className="sync-toast" style={{ top: 72, left: '50%', transform: 'translateX(-50%)' }}>
                  <Icon name="refresh" size={12} sw={2}></Icon>{x.text}
                </div>
              ))}
            </div>
          </div>
          <div className="pt-device-label"><Icon name="mic" size={12}></Icon>手机 · 随时捕捉，回车发送</div>
        </div>

        {/* 电脑 */}
        <div>
          <div className="pt-scaler" style={{ width: winW, height: winH }}>
            <div className="pt-inner" style={{ transform: 'scale(' + s2 + ')', width: 1204, height: 846 }}>
              <div className="dkwin">
                <div className="dkwin-bar">
                  <MacTrafficLights></MacTrafficLights>
                  <span className="t">拾穗 · 沉淀库</span>
                  <span className="sync"><Icon name="refresh" size={11} sw={2}></Icon>已同步 · 刚刚</span>
                </div>
                <DesktopLive store={store} view={view} setView={setView}></DesktopLive>
              </div>
              {deskToasts.map(x => (
                <div key={x.id} className="sync-toast" style={{ top: 56, right: 18 }}>
                  <Icon name="refresh" size={12} sw={2}></Icon>{x.text}
                </div>
              ))}
            </div>
          </div>
          <div className="desk-row" style={{ width: winW }}>
            <ArticleCard store={store} onMenu={(e, items) => setMenu({ x: e.clientX, y: e.clientY, items })}></ArticleCard>
            <PhotoCard store={store} scanning={scanning} onOcr={runOcr}></PhotoCard>
          </div>
          <div className="pt-device-label"><Icon name="list" size={12}></Icon>电脑 · 沉淀库 + 选中即送 + OCR</div>
        </div>

        {/* 同步光束 */}
        {t.beam && store.beam && <div key={store.beam.id} className={'pt-beam ' + store.beam.dir}></div>}

        {/* 桌面宠物区 */}
        <div className="pet-zone">
          {qcap && <QuickCapture store={store} autoRec={qcap.autoRec} onClose={() => setQcap(null)}></QuickCapture>}
          {t.pet
            ? <DesktopPet store={store} size={t.petSize} onQuick={() => setQcap(q => (q ? null : {}))} onMenu={petMenu}></DesktopPet>
            : !qcap && (
              <button className="pet-hint" style={{ cursor: 'pointer' }} onClick={() => setQcap({})}>
                宠物已隐藏 · 点这里或 Alt+Space 记录
              </button>
            )}
        </div>
      </div>

      <ContextMenu menu={menu} onClose={() => setMenu(null)}></ContextMenu>

      <TweaksPanel title="风格">
        <TweakSection label="桌面"></TweakSection>
        <TweakColor label="壁纸" value={t.wallpaper} options={['#E9EBE2', '#E4EAEB', '#EFE8DC']}
          onChange={v => setTweak('wallpaper', v)}></TweakColor>
        <TweakToggle label="同步光效" value={t.beam} onChange={v => setTweak('beam', v)}></TweakToggle>
        <TweakSection label="桌面宠物"></TweakSection>
        <TweakToggle label="显示桌面宠物" value={t.pet} onChange={v => setTweak('pet', v)}></TweakToggle>
        <TweakSlider label="宠物大小" value={t.petSize} min={72} max={128} unit="px"
          onChange={v => setTweak('petSize', v)}></TweakSlider>
      </TweaksPanel>
    </div>
  );
}

Object.assign(window, { InteractiveApp });