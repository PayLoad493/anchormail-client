import React from 'react';
import { cn } from './cn';

// Small status labels. Tinted background only (no outline) so they read as a
// label rather than another box.
const TONE_CLASSES = {
  neutral: 'bg-white/[0.06] text-vault-text-300',
  brass: 'bg-vault-brass-400/10 text-vault-brass-300',
  success: 'bg-emerald-500/10 text-emerald-300',
  warning: 'bg-amber-500/10 text-amber-300',
  danger: 'bg-red-500/10 text-red-300'
};

export default function Badge({ tone = 'neutral', mono = false, className, children }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-4',
        mono && 'font-mono',
        TONE_CLASSES[tone],
        className
      )}
    >
      {children}
    </span>
  );
}
