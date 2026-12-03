# Brain Memory — brand icon exports

The refined neuron: one solid core with three synapses at three strengths, the
strongest ending in the accent node. Ink `#0E1418` + accent `#00729F` on light,
ink `#F2F6F8` + cyan `#46C6FF` on the dark tile. The geometry lives in
`website/scripts/brand-mark.mjs`; regenerate every file here (and the website,
Brain Cloud and Omelas copies) with `node website/scripts/gen-icon.mjs`.

## Which file to use

| You're placing it on…            | Use                                   |
|----------------------------------|---------------------------------------|
| A **dark** UI / near-black tile  | `icon-dark.svg` · `png/icon-dark-*.png` |
| A **light** UI / paper surface   | `icon-light.svg` · `png/icon-light-*.png` |
| A surface that already has a bg (no tile) | `mark-dark.svg` (light/white mark) · `mark-light.svg` (deep-cyan mark) |

- **Tiles** (`icon-*`) include the rounded-square background and are self-contained.
- **Marks** (`mark-*`) are transparent — the neuron only.
- **Dark** uses a light ink with the bright cyan node; **light** uses the ink with
  the deeper cyan node so it passes contrast on paper.

PNG sizes: 1024 / 512 / 256 / 128 / 64.

## Wide images

`linkedin_cover.png` / `linkedin_cover_light.png` — 6336×1584 (4× the 1584×396
LinkedIn banner): the app tile centered on a flat canvas, no text (dark =
`#252525`, light = `#F6F8F9`). Regenerate with
`node website/scripts/gen-linkedin-cover.mjs` (writes `website/public/`).
