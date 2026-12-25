import { useEffect, useState } from 'react';
import { api } from '../../lib/api';

/** 日记设置 */
export default function DiarySettingsTab({ onSaved }: { onSaved: () => void }) {
  const [diaryEntry, setDiaryEntry] = useState(true);
  const [diaryPrivacyReady, setDiaryPrivacyReady] = useState<boolean | null>(null);
  const [diaryMsg, setDiaryMsg] = useState('');
  const [diaryErr, setDiaryErr] = useState('');

  useEffect(() => {
    api.getDiarySettings().then((s) => setDiaryEntry(s.calendar_entry)).catch(() => undefined);
    api.privacyLockStatus().then((s) => setDiaryPrivacyReady(s.configured)).catch(() => undefined);
  }, []);

  const changeDiaryEntry = async (enabled: boolean) => {
    setDiaryEntry(enabled);
    setDiaryMsg('');
    setDiaryErr('');
    try {
      const res = await api.saveDiarySettings({ calendar_entry: enabled });
      setDiaryEntry(res.calendar_entry);
      setDiaryMsg('日记设置已保存');
      onSaved();
    } catch (e) {
      setDiaryEntry(!enabled);
      setDiaryErr(e instanceof Error ? e.message : '保存失败');
    }
  };

  return (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">日记</div>
                    <div className="sm-pane-sub">
                      日记按天保存，使用隐私密码保护，标题和正文都会在服务端加密保存。
                    </div>
                  </div>
                  <div className="sm-pane-actions">
                    {diaryMsg && <span className="st-saved">{diaryMsg}</span>}
                  </div>
                </div>
                {diaryErr && <div className="dk-error" style={{ marginBottom: 10 }}>{diaryErr}</div>}
                <label className="sm-auto-row" style={{ marginTop: 4, marginBottom: 0 }}>
                  <input
                    type="checkbox"
                    checked={diaryEntry}
                    onChange={(e) => void changeDiaryEntry(e.target.checked)}
                  />
                  <span>
                    <b>在日历右侧显示日记入口</b>
                    <i>
                      关闭后，日历右侧不再显示「写日记」按钮，月视图也不再显示日记日期圆点；仍可从左侧「日记」进入。
                    </i>
                  </span>
                </label>
                <div className="sm-storage-note" style={{ marginTop: 16 }}>
                  <b>日记隐私保护：</b>
                  <ul>
                    <li>进入隐私（日记 / 私密碎片）时验证一次隐私密码，切换两者无需重复验证；</li>
                    <li>
                      {diaryPrivacyReady === false
                        ? '当前还没有设置隐私密码，首次进入日记页时会引导设置。'
                        : diaryPrivacyReady === true
                          ? '当前已设置隐私密码。'
                          : '正在检查隐私密码状态…'}
                    </li>
                    <li>所有日记标题和正文都会在服务端加密保存；离开隐私或重启应用后自动重新锁定。</li>
                  </ul>
                </div>
              </div>
  );
}
