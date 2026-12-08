#!/usr/bin/env node

/**
 * brain review — deterministic maintenance proposals (see src/review.js).
 *
 * Usage: brain review
 *
 * Lists duplicate memories, likely supersessions, faded memories, signature
 * problems and memories stored as ordinary that now read as sensitive or
 * blocked, each with the command that would apply it. Changes nothing.
 * Honors BRAIN_DIR.
 */

const fs = require('fs');
const path = require('path');
const { readIndex, readConfig, getBrainDir } = require('../src/index-manager');
const { computeReview } = require('../src/review');

function main() {
  const brainDir = getBrainDir();
  if (!fs.existsSync(path.join(brainDir, 'index.json'))) {
    console.log(JSON.stringify({ memory_count: 0, note: 'Brain not initialized.' }));
    return;
  }
  console.log(JSON.stringify(computeReview(brainDir, readIndex(), readConfig()), null, 2));
}

if (require.main === module) main();
module.exports = { main };
