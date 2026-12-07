import React from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from './cn';

// Primary is the only filled, coloured button; everything else stays quiet so
// the one main action on a screen is always obvious.
const VARIANT_CLASSES = {
  primary: 'bg-vault-brass-400 text-vault-ink-950 hover:bg-vault-brass-300 active:bg-vault-brass-500',
  secondary: 'bg-white/[0.05] text-vault-text-100 ring-1 ring-inset ring-white/[0.08] hover:bg-white/[0.09]',
  ghost: 'bg-transparent text-vault-text-300 hover:bg-white/[0.06] hover:text-vault-text-100',
  danger: 'bg-red-500/10 text-red-300 ring-1 ring-inset ring-red-500/20 hover:bg-red-500/[0.18]'
};

const SIZE_CLASSES = {
  sm: 'h-8 px-3 text-[13px] gap-1.5',
  md: 'h-9 px-4 text-sm gap-2'
};

export default function Button({
  variant = 'primary',
  size = 'md',
  icon: Icon,
  iconPosition = 'left',
  loading = false,
  disabled,
  className,
  children,
  ...rest
}) {
  return (
    <button
      disabled={disabled || loading}
      className={cn(
        'inline-flex select-none items-center justify-center rounded-lg font-medium transition-[background-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className
      )}
      {...rest}
    >
      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <>
          {Icon && iconPosition === 'left' && <Icon className="h-4 w-4 shrink-0" />}
          {children}
          {Icon && iconPosition === 'right' && <Icon className="h-4 w-4 shrink-0" />}
        </>
      )}
    </button>
  );
}
