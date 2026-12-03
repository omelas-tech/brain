#!/usr/bin/env node

/**
 * brain episodes — the raw-history layer (see src/episodes.js).
 *
 * Usage:
 *   brain episodes ingest [--source claude-code|codex] [--since ISO] [--project P] [--limit N]
 *                         Render agent transcripts into local, line-numbered episodes
 *   brain episodes search "<terms>" [--regex PATTERN] [--project P] [--source S] [--limit N] [--context N]
 *                         Lines containing every term (or matching PATTERN), newest first,
 *                         each with a citation: episode:<source>/<session>#L<n>
 *   brain episodes read <episode-id> [--from L] [--to L]
 *                         A line range of one episode (default: first 80 lines)
 *   brain episodes stats  How many episodes, per source, over what dates
 *
 * Episodes stay on this machine (.local/ is never synced).
 */

const { ingestEpisodes, searchEpisodes, readEpisode, episodeStats } = require('../src/episodes');

function emit(obj) { console.log(JSON.stringify(obj, null, 2)); }
function done(r) { if (r && r.error) { console.error(JSON.stringify(r)); process.exit(1); } emit(r); }

function flag(args, name) {
  const i = args.indexOf(name);
  return i !== -1 ? args[i + 1] : undefined;
}
function num(v) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : undefined; }

const USAGE = 'Usage: brain episodes <ingest|search "<terms>"|read <id>|stats> [options]';

function main(argv) {
  const args = argv || process.argv.slice(2);
  const action = args[0];
  const rest = args.slice(1);
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith('--')) { i++; continue; }
    positional.push(rest[i]);
  }
  switch (action) {
    case 'ingest':
      return done(ingestEpisodes({
        source: flag(rest, '--source'), since: flag(rest, '--since'), project: flag(rest, '--project'), limit: num(flag(rest, '--limit')),
      }));
    case 'search':
      return done(searchEpisodes({
        query: positional.join(' '), regex: flag(rest, '--regex'), project: flag(rest, '--project'),
        source: flag(rest, '--source'), limit: num(flag(rest, '--limit')), context: num(flag(rest, '--context')),
      }));
    case 'read':
      if (!positional[0]) return done({ error: USAGE });
      return done(readEpisode({ id: positional[0], from: num(flag(rest, '--from')), to: num(flag(rest, '--to')) }));
    case 'stats':
      return done(episodeStats());
    default:
      return done({ error: USAGE });
  }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { main };
