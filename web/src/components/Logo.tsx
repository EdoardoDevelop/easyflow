// Logo di EasyFlow: tre barre del Gantt sfalsate che formano una E (stesso disegno di public/favicon.svg).

export function Logo({ size = 28, className }: { size?: number | string; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#2563EB" />
      <rect x="14" y="15" width="34" height="8" rx="4" fill="#FFFFFF" />
      <rect x="14" y="28" width="22" height="8" rx="4" fill="#FFFFFF" />
      <rect x="24" y="41" width="26" height="8" rx="4" fill="#BFDBFE" />
    </svg>
  );
}
