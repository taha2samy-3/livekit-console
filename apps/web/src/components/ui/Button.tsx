import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { LoaderCircle } from 'lucide-react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'md' | 'sm' | 'icon';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent hover:bg-accent-hover border border-transparent',
  secondary: 'bg-surface-1 text-text border border-border-strong hover:bg-accent-subtle',
  ghost: 'bg-transparent text-text border border-transparent hover:bg-accent-subtle',
  danger: 'bg-danger text-on-danger hover:bg-danger-hover border border-transparent',
};
// WCAG 2.5.8: targets ≥ 24px; main buttons 36px.
const SIZES: Record<Size, string> = {
  md: 'h-9 px-4 gap-2',
  sm: 'h-7 px-2.5 gap-1.5 text-[13px]',
  icon: 'h-9 w-9 justify-center',
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  /** No optimistic UI on LiveKit actions (doc/06 §3): show a spinner until the server answers. */
  loading?: boolean;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    className = '',
    children,
    disabled,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`inline-flex items-center rounded-[var(--radius-control)] font-medium whitespace-nowrap transition-colors duration-150 disabled:cursor-not-allowed disabled:border-border disabled:bg-surface-2 disabled:text-disabled ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
    >
      {loading ? <LoaderCircle aria-hidden className="size-4 animate-spin" /> : null}
      {children}
    </button>
  );
});
