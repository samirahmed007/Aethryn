export function Logo({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" className={className} aria-label="Aethryn">
      <defs>
        <linearGradient id="ag1" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#34d399" />
          <stop offset="0.55" stopColor="#0ea5e9" />
          <stop offset="1" stopColor="#7c3aed" />
        </linearGradient>
        <linearGradient id="ag2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" />
          <stop offset="1" stopColor="#d1fae5" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="120" fill="#06090f" />
      <path d="M256 54 436 156v200L256 458 76 356V156Z" fill="url(#ag1)" />
      <path d="M256 54 436 156 256 258 76 156Z" fill="#fff" opacity=".16" />
      <path d="M256 150 340 360h-48l-14-38h-44l-14 38h-48l84-210Zm0 74-18 50h36l-18-50Z" fill="url(#ag2)" transform="translate(0 -8)" />
      <circle cx="396" cy="118" r="16" fill="#fff" opacity=".9" />
    </svg>
  );
}
