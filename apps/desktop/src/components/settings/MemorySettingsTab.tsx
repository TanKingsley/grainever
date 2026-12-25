import { useEffect, useState } from 'react';
import { api, type Memory, type MemoryKind } from '../../lib/api';
import { Icon } from '../Icon';
import { MiniSelect } from '../MiniSelect';

const MEM_KINDS: { k: MemoryKind; label: string }[] = [
  { k: 'preference', label: '偏好' },
  { k: 'project', label: '项目' },
  { k: 'convention', label: '约定' },
  { k: 'fact', label: '事实' },
];
const memLabel = (k: MemoryKind) => MEM_KINDS.find((m) => m.k === k)?.label ?? '事实';

/** 长期记忆设置 */
export default function MemorySettingsTab({ aiEnabled }: { aiEnabled: boolean }) {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [memKind, setMemKind] = useState<MemoryKind>('preference');
  const [memContent, setMemContent] = useState('');
  const [memBusy, setMemBusy] = useState(false);
  const [memMsg, setMemMsg] = useState('');

  useEffect(() => {
    api.listMemories().then(setMemories).catch(() => undefined);
  }, []);

  const extractMemories = async () => {
    if (memBusy) return;
    setMemBusy(true);
    setMemMsg('');
    try {
      const r = await api.extractMemories();
      setMemories(r.memories);
      setMemMsg(`提取完成：本次新增/更新 ${r.extracted} 条，共 ${r.memories.length} 条长期记忆`);
    } catch (e) {
      setMemMsg(e instanceof Error ? e.message : '提取失败');
    } finally {
      setMemBusy(false);
    }
  };

  const addMemory = async () => {
    const content = memContent.trim();
    if (!content || memBusy) return;
    setMemBusy(true);
    setMemMsg('');
    try {
      await api.addMemory({ kind: memKind, content });
      setMemContent('');
      setMemories(await api.listMemories());
      setMemMsg('已添加');
    } catch (e) {
      setMemMsg(e instanceof Error ? e.message : '添加失败');
    } finally {
      setMemBusy(false);
    }
  };

  const removeMemory = async (id: string) => {
    try {
      await api.deleteMemory(id);
      setMemories((ms) => ms.filter((m) => m.id !== id));
    } catch (e) {
      setMemMsg(e instanceof Error ? e.message : '删除失败');
    }
  };

  return (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">长期记忆</div>
                    <div className="sm-pane-sub">
                      偏好、进行中的项目、约定等稳定信息；检索问答时作为背景注入，不作为引用依据。
                    </div>
                  </div>
                  <div className="sm-pane-actions">
                    {memMsg && <span className="st-saved">{memMsg}</span>}
                    <button
                      className="dk-btn ghost"
                      disabled={memBusy || !aiEnabled}
                      title={!aiEnabled ? '需要先配置对话模型并保存' : ''}
                      onClick={() => void extractMemories()}
                    >
                      <Icon name="spark" size={13} />
                      {memBusy ? '处理中…' : '从最近碎片提取'}
                    </button>
                  </div>
                </div>

                <div className="st-mem-list" style={{ marginTop: 0 }}>
                  {memories.length === 0 && (
                    <span className="st-foot-msg">
                      还没有长期记忆。可以手动添加一条，或配置对话模型后点右上角从最近碎片提取。
                    </span>
                  )}
                  {memories.map((m) => (
                    <span key={m.id} className="st-mem-chip">
                      <i>{memLabel(m.kind)}</i>
                      {m.content}
                      <button title="删除这条记忆" onClick={() => void removeMemory(m.id)}>
                        ×
                      </button>
                    </span>
                  ))}
                </div>

                <div className="st-mem-add">
                  <MiniSelect
                    value={memKind}
                    options={MEM_KINDS.map((m) => ({ value: m.k, label: m.label }))}
                    onChange={(v) => setMemKind(v as MemoryKind)}
                  />
                  <input
                    placeholder="手动添加一条长期记忆，例如：我习惯用语音记录想法"
                    value={memContent}
                    onChange={(e) => setMemContent(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void addMemory();
                    }}
                  />
                  <button className="st-ghost-btn" disabled={!memContent.trim() || memBusy} onClick={() => void addMemory()}>
                    添加
                  </button>
                </div>
              </div>
  );
}
