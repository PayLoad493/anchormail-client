import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { cn } from './cn';

const SIZE_CLASSES = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg'
};

const TONE_ICON_CLASSES = {
  default: 'bg-vault-brass-400/10 text-vault-brass-400',
  danger: 'bg-red-500/10 text-red-400',
  warning: 'bg-amber-500/10 text-amber-400'
};

export default function Modal({
  open,
  onClose,
  size = 'sm',
  tone = 'default',
  icon: Icon,
  title,
  children,
  footer,
  closeOnBackdrop = true
}) {
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="animate-fadeIn fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-[3px] sm:p-4"
      onClick={closeOnBackdrop ? onClose : undefined}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          'animate-scaleIn max-h-[calc(100dvh-1.5rem)] w-full overflow-y-auto rounded-2xl bg-vault-ink-900 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.7)] ring-1 ring-white/[0.08]',
          SIZE_CLASSES[size]
        )}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start gap-3 p-5">
          {Icon && (
            <div className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-full', TONE_ICON_CLASSES[tone])}>
              <Icon className="h-[18px] w-[18px]" />
            </div>
          )}
          <div className="min-w-0 flex-1 pt-0.5">
            {title && <h3 className="text-[15px] font-semibold tracking-tight text-vault-text-100">{title}</h3>}
            <div className="mt-1 text-sm leading-relaxed text-vault-text-400">{children}</div>
          </div>
          {onClose && (
            <button
              onClick={onClose}
              className="-mr-1 -mt-1 shrink-0 rounded-md p-1.5 text-vault-text-500 transition-colors hover:bg-white/[0.06] hover:text-vault-text-100"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 px-5 pb-5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
