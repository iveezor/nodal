import { useId } from 'react';

/**
 * Ultra-minimalistic Brand App Icon — Concept A "Kinetic Fold N"
 * Exact 4-shape geometric mark from @ux-designer (#63), razor-sharp down to 16px.
 */
export function NodalBrandIcon({ size = 24 }: { size?: number }) {
  const gradId = useId();

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id={gradId}
          x1="8"
          y1="8"
          x2="24"
          y2="24"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#B6D3FF" />
          <stop offset="50%" stopColor="#5393F8" />
          <stop offset="100%" stopColor="#1D63DC" />
        </linearGradient>
      </defs>
      <rect
        x="1.5"
        y="1.5"
        width="29"
        height="29"
        rx="7.5"
        fill="#151618"
        stroke="#FFFFFF"
        strokeOpacity="0.14"
        strokeWidth="1"
      />
      <rect x="7.5" y="7.5" width="4.4" height="17" rx="2.2" fill="#F1F5F9" />
      <rect x="20.1" y="7.5" width="4.4" height="17" rx="2.2" fill="#E2E8F0" />
      <line
        x1="9.7"
        y1="9.7"
        x2="22.3"
        y2="22.3"
        stroke={`url(#${gradId})`}
        strokeWidth="4.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Inline 14x14 ultra-minimalistic .nodal File Icon — 3-shape Kinetic Fold N.
 */
export function NodalFileIcon({
  size = 14,
  active = false,
}: {
  size?: number;
  active?: boolean;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <rect
        x="2.5"
        y="2.5"
        width="2.6"
        height="11"
        rx="1.3"
        fill="currentColor"
        fillOpacity={active ? 0.96 : 0.85}
      />
      <rect
        x="10.9"
        y="2.5"
        width="2.6"
        height="11"
        rx="1.3"
        fill="currentColor"
        fillOpacity={active ? 0.96 : 0.85}
      />
      <line
        x1="3.8"
        y1="3.8"
        x2="12.2"
        y2="12.2"
        stroke="var(--accent)"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
