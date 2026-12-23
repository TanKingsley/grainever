import { useEffect, useState } from 'react';
import type { Fragment } from '@grainever/core';
import type { Project } from '../lib/api';
import { Icon } from './Icon';
import Composer from './Composer';

const STORAGE_KEY = 'grainever:capture-collapsed';

function saveCollapsed(v: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, v ? '1' : '0');
  } catch {
    /* 忽略 */
  }
}

/**
 * 时间线底部悬浮输入栏：复用 Composer 完整多模态采集逻辑
 * 支持折叠为轻量胶囊，点击展开并聚焦输入框；折叠状态记住用户偏好。
 */
export default function CaptureBar({
  projects,
  onCreate,
  onError,
}: {
  projects?: Project[];
  onCreate: (f: Fragment) => void;
  onError: (msg: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const onExpand = () => {
      setCollapsed(false);
      saveCollapsed(false);
    };
    window.addEventListener('grainever:expand-capture', onExpand);
    return () => window.removeEventListener('grainever:expand-capture', onExpand);
  }, []);

  const fold = () => {
    setCollapsed(true);
    saveCollapsed(true);
  };

  const expandAndFocus = () => {
    setCollapsed(false);
    saveCollapsed(false);
    window.setTimeout(() => {
      document.querySelector<HTMLTextAreaElement>('#grainever-capture textarea')?.focus();
    }, 50);
  };

  if (collapsed) {
    return (
      <div className="capture-dock capture-dock--compact" id="grainever-capture">
        <button className="capture-mini" onClick={expandAndFocus} title="展开输入栏">
          <span className="capture-mini-ic">
            <Icon name="spark" size={13} sw={1.7} />
          </span>
          随手记一条
          <span className="capture-mini-kbd">展开</span>
        </button>
      </div>
    );
  }

  return (
    <div className="capture-dock capture-dock--collapsible" id="grainever-capture">
      <Composer
        projects={projects}
        onCreate={onCreate}
        onError={onError}
        onClose={() => {
          const el = document.querySelector<HTMLTextAreaElement>('#grainever-capture textarea');
          el?.blur();
        }}
      />
      <button className="capture-fold" title="收起输入栏" onClick={fold}>
        <Icon name="chev" size={12} sw={2} />
      </button>
    </div>
  );
}
