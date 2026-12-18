/**
 * The product mark: a live source with two signal rings, inside a rounded square.
 * Colours come from tokens, so it follows light, dark and high-contrast themes (R7).
 */
export function Logo({ className = 'size-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={className}>
      <rect width="32" height="32" rx="8" className="fill-accent" />
      <circle cx="16" cy="16" r="3.2" className="fill-bg" />
      <path
        d="M10.6 10.6a7.6 7.6 0 0 0 0 10.8M21.4 10.6a7.6 7.6 0 0 1 0 10.8"
        className="stroke-bg"
        fill="none"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M6.8 6.8a12.2 12.2 0 0 0 0 18.4M25.2 6.8a12.2 12.2 0 0 1 0 18.4"
        className="stroke-bg"
        fill="none"
        strokeOpacity=".55"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  );
}
