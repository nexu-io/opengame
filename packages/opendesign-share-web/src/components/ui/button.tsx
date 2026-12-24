import * as React from 'react';
import { cn } from '@/lib/utils';

type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'outline'
  | 'danger'
  | 'dark-pill'
  | 'text-link';
type ButtonSize = 'sm' | 'md' | 'lg' | 'icon';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary: 'bg-[#111111] text-[#fafafa] shadow-sm hover:bg-[#111111]/90 active:bg-[#111111]/80',
  secondary: 'bg-[#f4f4f5] text-[#18181b] hover:bg-[#e4e4e7] active:bg-[#d4d4d8]',
  ghost: 'bg-transparent text-[#71717a] hover:bg-[#f4f4f5] hover:text-[#18181b] active:bg-[#e4e4e7]',
  outline: 'border border-[#e4e4e7] bg-white text-[#18181b] shadow-sm hover:bg-[#f4f4f5]',
  danger: 'bg-[#dc2626] text-white shadow-sm hover:bg-[#dc2626]/90',
  'dark-pill': 'bg-[#353535] text-[#fafafa] shadow-none hover:bg-[#353535]',
  'text-link': 'bg-transparent shadow-none hover:bg-transparent',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'h-8 gap-1.5 rounded-full px-3 text-xs',
  md: 'h-9 gap-2 rounded-full px-4 text-sm',
  lg: 'h-10 gap-2 rounded-full px-4 text-sm',
  icon: 'h-9 w-9 rounded-full p-0',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'primary', size = 'md', loading, disabled, children, ...props }, ref) => (
    <button
      ref={ref}
      className={cn(
        'inline-flex shrink-0 items-center justify-center whitespace-nowrap font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/25 disabled:pointer-events-none disabled:opacity-50',
        variantClasses[variant],
        sizeClasses[size],
        className,
      )}
      data-variant={variant}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? (
        <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" strokeOpacity="0.25" />
          <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        </svg>
      ) : null}
      {children}
    </button>
  ),
);

Button.displayName = 'Button';
