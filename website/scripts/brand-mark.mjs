// Canonical Brain Memory mark — the refined neuron: one solid core with three
// synapses at three strengths, the strongest ending in the accent node.
// Shared by gen-icon.mjs and gen-linkedin-cover.mjs, and mirrored by the
// React <Glyph> components on the website and in the Brain Cloud panel.

// "light" = ink on paper, "dark" = light ink on the ink tile.
export const LIGHT = { ink: "#0E1418", accent: "#00729F", tile: "#F6F8F9", line: "#DDE3E7" };
export const DARK = { ink: "#F2F6F8", accent: "#46C6FF", tile: "#0E1418" };

// The neuron in 0..64 space, centred on (32, 32). `w` thickens the synapses
// for tiny rasters (favicons) so the faint ones survive.
export const neuron = ({ ink, accent }, w = 3) => `
  <g transform="translate(-0.4 3.65)">
    <g stroke-width="${w}" stroke-linecap="round" fill="none">
      <line x1="30" y1="34" x2="32" y2="12" stroke="${accent}"/>
      <line x1="30" y1="34" x2="51" y2="44" stroke="${ink}" stroke-opacity="0.5"/>
      <line x1="30" y1="34" x2="13" y2="47" stroke="${ink}" stroke-opacity="0.25"/>
    </g>
    <circle cx="32" cy="11" r="4.4" fill="${accent}"/>
    <circle cx="51.5" cy="44.5" r="3.4" fill="${ink}" fill-opacity="0.5"/>
    <circle cx="12.5" cy="47.5" r="2.6" fill="${ink}" fill-opacity="0.25"/>
    <circle cx="30" cy="34" r="8" fill="${ink}"/>
  </g>`;

// Tile body (rounded square + neuron at 72%) in 0..64 space.
export const tileBody = (pal = DARK, w = 3) =>
  `<rect width="64" height="64" rx="14" fill="${pal.tile}"/>` +
  (pal.line ? `<rect x="0.5" y="0.5" width="63" height="63" rx="13.5" fill="none" stroke="${pal.line}"/>` : "") +
  `<g transform="translate(32 32) scale(0.72) translate(-32 -32)">${neuron(pal, w)}</g>`;

const svg = (px, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${px}" height="${px}" role="img" aria-label="Brain Memory">${body}</svg>\n`;

export const tileSvg = (px, pal = DARK, w = 3) => svg(px, tileBody(pal, w));
export const markSvg = (px, pal = LIGHT) => svg(px, neuron(pal));
