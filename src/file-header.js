'use strict';

/**
 * The header (frontmatter) of a memory file: how a text value is written into it,
 * and where it ends. Every command that writes a header uses these two.
 */

/**
 * A text value for the header: quoted, on one line, and read back unchanged by any
 * YAML reader. `---` is written as an escape, because older versions and Brain
 * Cloud end the header at the first one they find.
 */
function headerText(value) {
  return JSON.stringify(String(value ?? ''))
    .replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
    .replace(/-{3,}/g, (dashes) => '\\u002d'.repeat(dashes.length));
}

/** A list of text values, on one line. */
const headerList = (values) => `[${values.map(headerText).join(', ')}]`;

/** [start, end] of the lines between the opening and the closing `---`, or null. */
function headerSpan(text) {
  const open = /^\ufeff?---[ \t]*\r?\n/.exec(text);
  if (!open) return null;
  const close = /^---[ \t]*\r?$/m.exec(text.slice(open[0].length));
  return close ? [open[0].length, open[0].length + close.index] : null;
}

module.exports = { headerText, headerList, headerSpan };
