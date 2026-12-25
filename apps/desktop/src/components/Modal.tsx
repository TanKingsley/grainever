import { useEffect, type ReactNode } from 'react';

/**
 * 统一弹窗外壳：ESC 关闭、点击遮罩关闭、阻止面板内点击冒泡。
 * 各业务弹窗只关心面板类名与内容。
 */
export default function Modal({
  backdropClassName = 'modal-backdrop',
  panelClassName,
  ariaLabel,
  onClose,
  children,
  closeOnBackdrop = true,
  closeOnEscape = true,
}: {
  backdropClassName?: string;
  panelClassName: string;
  ariaLabel?: string;
  onClose: () => void;
  children: ReactNode;
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && closeOnEscape) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, closeOnEscape]);

  return (
    <div
      className={backdropClassName}
      onMouseDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={panelClassName}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
