import React from 'react';
import { cn } from './cn';

const PADDING_CLASSES = {
  sm: 'p-3',
  md: 'p-4',
  lg: 'p-5'
};

// A plain surface: one hairline, no glow, no nested chrome.
export default function Card({ padding = 'md', bordered = true, className, children, ...rest }) {
  return (
    <div
      className={cn(
        'rounded-xl bg-vault-ink-900',
        bordered && 'ring-1 ring-inset ring-white/[0.06]',
        PADDING_CLASSES[padding],
        className
      )}
      {...rest}
    >
      {children}
    </div>
  );
}
