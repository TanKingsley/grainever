/* 拾穗 · 共享数据层：AI 分类引擎、种子碎片、示例素材 */
const WHITEBOARD_IMG = '/spark/app/app_17m54yf4a44/runtime/api/v1/storage/object/bucket_aadleojvllo3w_static/static%2Faadleof2klmeg_ve_miaoda';
const PET_IMG = '/spark/app/app_17m54yf4a44/runtime/api/v1/storage/object/bucket_aadleojvllo3w_static/static%2Faadleoj3aqmfu_ve_miaoda';

const LINK_SAMPLE = {
  title: 'ASR 在嘈杂环境下的识别优化实践',
  domain: 'tech-notes.cn',
  text: '前端降噪 + 热词表能明显提升专有名词准确率，适用于外呼录音质检。',
};
const IMAGE_TEXT = '白板要点：试点先小流量验证再放量；两处风险点已圈注，放量前需复核。';
const VOICE_SAMPLES = [
  { text: '外呼试点先跑两周：接通率按时段分组统计，对照组只更换开场白话术。', dur: '0:42' },
  { text: '碎片工具的关键不是记下来，而是过几天还能被再次看见，不然和发给自己的微信没区别。', dur: '0:18' },
  { text: '周五前把三家 ASR 供应商的报价整理成一页对比，发给试点组。', dur: '0:15' },
];

/* 简易 AI 理解：四分类 + 主题 + 标签 + 时限 */
function classify(text, kind) {
  const t = text || '';
  let cat = 'think', due = null;
  const dueM = t.match(/(周五前|周五|明天|下周一|今天内|本周内)/);
  if (dueM && /前|记得|把|整理|发|提交|完成/.test(t)) { cat = 'todo'; due = dueM[1].replace('前', ''); }
  else if (/外呼|试点|供应商|报价|数据小结|项目/.test(t)) cat = 'proj';
  else if (kind === 'link' || /学习|文章|实践|准确率|降噪|热词|原理|教程|知识/.test(t)) cat = 'know';
  let topic;
  if (/外呼|试点|话术|接通率|报价|供应商/.test(t)) topic = '外呼项目';
  else if (/ASR|语音识别|降噪|热词|转写/.test(t)) topic = 'ASR选型';
  else if (/时间|通勤|效率/.test(t)) topic = '时间管理';
  else if (/碎片|工具|记录|沉淀|入口|提醒/.test(t)) topic = '产品构想';
  else topic = cat === 'know' ? '学习笔记' : cat === 'proj' ? '工作项目' : '随想';
  const pool = ['话术', '接通率', '对照试验', '试点节奏', 'ASR', '降噪', '热词', '报价', '时间管理', '重现机制', '入口设计', 'OCR'];
  let tags = pool.filter(k => t.includes(k)).slice(0, 3);
  if (!tags.length) tags = { proj: ['项目进展'], think: ['随想'], know: ['学习笔记'], todo: [due || '待办'] }[cat];
  return { cat, topic, tags, due };
}

const SEED_FRAGMENTS = [
  { id: 's1', day: '今天', time: '14:40', kind: 'image', from: '手机', status: 'done', cat: 'proj', topic: '外呼项目', tags: ['试点节奏', '流程'], text: '会后白板：试点流程改为「先小流量验证，再放量」，风险点圈了两处。', src: '白板 OCR', srcIcon: 'scan', img: WHITEBOARD_IMG },
  { id: 's2', day: '今天', time: '09:12', kind: 'voice', from: '手机', status: 'done', cat: 'think', topic: '产品构想', tags: ['重现机制'], dur: '0:42', text: '碎片工具的关键不是记下来，而是过几天还能被再次看见，否则和发给自己的微信没区别。', src: '语音 0:42', srcIcon: 'mic' },
  { id: 's3', day: '昨天', time: '21:03', kind: 'link', from: '电脑', status: 'done', cat: 'know', topic: 'ASR选型', tags: ['降噪', '热词'], text: 'ASR 在嘈杂环境下的识别优化实践：前端降噪 + 热词表能明显提升专有名词准确率。', src: '网页剪藏', srcIcon: 'link', link: LINK_SAMPLE },
  { id: 's4', day: '昨天', time: '16:20', kind: 'text', from: '手机', status: 'done', cat: 'todo', topic: '外呼项目', tags: ['周五', '报价'], due: '周五', text: '周五前把三家 ASR 供应商的报价整理成一页对比，发给试点组。', src: '文字', srcIcon: 'pen' },
  { id: 's5', day: '本周早些', time: '11:32', kind: 'voice', from: '手机', status: 'done', cat: 'proj', topic: '外呼项目', tags: ['对照试验', '话术'], dur: '1:05', text: '外呼接通率不能只看号码质量，时段和开场白话术的影响可能更大，值得做对照试验。', src: '语音 1:05', srcIcon: 'mic' },
  { id: 's6', day: '本周早些', time: '08:47', kind: 'text', from: '电脑', status: 'done', cat: 'think', topic: '时间管理', tags: ['入口设计'], text: '通勤路上的碎片思考最容易被丢掉，语音入口要在锁屏也一步可达。', src: '文字', srcIcon: 'pen' },
];

function nowTime() {
  const d = new Date();
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

/* 碎片仓库 + 跨端同步事件 */
function useFragmentStore() {
  const [fragments, setFragments] = React.useState(SEED_FRAGMENTS);
  const [toasts, setToasts] = React.useState([]);
  const [petMsg, setPetMsg] = React.useState(null);
  const [beam, setBeam] = React.useState(null);
  const [pulse, setPulse] = React.useState(0);
  const timers = React.useRef([]);
  React.useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const later = (fn, ms) => { timers.current.push(setTimeout(fn, ms)); };

  const toast = (device, text) => {
    const id = 't' + Date.now() + Math.random();
    setToasts(ts => [...ts, { id, device, text }]);
    later(() => setToasts(ts => ts.filter(t => t.id !== id)), 2600);
  };

  const addFragment = ({ text, kind = 'text', from = '手机', meta = {} }) => {
    const id = 'f' + Date.now() + Math.random().toString(36).slice(2, 6);
    const base = { id, text, kind, from, status: 'processing', day: '今天', time: nowTime(), fresh: true, ...meta };
    setFragments(fs => [base, ...fs]);
    later(() => {
      const r = classify(text, kind);
      setFragments(fs => fs.map(f => (f.id === id ? { ...f, ...r, status: 'done' } : f)));
      const label = CATS[r.cat].label;
      const srcName = from === '手机' ? '手机' : from === '宠物' ? '桌面宠物' : '电脑';
      if (from === '手机') {
        toast('desk', '已从手机同步 · ' + label + ' ×1');
        setPetMsg('手机来了一条，已帮你归入「' + label + '」');
      } else {
        toast('phone', '已从' + srcName + '同步 · ' + label + ' ×1');
        setPetMsg('收好了！归入「' + label + ' · #' + r.topic + '」，手机上也看到了');
      }
      setBeam({ id, dir: from === '手机' ? 'l2r' : 'r2l' });
      setPulse(p => p + 1);
      later(() => setBeam(b => (b && b.id === id ? null : b)), 1100);
      later(() => setPetMsg(m => (m && m.includes(label) ? null : m)), 3400);
    }, 1000);
    return id;
  };

  const reclassify = (id, cat) => {
    setFragments(fs => fs.map(f => (f.id === id ? { ...f, cat } : f)));
    toast('desk', '已纠正为「' + CATS[cat].label + '」· 全端生效');
    setPulse(p => p + 1);
  };

  const toggleTodo = id => setFragments(fs => fs.map(f => (f.id === id ? { ...f, done: !f.done } : f)));

  return { fragments, toasts, petMsg, setPetMsg, beam, pulse, addFragment, reclassify, toggleTodo, toast };
}

Object.assign(window, { WHITEBOARD_IMG, PET_IMG, LINK_SAMPLE, IMAGE_TEXT, VOICE_SAMPLES, classify, nowTime, useFragmentStore });