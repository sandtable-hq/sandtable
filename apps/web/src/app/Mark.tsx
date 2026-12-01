/** Sandtable's mark: a hub and three nodes on a rounded square, in the accent color. */
export function Mark({ size = 24, className }: { size?: number; className?: string | undefined }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect width="24" height="24" rx="7" fill="var(--st-color-accent)" />
      <path d="M12 12L7 8M12 12l5-4M12 12v5.5" fill="none" stroke="#ffffff" strokeWidth="1.6" strokeLinecap="round" opacity="0.85" />
      <circle cx="12" cy="12" r="2.6" fill="#ffffff" />
      <circle cx="6.6" cy="7.6" r="1.8" fill="#ffffff" />
      <circle cx="17.4" cy="7.6" r="1.8" fill="#ffffff" />
      <circle cx="12" cy="18" r="1.8" fill="#ffffff" />
    </svg>
  );
}
