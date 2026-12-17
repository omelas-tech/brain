#!/usr/bin/env node

/**
 * brain init — create an empty brain, without setting up a coding agent.
 *
 * For hosts that bring their own integration (OpenClaw, Hermes, MCP clients).
 * Never overwrites anything; running it again is harmless.
 */

const { initializeBrain } = require('../src/installer');

function main(argv = []) {
  if (argv.length > 0) {
    console.error(`brain init takes no options (got: ${argv.join(' ')}). Set BRAIN_DIR to use another folder.`);
    process.exitCode = 1;
    return;
  }
  const { alreadyExists, needsRecovery, brainDir } = initializeBrain();
  if (needsRecovery) {
    console.error(`${brainDir} holds memories or a sync connection but has no index.json, so nothing was changed.`);
    console.error('If the folder is still syncing, wait for it to finish. Otherwise bring the index back with');
    console.error('`brain restore --list`, or copy index.json from a backup.');
    process.exitCode = 1;
    return;
  }
  if (alreadyExists) {
    console.log(`Your brain already exists at ${brainDir}. Nothing was changed.`);
    return;
  }
  console.log(`Created your brain at ${brainDir}`);
  console.log('To set up a coding agent such as Claude Code or Codex, run `brain install`.');
}

module.exports = { main };
