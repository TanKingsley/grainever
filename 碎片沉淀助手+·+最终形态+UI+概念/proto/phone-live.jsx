/* 手机端 · 可交互捕捉屏：输入 / 语音 / 图片 / 链接 + AI 详情纠正 + 沉淀库 / 周报弹层 */
function PhoneLive({ store }) {
  const [input, setInput] = React.useState('');
  const [recSec, setRecSec] = React.useState(null);
  const [sheet, setSheet] = React.useState(null);
  const streamRef = React.useRef(null);
  const voiceIdx = React.useRef(0);

  React.useEffect(() => {
    const el = streamRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [store.fragments.length]);

  React.useEffect(() => {
    if (recSec === null) return;
    const t = setInterval(() => setRecSec(s => (s === null ? null : s + 1)), 1000);
    return () => clearInterval(t);
  }, [recSec === null]);

  const sendText = () => {
    const t = input.trim();
    if (!t) return;
    store.addFragment({ text: t, kind: 'text', from: '手机', meta: { src: '文字', srcIcon: 'pen' } });
    setInput('');
  };
  const sendImage = () => store.addFragment({ text: IMAGE_TEXT, kind: 'image', from: '手机', meta: { img: WHITEBOARD_IMG, src: '图片 OCR', srcIcon: 'scan' } });
  const sendLink = () => store.addFragment({ text: LINK_SAMPLE.text, kind: 'link', from: '手机', meta: { link: LINK_SAMPLE, src: '链接', srcIcon: 'link' } });
  const toggleRec = () => {
    if (recSec === null) { setRecSec(0); return; }
    const s = VOICE_SAMPLES[voiceIdx.current++ % VOICE_SAMPLES.length];
    store.addFragment({ text: s.text, kind: 'voice', from: '手机', meta: { dur: s.dur, src: '语音 ' + s.dur, srcIcon: 'mic' } });
    setRecSec(null);
  };

  const bubble = f => {
    if (f.kind === 'voice') return (
      <div className="cap-bubble voice clickable" onClick={() => setSheet({ type: 'ai', id: f.id })}>
        <Icon name="play" size={15} fill color="#33604F"></Icon>
        <Wave n={20} seed={1.7}></Wave>
        <span className="dur">{f.dur || '0:12'}</span>
      </div>
    );
    if (f.kind === 'image') return (
      <div className="cap-img clickable" style={{ cursor: 'pointer' }} onClick={() => setSheet({ type: 'ai', id: f.id })}>
        <img src={f.img || WHITEBOARD_IMG} alt="图片碎片"></img>
      </div>
    );
    if (f.kind === 'link') {
      const l = f.link || LINK_SAMPLE;
      return (
        <div className="cap-bubble link clickable" onClick={() => setSheet({ type: 'ai', id: f.id })}>
          <div className="cap-link-row">
            <span className="cap-link-ic"><Icon name="link" size={16}></Icon></span>
            <div>
              <div className="cap-link-t">{l.title}</div>
              <div className="cap-link-d">{l.domain} · {f.status === 'done' ? '已抓取摘要' : '抓取中…'}</div>
            </div>
          </div>
        </div>
      );
    }
    return <div className="cap-bubble clickable" onClick={() => setSheet({ type: 'ai', id: f.id })}>{f.text}</div>;
  };

  const detail = sheet && sheet.type === 'ai' ? store.fragments.find(f => f.id === sheet.id) : null;

  return (
    <div className="ph" data-screen-label="手机·可交互捕捉">
      <div className="ph-head">
        <div className="ph-brand"><Logo size={27}></Logo><span className="name">拾穗</span></div>
        <div className="ph-tools">
          <span className="icon-btn" title="沉淀库" onClick={() => setSheet({ type: 'lib' })}><Icon name="list" size={18}></Icon></span>
          <span className="icon-btn" title="每周报告" onClick={() => setSheet({ type: 'weekly' })}><Icon name="chart" size={18}></Icon></span>
        </div>
      </div>
      <div className="ph-datebar">
        <span className="mono">12.17</span> 周三 · 已拾起 {store.fragments.length} 条碎片
        <span className="ph-sync" style={{ marginLeft: 'auto' }}><Icon name="refresh" size={11} sw={2}></Icon>已同步</span>
      </div>

      <div className="cap-stream live" ref={streamRef}>
        {store.fragments.slice().reverse().map(f => (
          <div className="cap-item" key={f.id}>
            {bubble(f)}
            {f.status === 'processing'
              ? <span className="cap-ai"><span className="spin"></span>AI 理解中…</span>
              : (
                <span className="cap-ai">
                  <Icon name="spark" size={12} sw={1.5}></Icon>
                  <i className="dot" style={{ background: CATS[f.cat].color }}></i>
                  {CATS[f.cat].label} · #{f.topic}
                  <span className="cap-from">{f.time} · {f.from}</span>
                </span>
              )}
          </div>
        ))}
      </div>

      <div className="cap-composer">
        {recSec !== null && (
          <div className="rec-bar">
            <Icon name="mic" size={15} sw={1.8}></Icon>正在聆听…再点一下麦克风结束
            <span className="dur">{String(Math.floor(recSec / 60)).padStart(2, '0')}:{String(recSec % 60).padStart(2, '0')}</span>
          </div>
        )}
        <div className="cap-hint">像发消息一样丢给自己 · 回车发送</div>
        <div className="cap-bar">
          <div className="cap-input live">
            <input value={input} onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') sendText(); }}
              placeholder="记点什么…"></input>
            <span className="ib" title="发一张图片" onClick={sendImage}><Icon name="image" size={19}></Icon></span>
            <span className="ib" title="发一条链接" onClick={sendLink}><Icon name="link" size={18}></Icon></span>
            {input.trim()
              ? <span className="ib" title="发送" onClick={sendText}><Icon name="send" size={19} color="#33604F"></Icon></span>
              : null}
          </div>
          <button className={'cap-mic' + (recSec !== null ? ' rec' : '')} onClick={toggleRec} title="语音输入">
            <Icon name="mic" size={24} sw={1.8}></Icon>
          </button>
        </div>
      </div>

      {sheet && <div className="ph-sheet-back" onClick={() => setSheet(null)}></div>}

      {detail && (
        <div className="ph-sheet">
          <div className="grab"></div>
          <div className="sh">
            <span className="t">AI 理解结果</span>
            <span className="x" onClick={() => setSheet(null)}><Icon name="back" size={15} sw={2}></Icon></span>
          </div>
          {detail.kind === 'voice' && (
            <div className="ai-raw" style={{ marginBottom: 10 }}>
              <Icon name="play" size={14} fill color="#5C6B63"></Icon>
              <Wave n={18} seed={2.1} color="#96A29A"></Wave>
              <span className="dur">{detail.dur}</span>
              <span className="lab" style={{ marginLeft: 'auto' }}>原始语音 · 可回放</span>
            </div>
          )}
          <div className="ai-card">
            <div className="ai-card-head">
              <Icon name="spark" size={15} sw={1.6} color="#33604F"></Icon>
              <span className="t">{detail.status === 'processing' ? '正在理解…' : '整理后的文字'}</span>
              <span className="cap-from">{detail.time} · 来自{detail.from}</span>
            </div>
            <p className="ai-text" style={{ margin: 0 }}>{detail.text}</p>
            {detail.status === 'done' && (
              <React.Fragment>
                <div className="ai-sep"></div>
                <div className="ai-row">
                  <span className="k">分类</span>
                  <span className="v"><CatChip cat={detail.cat} topic={detail.topic} lg></CatChip></span>
                </div>
                <div className="ai-row">
                  <span className="k">标签</span>
                  <span className="v">{detail.tags.map(t => <span key={t} className="tag">#{t}</span>)}</span>
                </div>
                {detail.due && (
                  <div className="ai-due"><Icon name="clock" size={15} sw={1.8}></Icon>识别到时限「{detail.due}」· 已生成待办</div>
                )}
                <div className="ai-sep"></div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>分错了？点一下正确的分类，全端立即生效：</div>
                <div className="fix-cats">
                  {Object.entries(CATS).map(([k, c]) => (
                    <span key={k} className={'cat-chip' + (detail.cat === k ? ' on' : '')}
                      style={{ background: c.soft, color: c.color }}
                      onClick={() => store.reclassify(detail.id, k)}>
                      <i className="dot" style={{ background: c.color }}></i>{c.label}
                    </span>
                  ))}
                </div>
              </React.Fragment>
            )}
          </div>
        </div>
      )}

      {sheet && sheet.type === 'lib' && (
        <div className="ph-sheet">
          <div className="grab"></div>
          <div className="sh">
            <span className="t">沉淀库 · {store.fragments.length} 条</span>
            <span className="x" onClick={() => setSheet(null)}><Icon name="back" size={15} sw={2}></Icon></span>
          </div>
          {store.fragments.map(f => (
            <div className="lib-row" key={f.id} onClick={() => setSheet({ type: 'ai', id: f.id })} style={{ cursor: 'pointer' }}>
              <i className="dot" style={{ background: f.status === 'done' ? CATS[f.cat].color : '#C4CABF' }}></i>
              <span className="t">{f.text}</span>
              <span className="d">{f.day === '今天' ? f.time : f.day}</span>
            </div>
          ))}
        </div>
      )}

      {sheet && sheet.type === 'weekly' && (
        <div className="ph-sheet">
          <div className="grab"></div>
          <div className="sh">
            <span className="t">每周沉淀报告</span>
            <span className="x" onClick={() => setSheet(null)}><Icon name="back" size={15} sw={2}></Icon></span>
          </div>
          <div style={{ '--ios-safe-top': '0px', '--ios-safe-bottom': '0px', height: 640 }}>
            <PhoneWeekly></PhoneWeekly>
          </div>
        </div>
      )}
    </div>
  );
}

Object.assign(window, { PhoneLive });