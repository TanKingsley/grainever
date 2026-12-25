import { useEffect, useState } from 'react';
import type { Fragment } from '@grainever/core';
import { api } from '../../lib/api';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { disable as disableAutostart, enable as enableAutostart, isEnabled as isAutostartEnabled } from '@tauri-apps/plugin-autostart';
import { Icon } from '../Icon';
import {
  getAutoExport,
  getDefaultStorageDir,
  getExportPrivate,
  getStorageDir,
  loadExportedIds,
  buildDiaryMarkdown,
  buildReportMarkdown,
  diaryFilename,
  notifyStorageChanged,
  reportFilename,
  saveExportedIds,
  setAutoExport,
  setExportPrivate,
  setStorageDir,
  writeExportFile,
  writeNoteToDir,
} from '../../lib/notesStorage';

/** 存储设置：本地 Markdown 导出、自动导出与开机自启 */
export default function StorageSettingsTab({ fragments }: { fragments: Fragment[] }) {
    const [storageDir, setStorageDirState] = useState<string>(() => getStorageDir());
  const [defaultDir, setDefaultDir] = useState('');
  const [autoExport, setAutoExportState] = useState<boolean>(() => getAutoExport());
  const [exportPrivate, setExportPrivateState] = useState<boolean>(() => getExportPrivate());
  const [storageMsg, setStorageMsg] = useState('');
  const [storageErr, setStorageErr] = useState('');
  const [exporting, setExporting] = useState(false);
  const [autostart, setAutostart] = useState(false);


  useEffect(() => {
    getDefaultStorageDir().then(setDefaultDir).catch(() => undefined);
    isAutostartEnabled().then(setAutostart).catch(() => undefined);
  }, []);

  const effectiveStorageDir = storageDir || defaultDir;

  const toggleAutostart = async (next: boolean) => {
    setAutostart(next);
    setStorageErr('');
    try {
      if (next) await enableAutostart();
      else await disableAutostart();
      setAutostart(await isAutostartEnabled());
    } catch (err) {
      setAutostart(!next);
      setStorageErr('开机自启设置失败：' + String(err));
    }
  };

  const pickStorageDir = async () => {
    setStorageErr('');
    setStorageMsg('');
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title: '选择随记保存目录',
        defaultPath: effectiveStorageDir || undefined,
      });
      if (typeof picked === 'string' && picked) {
        setStorageDir(picked);
        setStorageDirState(picked);
        notifyStorageChanged();
        setStorageMsg('存储位置已更新');
      }
    } catch (e) {
      setStorageErr(e instanceof Error ? e.message : '选择目录失败');
    }
  };

  const resetStorageDir = () => {
    setStorageDir('');
    setStorageDirState('');
    notifyStorageChanged();
    setStorageMsg('已恢复为默认目录');
    setStorageErr('');
  };

  const toggleAutoExport = (on: boolean) => {
    setAutoExport(on);
    setAutoExportState(on);
    notifyStorageChanged();
    setStorageMsg(on ? '已开启：新碎片会自动保存为 Markdown' : '已关闭自动保存');
  };

  const toggleExportPrivate = (on: boolean) => {
    setExportPrivate(on);
    setExportPrivateState(on);
    notifyStorageChanged();
    setStorageMsg(on ? '已开启：导出时会包含私密碎片' : '已关闭：导出时会跳过私密碎片');
  };

  const exportAllNotes = async () => {
    if (exporting) return;
    if (!effectiveStorageDir) {
      setStorageErr('还没有可用的保存目录，请先选择目录');
      return;
    }
    setExporting(true);
    setStorageErr('');
    setStorageMsg('');
    try {
      const list = fragments.filter(
        (f) => !f.deleted_at && f.status === 'done' && (exportPrivate || !f.is_private),
      );
      const exported = loadExportedIds();
      let fragOk = 0;
      let diaryOk = 0;
      let reportOk = 0;
      for (const f of list) {
        try {
          await writeNoteToDir(effectiveStorageDir, f);
          exported.add(f.id);
          fragOk++;
        } catch (e) {
          setStorageErr(
            `随记导出失败（已导出 ${fragOk} 条）：${e instanceof Error ? e.message : String(e)}`,
          );
          saveExportedIds(exported);
          setStorageMsg(`已导出 ${fragOk} 条随记`);
          return;
        }
      }
      saveExportedIds(exported);

      // 日记：属于私密内容，开启“同时导出私密内容”时才导出
      if (exportPrivate) {
        try {
          const diaries = await api.listDiaries('2000-01-01', '2100-12-31');
          const diaryList = diaries.filter(
            (d) => !!(d.title.trim() || d.content.trim() || d.mood),
          );
          for (const d of diaryList) {
            await writeExportFile(
              effectiveStorageDir,
              diaryFilename(d.day),
              buildDiaryMarkdown(d),
            );
            diaryOk++;
          }
        } catch (e) {
          setStorageErr(`日记导出失败：${e instanceof Error ? e.message : String(e)}`);
        }
      }

      // 报告：日报 + 周报
      try {
        const [daily, weekly] = await Promise.all([
          api.listReports('daily'),
          api.listReports('weekly'),
        ]);
        const reports = [...daily, ...weekly].sort(
          (a, b) => +new Date(b.generated_at) - +new Date(a.generated_at),
        );
        for (const r of reports) {
          await writeExportFile(
            effectiveStorageDir,
            reportFilename(r),
            buildReportMarkdown(r),
          );
          reportOk++;
        }
      } catch (e) {
        setStorageErr(`报告导出失败：${e instanceof Error ? e.message : String(e)}`);
      }

      const skippedDiary = !exportPrivate ? '（日记属于私密内容，已跳过）' : '';
      setStorageMsg(
        `已导出 ${fragOk} 条随记、${diaryOk} 篇日记、${reportOk} 份报告到「${effectiveStorageDir}」${skippedDiary}`,
      );
    } finally {
      setExporting(false);
    }
  };



  return (
              <div className="sm-pane">
                <div className="sm-pane-head">
                  <div>
                    <div className="sm-pane-title">存储</div>
                    <div className="sm-pane-sub">
                      管理本地 Markdown 导出目录、导出方式与系统启动，并查看各类数据实际存放位置。
                    </div>
                  </div>
                </div>
                {storageErr && <div className="dk-error" style={{ marginBottom: 10 }}>{storageErr}</div>}

                <div className="sm-storage-card storage-block">
                  <div className="sm-storage-h">
                    <Icon name="folder" size={15} sw={1.8} color="var(--pine)" />
                    本地 Markdown 导出
                    <span className={'sm-storage-badge' + (storageDir ? ' custom' : '')}>
                      {storageDir ? '自定义目录' : '默认目录'}
                    </span>
                  </div>
                  <div className="sm-storage-path" title={effectiveStorageDir || '加载中…'}>
                    {effectiveStorageDir || '加载中…'}
                  </div>
                  <div className="sm-storage-actions">
                    <button className="dk-btn ghost" onClick={() => void pickStorageDir()}>
                      选择目录…
                    </button>
                    {storageDir && (
                      <button className="dk-btn ghost" onClick={resetStorageDir}>
                        恢复默认
                      </button>
                    )}
                    <span className="storage-tree-note">目录结构：根目录随记 · 日记/ · 报告/</span>
                  </div>

                  <div className="storage-divider" />
                  <div className="storage-subh">自动导出</div>
                  <div className="storage-options">
                    <label className="sm-auto-row storage-opt">
                      <input
                        type="checkbox"
                        checked={autoExport}
                        onChange={(e) => toggleAutoExport(e.target.checked)}
                      />
                      <span>
                        <b>新碎片自动保存为 Markdown</b>
                        <i>新碎片（含手机 / 宠物同步）会自动写入上面的目录，已导出的不会重复写；日记与报告请用下方手动导出</i>
                      </span>
                    </label>
                    <label className="sm-auto-row storage-opt">
                      <input
                        type="checkbox"
                        checked={exportPrivate}
                        onChange={(e) => toggleExportPrivate(e.target.checked)}
                      />
                      <span>
                        <b>同时导出私密内容</b>
                        <i>默认关闭：自动导出和手动导出都会跳过私密碎片与日记；开启后会写成明文 Markdown，请注意本机文件安全</i>
                      </span>
                    </label>
                  </div>

                  <div className="storage-divider" />
                  <div className="storage-export-row">
                    <div>
                      <div className="storage-subh">手动导出全部</div>
                      <p className="sf-note" style={{ margin: '4px 0 0' }}>
                        当前将导出{' '}
                        <b className="num-mono">
                          {
                            fragments.filter(
                              (f) =>
                                !f.deleted_at &&
                                f.status === 'done' &&
                                (exportPrivate || !f.is_private),
                            ).length
                          }
                        </b>{' '}
                        条碎片，以及日记与已生成的日报 / 周报
                        {exportPrivate ? '（包含私密碎片与日记）' : '（不含私密碎片与日记）'}；重复导出会覆盖同名文件。
                      </p>
                    </div>
                    <button
                      className="dk-btn"
                      disabled={exporting}
                      onClick={() => void exportAllNotes()}
                    >
                      {exporting ? '导出中…' : '导出全部到该目录'}
                    </button>
                  </div>
                  {storageMsg && <div className="sf-ok" style={{ marginTop: 2 }}>{storageMsg}</div>}
                </div>

                <div className="sm-storage-card storage-block">
                  <div className="sm-storage-h">
                    <Icon name="spark" size={15} sw={1.8} color="var(--ink-2)" />
                    系统启动
                  </div>
                  <label className="sm-auto-row storage-opt" style={{ margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={autostart}
                      onChange={(e) => void toggleAutostart(e.target.checked)}
                    />
                    <span>
                      <b>开机自启</b>
                      <i>登录系统后在后台驻留托盘，不自动弹出主窗口；可按全局快捷键唤出宠物</i>
                    </span>
                  </label>
                </div>

                <div className="sm-storage-note storage-where">
                  <b>数据存放位置</b>
                  <div className="storage-where-grid">
                    <div>
                      <span>本地导出</span>
                      <em>{effectiveStorageDir || '未设置'}</em>
                    </div>
                    <div>
                      <span>离线缓存</span>
                      <em>系统应用数据目录中的 SQLite 缓存，用于断网浏览</em>
                    </div>
                    <div>
                      <span>结构化数据</span>
                      <em>服务端 PostgreSQL：碎片、日记、项目、日历、报告、长期记忆</em>
                    </div>
                    <div>
                      <span>附件文件</span>
                      <em>服务端对象存储 MinIO / S3：图片、语音等原文件</em>
                    </div>
                  </div>
                </div>
              </div>
  );
}
