'use strict';

/**
 * A short, single-line excerpt of a memory file for callers that show recalled
 * memories to a model: the prompt hooks and `brain recall --excerpts`.
 */

const EXCERPT_CHARS = 240;

/** First `max` characters of a memory body (frontmatter and first heading removed), on one line. */
function excerptOf(fileContent, max = EXCERPT_CHARS) {
  const body = String(fileContent || '')
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
    .replace(/^#+\s.*$/m, '').replace(/\s+/g, ' ').trim();
  if (body.length <= max) return body;
  const cut = body.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd() + '…';
}

module.exports = { EXCERPT_CHARS, excerptOf };
