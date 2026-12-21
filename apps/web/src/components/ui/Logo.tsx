/**
 * The product mark: a geometric routing "L" with stepped live-signal bars inside a squircle.
 * Flush on an 8..24 optical grid so it stays crisp from 16px favicon up to large hero sizes.
 * Colours come from semantic tokens so it follows light, dark, and high-contrast themes (R7).
 */
export function Logo({ className = 'size-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={className}>
      <rect width="32" height="32" rx="7" className="fill-accent" />
      <path
        d="M8 9a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v11h11a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V9Z"
        className="fill-on-accent"
      />
      <rect
        x="15"
        y="13"
        width="3.5"
        height="5"
        rx="0.9"
        className="fill-on-accent"
        fillOpacity="0.65"
      />
      <rect x="20.5" y="8" width="3.5" height="10" rx="0.9" className="fill-on-accent" />
    </svg>
  );
}
