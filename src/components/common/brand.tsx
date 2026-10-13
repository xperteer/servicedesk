/* eslint-disable @next/next/no-img-element -- kleine, fest hinterlegte Markendateien; die Bildoptimierung brächte hier nichts */

/** Schriftzug „xperteer – we run your business“; auf dunklen Flächen die weiße Fassung. */
export function BrandLogo({ className, width = 200 }: { className?: string; width?: number }) {
  const height = Math.round(width / 5);
  return (
    <span className={className}>
      <img src="/brand/xperteer-logo.webp" alt="xperteer – we run your business" width={width} height={height} className="block dark:hidden" />
      <img src="/brand/xperteer-logo-white.webp" alt="xperteer – we run your business" width={width} height={height} className="hidden dark:block" />
    </span>
  );
}

/** Bildmarke: das „X“ des Schriftzugs. Rein dekorativ – die Beschriftung trägt das umgebende Element. */
export function BrandMark({ className, size = 22 }: { className?: string; size?: number }) {
  return (
    <span className={className} aria-hidden>
      <img src="/brand/xperteer-mark.png" alt="" width={size} height={size} className="block dark:hidden" />
      <img src="/brand/xperteer-mark-white.png" alt="" width={size} height={size} className="hidden dark:block" />
    </span>
  );
}
