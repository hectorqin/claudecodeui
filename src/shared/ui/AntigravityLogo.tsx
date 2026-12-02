type AntigravityLogoProps = { className?: string };

/** Compact orbit mark for the Antigravity CLI provider. */
export default function AntigravityLogo({ className = 'w-5 h-5' }: AntigravityLogoProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-label="Antigravity">
      <circle cx="12" cy="12" r="3" fill="currentColor" />
      <ellipse cx="12" cy="12" rx="9" ry="4.5" stroke="currentColor" strokeWidth="1.8" transform="rotate(-28 12 12)" />
      <circle cx="19" cy="8" r="1.5" fill="currentColor" />
    </svg>
  );
}
