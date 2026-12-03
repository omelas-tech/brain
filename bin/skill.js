#!/usr/bin/env node

/**
 * brain skill — manage procedural skills (CoALA Phase 2).
 *
 * Usage:
 *   brain skill list                    Advertised index (name + description)
 *   brain skill show <name>             Full SKILL.md (L1 disclosure)
 *   brain skill use <name> [--failed]   Record a use; success strengthens,
 *                                       --failed weakens (demotion feedback)
 *   brain skill verify <name>           Check the skill's declared
 *                                       preconditions against the current
 *                                       directory. Read-only, never executes.
 *   brain skill served                  Which skills the MCP connector
 *                                       publishes to hosts, and why the rest
 *                                       are withheld
 *   brain skill remove <name>           Delete a skill
 *   brain skill add                     Create a skill from JSON on stdin:
 *                                       { name, description, triggers[], body }
 */

const fs = require('fs');
const {
  addSkill, listSkills, showSkill, useSkill, removeSkill, exportSkill, verifySkillByName,
} = require('../src/skills');

function emit(obj) { console.log(JSON.stringify(obj, null, 2)); }
function fail(obj) { console.error(JSON.stringify(obj)); process.exit(1); }
function done(result) { return result && result.error ? fail(result) : emit(result); }

const USAGE = 'Usage: brain skill <list|served|show <name>|use <name> [--failed]|verify <name>|add|remove <name>|export <name> [--target claude|gemini]>';

function main(argv) {
  const args = argv || process.argv.slice(2);
  const action = args[0];
  const rest = args.slice(1);
  const firstName = rest.find((a) => !a.startsWith('--'));

  switch (action) {
    case 'list':
      return emit(listSkills(undefined));
    case 'served': {
      const { buildSkillCatalog } = require('../src/skill-publish');
      const cat = buildSkillCatalog(undefined);
      return emit({
        published: cat.skills.map((sk) => ({ name: sk.name, uri: sk.uri, files: sk.resources.length })),
        withheld: cat.withheld,
      });
    }
    case 'show':
      if (!firstName) return fail({ error: USAGE });
      return done(showSkill(undefined, firstName));
    case 'use':
      if (!firstName) return fail({ error: USAGE });
      return done(useSkill(undefined, firstName, { failed: rest.includes('--failed') }));
    case 'verify':
      if (!firstName) return fail({ error: USAGE });
      return done(verifySkillByName(undefined, firstName));
    case 'remove':
      if (!firstName) return fail({ error: USAGE });
      return done(removeSkill(undefined, firstName));
    case 'export': {
      if (!firstName) return fail({ error: 'Usage: brain skill export <name> [--target claude|gemini]' });
      const ti = rest.indexOf('--target');
      const target = ti !== -1 ? rest[ti + 1] : 'claude';
      return done(exportSkill(undefined, firstName, target));
    }
    case 'add': {
      if (process.stdin.isTTY) return fail({ error: 'Pipe a skill JSON via stdin' });
      let input;
      try { input = JSON.parse(fs.readFileSync(0, 'utf-8')); }
      catch (e) { return fail({ error: `Invalid JSON: ${e.message}` }); }
      return done(addSkill(undefined, input));
    }
    default:
      return fail({ error: USAGE });
  }
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = { main };
