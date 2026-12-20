/* 桌面宠物 · 快捷输入气泡 · 右键菜单 · 网页摘录 / 白板 OCR */
function ContextMenu({ menu, onClose }) {
  if (!menu) return null;
  const left = Math.min(menu.x, window.innerWidth - 200);
  const top = Math.min(menu.y, window.innerHeight - menu.items.length * 40 - 24);
  return (
    <React.Fragment>
      <div className="ctx-back" onClick={onClose} onContextMenu={e => { e.preventDefault(); onClose(); }}></div>
      <div className="ctx" style={{ left, top }}>
        {menu.items.map((it, i) => it.sep
          ? <div key={i} className="sep"></div>
          : (
            <div key={i} className={'it' + (it.primary ? ' primary' : '')} onClick={() => { onClose(); it.fn(); }}>
              {it.icon && <Icon name={it.icon} size={15} sw={1.7}></Icon>}{it.label}
            </div>
          ))}
      </div>
    </React.Fragment>
  );
}

function QuickCapture({ store, onClose, autoRec }) {
  const [text, setText] = React.useState('');
  const [sentId, setSentId] = React.useState(null);
  const [recSec, setRecSec] = React.useState(autoRec ? 0 : null);
  const taRef = React.useRef(null);
  const voiceIdx = React.useRef(1);

  React.useEffect(() => { if (taRef.current && !autoRec) taRef.current.focus(); }, []);
  React.useEffect(() => {
    if (recSec === null) return;
    const t = setInterval(() => setRecSec(s => (s === null ? null : s + 1)), 1000);
    return () => clearInterval(t);
  }, [recSec === null]);

  const sent = sentId ? store.fragments.find(f => f.id === sentId) : null;
  React.useEffect(() => {
    if (sent && sent.status === 'done') {
      const t = setTimeout(onClose, 1500);
      return () => clearTimeout(t);
    }
  }, [sent && sent.status]);

  const send = (payload) => { setSentId(store.addFragment({ from: '宠物', ...payload })); };
  const sendText = () => {
    const t = text.trim();
    if (!t) return;
    send({ text: t, kind: 'text', meta: { src: '文字', srcIcon: 'pen' } });
  };
  const stopRec = () => {
    const s = VOICE_SAMPLES[voiceIdx.current++ % VOICE_SAMPLES.length];
    send({ text: s.text, kind: 'voice', meta: { dur: s.dur, src: '语音 ' + s.dur, srcIcon: 'mic' } });
    setRecSec(null);
  };

  return (
    <div className="qcap">
      <div className="h">
        <Icon name="spark" size={14} sw={1.6} color="#33604F"></Icon>
        <span className="t">随手记一条，AI 帮你归位</span>
        <span className="esc">Esc</span>
      </div>
      {sent ? (
        <div className="result">
          {sent.status === 'processing'
            ? <React.Fragment><span className="spin"></span>AI 理解中…正在同步到手机</React.Fragment>
            : <React.Fragment><CatChip cat={sent.cat} topic={sent.topic}></CatChip>已存入沉淀库</React.Fragment>}
        </div>
      ) : recSec !== null ? (
        <div className="rec">
          <Icon name="mic" size={16} color="#BF5B3F"></Icon>
          <Wave n={18} seed={2.4} color="#BF5B3F"></Wave>
          <span className="dur">{String(Math.floor(recSec / 60)).padStart(2, '0')}:{String(recSec % 60).padStart(2, '0')}</span>
          <button className="stop" onClick={stopRec}>结束并发送</button>
        </div>
      ) : (
        <React.Fragment>
          <textarea ref={taRef} value={text} onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); } }}
            placeholder="想到什么就写什么，回车发送…"></textarea>
          <div className="row">
            <button className="tool" title="语音输入" onClick={() => setRecSec(0)}><Icon name="mic" size={16}></Icon></button>
            <button className="tool" title="发一张图片" onClick={() => send({ text: IMAGE_TEXT, kind: 'image', meta: { img: WHITEBOARD_IMG, src: '图片 OCR', srcIcon: 'scan' } })}><Icon name="image" size={16}></Icon></button>
            <button className="tool" title="发一条链接" onClick={() => send({ text: LINK_SAMPLE.text, kind: 'link', meta: { link: LINK_SAMPLE, src: '链接', srcIcon: 'link' } })}><Icon name="link" size={15}></Icon></button>
            <button className="send" disabled={!text.trim()} onClick={sendText}><Icon name="send" size={14} sw={1.8}></Icon>发送</button>
          </div>
        </React.Fragment>
      )}
    </div>
  );
}

function DesktopPet({ store, size, onQuick, onMenu }) {
  return (
    <React.Fragment>
      {store.petMsg && <div className="pet-say">{store.petMsg}</div>}
      <div className={'pet' + (store.petMsg ? ' excited' : '')} style={{ width: size, height: size }}
        title="点击记一条碎片 · 右键更多"
        onClick={onQuick}
        onContextMenu={e => { e.preventDefault(); onMenu(e); }}>
        <img src={PET_IMG} alt="拾穗小麻雀"></img>
      </div>
      <span className="pet-hint">点击记录 · 右键菜单 · Alt+Space 唤醒</span>
    </React.Fragment>
  );
}

function ArticleCard({ store, onMenu }) {
  const fullText = '外呼的开场白话术对前 10 秒挂断率影响显著：先报来意、再给选项的句式，比直接推销的挂断率低约三成。建议试点组按「来意 + 选项」结构重写话术，并保留原话术做对照。';
  const handleMenu = e => {
    e.preventDefault();
    const sel = (window.getSelection() || '').toString().trim();
    onMenu(e, [
      { label: sel ? '发送至拾穗（选中文字）' : '发送至拾穗（整段）', icon: 'send', primary: true, fn: () => store.addFragment({ text: sel || fullText, kind: 'text', from: '电脑', meta: { src: '选中即送', srcIcon: 'scan' } }) },
      { label: '复制', icon: 'pen', fn: () => { try { navigator.clipboard.writeText(sel || fullText); } catch (err) { /* 剪贴板不可用时忽略 */ } } },
    ]);
  };
  return (
    <div className="desk-card article-card" onContextMenu={handleMenu}>
      <div className="bar"><Icon name="link" size={12}></Icon><span className="t">网页摘录</span><span className="mono">reading.tech-notes.cn</span></div>
      <div className="body">
        <h4>开场白话术与外呼挂断率</h4>
        <p>{fullText}</p>
        <div className="hint"><Icon name="scan" size={12} sw={1.8}></Icon>选中任意文字 → 右键 → 发送至拾穗</div>
      </div>
    </div>
  );
}

function PhotoCard({ store, scanning, onOcr }) {
  return (
    <div className="desk-card photo-card">
      <div className="bar"><Icon name="image" size={12}></Icon><span className="t">会议白板.jpg</span></div>
      <img src={WHITEBOARD_IMG} alt="会议白板照片"></img>
      {scanning && <div className="scanline"></div>}
      <div className="act">
        <span>{scanning ? 'OCR 识别中…' : '纸质 / 白板材料'}</span>
        <button onClick={onOcr} disabled={scanning}><Icon name="scan" size={12} sw={1.8}></Icon>OCR 扫描</button>
      </div>
    </div>
  );
}

Object.assign(window, { ContextMenu, QuickCapture, DesktopPet, ArticleCard, PhotoCard });