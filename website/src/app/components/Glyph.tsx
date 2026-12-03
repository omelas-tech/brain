/**
 * Brain Memory mark — the refined neuron: one solid core with three synapses
 * at three strengths, the strongest ending in the accent node. Geometry is
 * shared with scripts/brand-mark.mjs (favicons, app icon, brand kit).
 *
 * Colours come from CSS variables so the mark follows the theme:
 * --mark-ink (core and fading synapses) and --mark-accent (the active node).
 * Light: ink #0E1418, accent #00729F. Dark: ink #F2F6F8, accent #46C6FF.
 */
export default function Glyph({
  className,
  style,
  title = "Brain Memory",
}: {
  className?: string;
  style?: React.CSSProperties;
  title?: string | null;
}) {
  const ink = "var(--mark-ink, #0E1418)";
  const accent = "var(--mark-accent, #00729F)";
  return (
    <svg
      className={className}
      style={style}
      viewBox="0 0 64 64"
      role={title ? "img" : undefined}
      aria-label={title ?? undefined}
      aria-hidden={title ? undefined : true}
    >
      <g transform="translate(-0.4 3.65)">
        <g strokeWidth="3" strokeLinecap="round" fill="none">
          <line x1="30" y1="34" x2="32" y2="12" stroke={accent} />
          <line x1="30" y1="34" x2="51" y2="44" stroke={ink} strokeOpacity="0.5" />
          <line x1="30" y1="34" x2="13" y2="47" stroke={ink} strokeOpacity="0.25" />
        </g>
        <circle cx="32" cy="11" r="4.4" fill={accent} />
        <circle cx="51.5" cy="44.5" r="3.4" fill={ink} fillOpacity="0.5" />
        <circle cx="12.5" cy="47.5" r="2.6" fill={ink} fillOpacity="0.25" />
        <circle cx="30" cy="34" r="8" fill={ink} />
      </g>
    </svg>
  );
}
