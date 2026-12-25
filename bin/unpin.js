#!/usr/bin/env node

/**
 * brain unpin — remove a memory from the always-present semantic tier.
 *
 * Usage:
 *   brain unpin <id>
 */

const { unpinMemory } = require('../src/pinning');

function parseArgs(argv) {
  const args = { id: null };
  for (const a of argv) {
    if (!a.startsWith('--') && !args.id) args.id = a;
  }
  return args;
}

function main(argv) {
  const args = parseArgs(argv || process.argv.slice(2));
  if (!args.id) {
    console.error(JSON.stringify({ error: 'Usage: brain unpin <id>' }));
    process.exit(1);
  }
  let result;
  try {
    result = unpinMemory(undefined, args.id);
  } catch (err) {
    // A damaged index.json, or another process holding the brain: an error, not a stack trace.
    result = { error: err instanceof SyntaxError ? `Corrupt index.json in ~/.brain/ — ${err.message}. Fix the JSON manually or restore from sync/backup.` : err.message };
  }
  if (result.error) {
    console.error(JSON.stringify(result));
    process.exit(1);
  }
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = { main, parseArgs };
