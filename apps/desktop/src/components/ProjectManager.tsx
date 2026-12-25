import { useEffect, useState } from 'react';
import { api, type Project } from '../lib/api';
import { Icon } from './Icon';
import Modal from './Modal';

const COLORS = [
  '#2F6B5F',
  '#3B5B73',
  '#B5763A',
  '#9E473A',
  '#6C5B9C',
  '#2C8A7A',
  '#C26A8E',
  '#4B5563',
];

function splitAliases(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);
}

export default function ProjectManager({
  focusProjectId,
  onClose,
  onChanged,
}: {
  focusProjectId?: string | null;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const [items, setItems] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [aliasesText, setAliasesText] = useState('');
  const [color, setColor] = useState(COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const current = creating ? null : items.find((p) => p.id === selectedId) ?? null;

  const fillForm = (p: Project | null) => {
    setCreating(!p);
    setSelectedId(p?.id ?? null);
    setName(p?.name ?? '');
    setDescription(p?.description ?? '');
    setAliasesText((p?.aliases ?? []).join(', '));
    setColor(p?.color ?? COLORS[0]);
    setErr('');
    setMsg('');
    setConfirmDelete(false);
  };

  const refresh = async (selectId?: string | null) => {
    const list = await api.listProjects(true);
    setItems(list);
    if (selectId !== undefined) {
      const target = list.find((p) => p.id === selectId) ?? list[0] ?? null;
      fillForm(target);
    }
    return list;
  };

  useEffect(() => {
    void (async () => {
      setLoading(true);
      try {
        const list = await api.listProjects(true);
        setItems(list);
        const target =
          (focusProjectId ? list.find((p) => p.id === focusProjectId) : null) ??
          list[0] ??
          null;
        fillForm(target);
      } catch (e) {
        setErr(e instanceof Error ? e.message : '加载项目失败');
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    const n = name.trim();
    if (!n || busy) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const payload = {
        name: n,
        description: description.trim(),
        aliases: splitAliases(aliasesText),
        color,
      };
      const saved = creating
        ? await api.createProject(payload)
        : await api.updateProject(selectedId!, payload);
      await refresh(saved.id);
      setMsg(creating ? '项目已创建' : '已保存');
      await onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const toggleArchive = async () => {
    if (!current || busy) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const archived = !current.archived_at;
      await api.updateProject(current.id, { archived });
      await refresh(current.id);
      setMsg(archived ? '项目已冻结' : '项目已恢复');
      await onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!current || busy) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      window.setTimeout(() => setConfirmDelete(false), 3000);
      return;
    }
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await api.deleteProject(current.id);
      const list = await refresh(null);
      fillForm(list[0] ?? null);
      setMsg('项目已删除，原有碎片回到未归属状态');
      await onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '删除失败');
    } finally {
      setBusy(false);
      setConfirmDelete(false);
    }
  };

  return (
    <Modal
      backdropClassName="pm-backdrop"
      panelClassName="project-manager"
      ariaLabel="项目管理"
      onClose={onClose}
      closeOnBackdrop={!busy}
      closeOnEscape={!busy}
    >
        <div className="pm-head">
          <span>项目管理</span>
          <button className="cal-modal-x" onClick={onClose} disabled={busy}>
            ×
          </button>
        </div>
        <div className="pm-body">
          <div className="pm-list">
            <button
              type="button"
              className={'pm-add' + (creating ? ' on' : '')}
              onClick={() => fillForm(null)}
            >
              <Icon name="plus" size={12} sw={2} />
              新建项目
            </button>
            {loading ? (
              <div className="pm-empty">加载中…</div>
            ) : items.length === 0 ? (
              <div className="pm-empty">还没有项目</div>
            ) : (
              items.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className={
                    'pm-item' +
                    (selectedId === p.id && !creating ? ' on' : '') +
                    (p.archived_at ? ' frozen' : '')
                  }
                  onClick={() => fillForm(p)}
                >
                  <span className="dot" style={{ background: p.color }} />
                  <span className="name">{p.name}</span>
                  {p.archived_at && <span className="frozen-tag">已冻结</span>}
                </button>
              ))
            )}
          </div>
          <div className="pm-form">
            <div className="pm-form-title">
              {creating
                ? '新建项目'
                : current?.archived_at
                  ? '编辑已冻结项目'
                  : '编辑项目'}
            </div>
            <label className="pm-field">
              <span>项目名</span>
              <input
                value={name}
                maxLength={32}
                placeholder="1–32 个字符，不含空格和斜杠"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="pm-field">
              <span>描述</span>
              <input
                value={description}
                maxLength={200}
                placeholder="可选，用于帮助 AI 判断项目归属"
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <label className="pm-field">
              <span>别名</span>
              <input
                value={aliasesText}
                placeholder="用逗号分隔，如：拾穗, grainever"
                onChange={(e) => setAliasesText(e.target.value)}
              />
            </label>
            <div className="pm-color-row">
              <span>颜色</span>
              <div className="pm-swatches">
                {COLORS.map((c) => (
                  <button
                    type="button"
                    key={c}
                    className={'pm-swatch' + (color === c ? ' on' : '')}
                    style={{ background: c }}
                    title={c}
                    onClick={() => setColor(c)}
                  />
                ))}
              </div>
            </div>
            {err && <div className="cal-form-err">{err}</div>}
            {msg && <div className="pm-msg">{msg}</div>}
            <div className="pm-actions">
              <button
                type="button"
                className="cal-primary-btn"
                disabled={!name.trim() || busy}
                onClick={() => void save()}
              >
                {busy ? '保存中…' : creating ? '创建项目' : '保存'}
              </button>
              {!creating && current && (
                <>
                  <button
                    type="button"
                    className="cal-ghost-btn"
                    disabled={busy}
                    onClick={() => void toggleArchive()}
                  >
                    {current.archived_at ? '恢复项目' : '冻结项目'}
                  </button>
                  <button
                    type="button"
                    className={'pm-del' + (confirmDelete ? ' confirm' : '')}
                    disabled={busy}
                    onClick={() => void remove()}
                  >
                    {confirmDelete ? '确认删除？' : '删除'}
                  </button>
                </>
              )}
            </div>
            <div className="pm-hint">
              冻结后项目不再出现在左侧列表和 / 候选里，历史碎片仍然保留；之后再输入 /项目名
              会自动恢复。
            </div>
          </div>
        </div>
    </Modal>
  );
}
