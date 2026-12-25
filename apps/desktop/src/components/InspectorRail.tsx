import { type Category, type Fragment } from '@grainever/core';
import type { Project, ReviewDigest } from '../lib/api';
import { getProjectSuggestion } from '../lib/projectSuggestion';
import { shortcutLabel, type ShortcutMap } from '../lib/shortcuts';
import { Icon } from './Icon';
import ReviewCard from './ReviewCard';
import { fmtDate, fmtTime } from './ui';

/** 右侧检视栏：待确认待办、项目建议、今日待办、重温、主题索引 */
export default function InspectorRail({
  normal,
  shortcuts,
  aiPendingTodos,
  projectSuggestions,
  projects,
  todayRailTodos,
  topics,
  topicFilter,
  onOpenFragment,
  onOpenReview,
  onConfirmTodo,
  onChangeCat,
  onPatchProject,
  onDismissProjectSuggestion,
  onToggleTodo,
  onAllTodos,
  onOpenTopic,
}: {
  normal: Fragment[];
  shortcuts: ShortcutMap;
  aiPendingTodos: Fragment[];
  projectSuggestions: Fragment[];
  projects: Project[];
  todayRailTodos: Fragment[];
  topics: [string, number][];
  topicFilter: string | null;
  onOpenFragment: (id: string) => void;
  onOpenReview: (id: string, review?: ReviewDigest | null) => void;
  onConfirmTodo: (t: Fragment) => void;
  onChangeCat: (f: Fragment, cat: Category) => void;
  onPatchProject: (f: Fragment, projectId: string) => void;
  onDismissProjectSuggestion: (f: Fragment) => void;
  onToggleTodo: (t: Fragment) => void;
  onAllTodos: () => void;
  onOpenTopic: (topic: string) => void;
}) {
  return (
    <div className="inspector">

      {normal.length === 0 ? (
        <>
          <ReviewCard onOpen={onOpenReview} />
        <div className="inspector-section">
          <div className="inspector-h">
            <span className="zh">开始使用</span>
            <span className="en">GET STARTED</span>
          </div>
          <ol className="inspector-guide">
            <li>点顶部「记一条」或按 {shortcutLabel(shortcuts.pet)} 让宠物帮你记</li>
            <li>AI 会自动生成摘要、归属、标签与待办</li>
            <li>记录多了之后，这里会出现主题索引，左下角会显示记录热力</li>
          </ol>
        </div>
        </>
      ) : (
        <>
          {/* 待确认 */}
          {aiPendingTodos.length > 0 && (
            <div className="inspector-section inspector-todos inspector-triage">
              <div className="inspector-h">
                <span className="zh">待确认</span>
                <span className="en">AI TRIAGE</span>
                <span className="n">{aiPendingTodos.length}</span>
              </div>
              {aiPendingTodos.map((t) => (
                <div className="insp-triage-row" key={t.id}>
                  <span className="insp-triage-dot" />
                  <button
                    type="button"
                    className="insp-triage-text"
                    onClick={() => onOpenFragment(t.id)}
                    title="查看详情"
                  >
                    {t.content}
                  </button>
                  <span className="insp-triage-actions">
                    <button
                      type="button"
                      className="insp-mini-btn primary"
                      onClick={() => onConfirmTodo(t)}
                    >
                      确认
                    </button>
                    <button
                      type="button"
                      className="insp-mini-btn ghost"
                      onClick={() => onChangeCat(t, 'think')}
                    >
                      仅记录
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* 项目建议 */}
          {projectSuggestions.length > 0 && (
            <div className="inspector-section inspector-todos inspector-suggest">
              <div className="inspector-h">
                <span className="zh">项目建议</span>
                <span className="en">PROJECT</span>
                <span className="n">{projectSuggestions.length}</span>
              </div>
              {projectSuggestions.slice(0, 4).map((f) => {
                const s = getProjectSuggestion(f)!;
                const proj = projects.find((p) => p.id === s.project_id);
                return (
                  <div className="insp-suggest-row" key={f.id}>
                    <button
                      type="button"
                      className="insp-suggest-text"
                      onClick={() => onOpenFragment(f.id)}
                      title="查看详情"
                    >
                      {f.summary || f.content}
                    </button>
                    <div className="insp-suggest-meta">
                      <span className="insp-suggest-target">
                        <i className="dot" style={{ background: proj?.color ?? 'var(--pine)' }} />→{' '}
                        {s.name}
                      </span>
                      {s.reason && <span className="insp-suggest-reason">{s.reason}</span>}
                    </div>
                    <span className="insp-triage-actions">
                      <button
                        type="button"
                        className="insp-mini-btn primary"
                        onClick={() => onPatchProject(f, s.project_id)}
                      >
                        归入
                      </button>
                      <button
                        type="button"
                        className="insp-mini-btn ghost"
                        onClick={() => onDismissProjectSuggestion(f)}
                      >
                        忽略
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* 待办 */}
          {todayRailTodos.length > 0 && (
            <div className="inspector-section inspector-todos">
              <div className="inspector-h">
                <span className="zh">待办</span>
                <span className="en">TODO</span>
                <span
                  className="more clickable"
                  onClick={() => {
                    onAllTodos();
                  }}
                >
                  全部
                  <Icon name="chev" size={11} />
                </span>
              </div>
              {todayRailTodos.map((t) => (
                <div className="insp-todo-row" key={t.id}>
                  <span
                    className={'insp-check' + (t.done ? ' on' : '')}
                    onClick={() => onToggleTodo(t)}
                  />
                  <span className={'t' + (t.done ? ' done' : '')}>{t.content}</span>
                  <span className={'due' + (t.done ? ' done' : '')}>
                    {t.done
                      ? '已完成'
                      : t.due_at
                        ? `${fmtDate(t.due_at)} ${fmtTime(t.due_at)}`
                        : t.due_label || '待确认'}
                  </span>
                </div>
              ))}
            </div>
          )}

          <ReviewCard onOpen={onOpenReview} />

          {topics.length > 0 && (
            <div className="inspector-section inspector-topics">
              <div className="inspector-h">
                <span className="zh">主题</span>
                <span className="en">TOPICS</span>
                <span className="more">点击筛选</span>
              </div>
              <div className="topic-index">
                {topics.slice(0, 5).map(([t, n]) => (
                  <button
                    key={t}
                    className={'topic-index-row' + (topicFilter === t ? ' on' : '')}
                    onClick={() => onOpenTopic(t)}
                  >
                    <span className="hash">#</span>
                    <span className="name">{t}</span>
                    <span className="count num-mono">{n}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {normal.length > 0 && normal.length < 8 && (
            <div className="inspector-section">
              <div className="inspector-h">
                <span className="zh">提示</span>
                <span className="en">HINT</span>
              </div>
              <div className="inspector-note">
                到期待办会自动出现在这里，也可以点击分类里的「待办」查看全部。左下角会显示近 7 天记录热力。
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
