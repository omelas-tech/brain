'use strict';

/**
 * brain-store — characters nobody can see
 *
 * A person approves the text on the page, and an AI tool reads every code
 * point. So a character that shows nothing must not travel with an approved
 * text: variation selectors alone can carry a whole hidden sentence. The rules
 * are in SHARED-BRAINS.md §3, and test/fixtures/invisible.json checks them here
 * and in the hosted service.
 *
 * The ranges are written out instead of asking \p{…}, so that the answer does
 * not depend on the Unicode version of the Node that runs the store.
 */

// Unicode's Default_Ignorable_Code_Point, and the interlinear annotation marks.
const INVISIBLE = [
  [0xAD, 0xAD], [0x34F, 0x34F], [0x61C, 0x61C], [0x115F, 0x1160], [0x17B4, 0x17B5], [0x180B, 0x180F],
  [0x200B, 0x200F], [0x202A, 0x202E], [0x2060, 0x206F], [0x3164, 0x3164], [0xFE00, 0xFE0F], [0xFEFF, 0xFEFF],
  [0xFFA0, 0xFFA0], [0xFFF0, 0xFFFB], [0x1BCA0, 0x1BCA3], [0x1D173, 0x1D17A], [0xE0000, 0xE0FFF],
];
// Blocks with pictures: emoji, arrows, symbols.
const PICTURE = [
  [0xA9, 0xA9], [0xAE, 0xAE], [0x203C, 0x203C], [0x2049, 0x2049], [0x2122, 0x2122], [0x2139, 0x2139],
  [0x2190, 0x21FF], [0x2300, 0x23FF], [0x24C2, 0x24C2], [0x25A0, 0x27BF], [0x2934, 0x2935], [0x2B00, 0x2BFF],
  [0x3030, 0x3030], [0x303D, 0x303D], [0x3297, 0x3297], [0x3299, 0x3299], [0x1F000, 0x1FAFF],
];
// Scripts whose spelling uses the two joiners: Arabic to N'Ko and their
// extensions, the scripts of India and Sri Lanka, Myanmar, Khmer, Mongolian.
const JOINING = [[0x600, 0x7FF], [0x840, 0xDFF], [0x1000, 0x109F], [0x1780, 0x18AF], [0xFB50, 0xFDFF], [0xFE70, 0xFEFC]];

const ZWNJ = 0x200C;
const ZWJ = 0x200D;
const TEXT_STYLE = 0xFE0E;
const EMOJI_STYLE = 0xFE0F;
const KEYCAP = 0x20E3;

const within = (ranges, cp) => cp !== undefined && ranges.some(([from, to]) => cp >= from && cp <= to);
const keycapBase = (cp) => (cp >= 0x30 && cp <= 0x39) || cp === 0x23 || cp === 0x2A; // 0-9 # *

/** Whether the invisible `cp` does a visible job here, between the character kept before it and the next one. */
function needed(cp, before, after) {
  if (cp === EMOJI_STYLE || cp === TEXT_STYLE) {
    return within(PICTURE, before) || (keycapBase(before) && after === KEYCAP);
  }
  if (cp !== ZWNJ && cp !== ZWJ) return false;
  if (within(JOINING, before)) return true;
  return cp === ZWJ && (within(PICTURE, before) || before === EMOJI_STYLE) && within(PICTURE, after);
}

/** `text` without the characters that show nothing. The few that spelling and emoji need stay, one at a time. */
function stripInvisible(text) {
  const points = Array.from(text, (c) => c.codePointAt(0));
  const kept = [];
  points.forEach((cp, i) => {
    if (!within(INVISIBLE, cp) || needed(cp, kept[kept.length - 1], points[i + 1])) kept.push(cp);
  });
  return kept.map((cp) => String.fromCodePoint(cp)).join('');
}

module.exports = { stripInvisible };
