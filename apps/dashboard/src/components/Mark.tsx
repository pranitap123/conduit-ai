/** The product mark: a bend of flanged pipe that is also a C. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <path d="M23 7.5H12.5a6.5 6.5 0 0 0 0 13H23" stroke="var(--color-cache)" strokeWidth="7" />
      <path d="M24.5 2v11M24.5 15v11" stroke="var(--color-cache)" strokeWidth="4" />
    </svg>
  );
}
