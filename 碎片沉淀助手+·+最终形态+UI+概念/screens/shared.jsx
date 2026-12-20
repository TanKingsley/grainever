/* 拾穗 · 共享元件：图标、分类体系、沉积层条、波形 */
const CATS = {
  proj:  { label: '项目', color: '#4C5E9C', soft: '#EAEDF6', icon: 'folder' },
  think: { label: '思考', color: '#A8752C', soft: '#F5EDDD', icon: 'bulb' },
  know:  { label: '知识', color: '#2F7A68', soft: '#E4F0EC', icon: 'book' },
  todo:  { label: '待办', color: '#BF5B3F', soft: '#F7E8E2', icon: 'check' },
};

const ICON_PATHS = {
  mic: <g><rect x="9" y="3" width="6" height="11" rx="3"></rect><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"></path><path d="M12 18v3"></path></g>,
  image: <g><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"></rect><circle cx="9" cy="10" r="1.6"></circle><path d="M4.5 17.5l4.5-4.5 3.5 3.5 3-3 4 4"></path></g>,
  link: <g><path d="M10 14a4.2 4.2 0 0 0 6 0l3-3a4.24 4.24 0 0 0-6-6l-1.2 1.2"></path><path d="M14 10a4.2 4.2 0 0 0-6 0l-3 3a4.24 4.24 0 0 0 6 6l1.2-1.2"></path></g>,
  plus: <g><path d="M12 5v14M5 12h14"></path></g>,
  send: <g><path d="M4 12l16-7-4.5 14-3.5-5.5L4 12z"></path><path d="M12 13.5L20 5"></path></g>,
  search: <g><circle cx="11" cy="11" r="6.5"></circle><path d="M16 16l4.5 4.5"></path></g>,
  spark: <g><path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8L12 3.5z"></path><path d="M18.5 16.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z"></path></g>,
  check: <g><path d="M5 12.5l4.5 4.5L19 7.5"></path></g>,
  clock: <g><circle cx="12" cy="12" r="8.5"></circle><path d="M12 7.5V12l3 2.5"></path></g>,
  back: <g><path d="M14.5 5.5L8 12l6.5 6.5"></path></g>,
  chev: <g><path d="M9.5 5.5L16 12l-6.5 6.5"></path></g>,
  pen: <g><path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z"></path><path d="M14.5 6.5l3 3"></path></g>,
  folder: <g><path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7z"></path></g>,
  bulb: <g><path d="M9 18h6M10 21h4"></path><path d="M12 3a6 6 0 0 1 3.5 10.9c-.8.6-1.5 1.3-1.5 2.1h-4c0-.8-.7-1.5-1.5-2.1A6 6 0 0 1 12 3z"></path></g>,
  book: <g><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5V5.5z"></path><path d="M4 18a2.5 2.5 0 0 1 2.5-2.5H20"></path></g>,
  list: <g><path d="M8.5 6h12M8.5 12h12M8.5 18h12"></path><circle cx="4" cy="6" r="1"></circle><circle cx="4" cy="12" r="1"></circle><circle cx="4" cy="18" r="1"></circle></g>,
  chart: <g><path d="M4 20V4"></path><path d="M4 20h16"></path><path d="M8.5 16v-5M13 16V8M17.5 16v-3"></path></g>,
  calendar: <g><rect x="3.5" y="5" width="17" height="15.5" rx="2"></rect><path d="M3.5 9.5h17M8 3v4M16 3v4"></path></g>,
  refresh: <g><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"></path><path d="M19.5 3.5v3.7h-3.7"></path></g>,
  more: <g><circle cx="5" cy="12" r="1.1"></circle><circle cx="12" cy="12" r="1.1"></circle><circle cx="19" cy="12" r="1.1"></circle></g>,
  scan: <g><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"></path><path d="M4 12h16"></path></g>,
  up: <g><path d="M7 17L17 7M9 7h8v8"></path></g>,
  play: <g><path d="M8 5.5l10 6.5-10 6.5v-13z"></path></g>,
  inbox: <g><path d="M4 13l2.5-7.5h11L20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-5z"></path><path d="M4 13h5l1.5 2.5h3L15 13h5"></path></g>,
  tag: <g><path d="M4 4h7l9 9-7 7-9-9V4z"></path><circle cx="8.5" cy="8.5" r="1.3"></circle></g>,
};

function Icon({ name, size = 20, sw = 1.7, color = 'currentColor', fill = false, style }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={fill ? color : 'none'}
      stroke={fill ? 'none' : color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0, display: 'block', ...style }}>
      {ICON_PATHS[name]}
    </svg>
  );
}

/* 签名元素：四色沉积层条，段宽 = 数量占比 */
function StratBar({ counts = [12, 28, 19, 5], height = 6 }) {
  const colors = [CATS.proj.color, CATS.think.color, CATS.know.color, CATS.todo.color];
  return (
    <div className="strat" style={{ height }}>
      {counts.map((n, i) => (
        <i key={i} style={{ flexGrow: n, background: colors[i], height }}></i>
      ))}
    </div>
  );
}

function CatChip({ cat, topic, lg = false }) {
  const c = CATS[cat];
  return (
    <span className={'cat-chip' + (lg ? ' lg' : '')} style={{ background: c.soft, color: c.color }}>
      <i className="dot" style={{ background: c.color }}></i>
      {c.label}{topic ? ' · #' + topic : ''}
    </span>
  );
}

function Wave({ n = 24, seed = 1, color }) {
  const hs = Array.from({ length: n }, (_, i) => 5 + Math.abs(Math.sin((i + 1) * seed * 2.7)) * 15);
  return (
    <div className="wave">
      {hs.map((h, i) => <i key={i} style={{ height: h, ...(color ? { background: color } : {}) }}></i>)}
    </div>
  );
}

/* 品牌标：三层沉积 */
function Logo({ size = 26 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" style={{ flexShrink: 0, display: 'block' }}>
      <rect x="1" y="1" width="30" height="30" rx="9" fill="#33604F"></rect>
      <rect x="8" y="9" width="16" height="3.2" rx="1.6" fill="#F3F4F0" opacity=".95"></rect>
      <rect x="10" y="14.4" width="12" height="3.2" rx="1.6" fill="#F3F4F0" opacity=".7"></rect>
      <rect x="12.5" y="19.8" width="7" height="3.2" rx="1.6" fill="#F3F4F0" opacity=".45"></rect>
    </svg>
  );
}

Object.assign(window, { CATS, Icon, StratBar, CatChip, Wave, Logo });