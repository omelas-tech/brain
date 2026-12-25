#!/usr/bin/env node

/**
 * brain supersede — bound an existing memory by an existing successor.
 *
 * Usage:
 *   brain supersede <old_id> [<old_id>...] --by <new_id> [--valid-until ISO] [--dry-run]
 *
 * `memorize --supersedes` only works at write time, so a contradiction noticed
 * later — during sleep, during recall, or in an audit — had no way to be
 * resolved short of writing a duplicate of the newer fact. This links two
 * memories that already exist: the old one gets `superseded_by` and a
 * `valid_until` (default: the successor's valid_from / created), the successor
 * records `supersedes`, and a manual association edge joins them. Nothing is
 * deleted — recall demotes the old fact and still answers "that was true until
 * <date>".
 *
 * Deciding that B ended A is a judgement call, so this is an explicit command
 * the agent runs after confirming with the user (or during a user-approved
 * sleep pass) — never something recall does on its own.
 */

const {
  readIndex,
  writeIndex,
  readConfig,
  readAssociations,
  writeAssociations,
  reinforceEdge,
  getBrainDir,
} = require('../src/index-manager');
const { lockBrain } = require('../src/brain-lock');
const { applySupersession, supersessionInstant, parseInstant } = require('../src/temporal');
const { setFrontmatterFields } = require('../src/pinning');
const { headerList } = require('../src/file-header');
const { appendAudit } = require('../src/audit');
const { staleDerivatives } = require('../src/derived');
const { isSensitiveHidden } = require('../src/sensitivity');

function parseArgs(argv) {
  const args = { olds: [], by: null, validUntil: undefined, dryRun: false };
  // A flag at the end, or followed by another flag, has no value.
  const value = (i) => (argv[i] === undefined || argv[i].startsWith('--') ? null : argv[i]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--by') { args.by = value(++i); if (args.by === null) args.missing = '--by'; }
    else if (a === '--valid-until') { args.validUntil = value(++i); if (args.validUntil === null) args.missing = '--valid-until'; }
    else if (a === '--dry-run') args.dryRun = true;
    else if (!a.startsWith('--')) args.olds.push(a);
  }
  return args;
}

function fail(msg) {
  console.error(JSON.stringify({ error: msg }));
  process.exit(1);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.missing) fail(`${args.missing} needs a value`);
  if (!args.by || !args.olds.length) {
    fail('Usage: brain supersede <old_id> [<old_id>...] --by <new_id> [--valid-until ISO] [--dry-run]');
  }

  const brainDir = getBrainDir();
  if (!args.dryRun) lockBrain(brainDir); // released on exit
  const index = readIndex();
  if (!index) fail('Brain not initialized.');
  const successor = index.memories[args.by];
  if (!successor) fail(`Unknown successor id: ${args.by}`);
  // A memory nobody has reviewed yet replaces nothing: memorize holds the
  // same intent back until `brain verify approve`.
  if (successor.quarantined || isSensitiveHidden(successor, readConfig())) {
    fail(`Successor is pending verification — approve it first: brain verify approve ${args.by}`);
  }

  let validUntil = supersessionInstant(successor);
  if (args.validUntil !== undefined) {
    const t = parseInstant(args.validUntil);
    if (t == null) fail(`Invalid --valid-until: ${args.validUntil}`);
    validUntil = new Date(t).toISOString();
  }

  // Everything the successor is itself replaced by, directly or further on:
  // replacing any of those with it would close a circle with no current fact.
  const chain = new Set();
  for (let next = successor.superseded_by; next && !chain.has(next); next = (index.memories[next] || {}).superseded_by) {
    chain.add(next);
  }
  // A date given on the command line replaces an automatic end date; one the
  // author set on the memory is kept, and the answer says so.
  const explicitUntil = args.validUntil !== undefined;
  const keepsOwnUntil = (entry) => Boolean(entry.valid_until) && !entry.valid_until_auto;
  const startsAtOrAfter = (entry, until) => {
    const from = parseInstant(entry.valid_from);
    return from != null && parseInstant(until) <= from;
  };

  const skipped = [];
  const targets = [];
  for (const id of new Set(args.olds)) {
    const entry = index.memories[id];
    if (!entry) skipped.push({ id, reason: 'unknown id' });
    else if (id === args.by) skipped.push({ id, reason: 'cannot supersede itself' });
    else if (chain.has(id)) skipped.push({ id, reason: 'would form a cycle' });
    else if (explicitUntil && !keepsOwnUntil(entry) && startsAtOrAfter(entry, validUntil)) {
      skipped.push({ id, reason: `--valid-until (${validUntil}) must be after its valid_from (${entry.valid_from})` });
    } else targets.push(id);
  }

  if (args.dryRun) {
    console.log(JSON.stringify({
      dry_run: true,
      successor: { id: args.by, title: successor.title },
      would_supersede: targets.map((id) => ({ id, title: index.memories[id].title, valid_until: (explicitUntil && !keepsOwnUntil(index.memories[id]) ? null : index.memories[id].valid_until) || validUntil })),
      skipped,
    }, null, 2));
    return;
  }

  const kept = new Set();
  if (explicitUntil) {
    for (const id of targets) {
      const entry = index.memories[id];
      if (keepsOwnUntil(entry)) kept.add(id);
      else delete entry.valid_until; // stamped again below, with the given date
    }
  }
  // Named on purpose: here a reminder is replaced too (`brain remind reopen` brings it back).
  const applied = applySupersession(brainDir, index, args.by, targets, { validUntil, reminders: true });

  if (applied.length) {
    const list = [...new Set([...(successor.supersedes || []), ...applied.map((a) => a.id)])];
    successor.supersedes = list;
    setFrontmatterFields(brainDir, successor.path, {
      supersedes: headerList(list),
    }, { raw: ['supersedes'] });
    writeIndex(index);

    const associations = readAssociations() || { version: 1, edges: {} };
    for (const a of applied) reinforceEdge(associations, args.by, a.id, 'manual', 0.20);
    writeAssociations(associations);

    appendAudit(brainDir, {
      ts: new Date().toISOString(),
      event: 'supersede',
      id: args.by,
      superseded: applied.map((a) => a.id),
      valid_until: validUntil,
    });
  }

  // Memories built from what was just replaced still state the old fact.
  const stale = applied.length ? staleDerivatives(brainDir, index, { replacedBy: args.by }) : [];

  console.log(JSON.stringify({
    successor: { id: args.by, title: successor.title },
    superseded: applied.map((a) => ({
      ...a,
      valid_until: index.memories[a.id].valid_until,
      ...(kept.has(a.id) ? { valid_until_kept: true } : {}),
    })),
    ...(stale.length ? { stale_derivatives: stale } : {}),
    skipped,
  }, null, 2));
}

main();
