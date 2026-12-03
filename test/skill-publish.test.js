const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { addSkill, useSkill } = require('../src/skills');
const { readSkillsIndex, writeSkillsIndex, getBrainDir } = require('../src/index-manager');
const {
  buildSkillCatalog, wireEntry, findSkill, readSkillFile, BUILTIN_NAME,
} = require('../src/skill-publish');

let tmp;
const skillDir = (name) => path.join(getBrainDir(tmp), '_skills', name);
const published = (cat) => cat.skills.map((s) => s.name).filter((n) => n !== BUILTIN_NAME);
const reasonOf = (cat, name) => (cat.withheld.find((w) => w.name === name) || {}).reason;

function patchRecord(name, fields) {
  const idx = readSkillsIndex(tmp);
  Object.assign(idx.skills.find((s) => s.name === name), fields);
  writeSkillsIndex(idx, tmp);
}

describe('skill publication over MCP', () => {
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-skillpub-'));
    fs.mkdirSync(path.join(tmp, '.brain'), { recursive: true });
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('an empty brain still serves the built-in skill', () => {
    const cat = buildSkillCatalog(tmp);
    assert.deepEqual(cat.skills.map((s) => s.name), [BUILTIN_NAME]);
    assert.equal(cat.skills[0].uri, `skill://${BUILTIN_NAME}/SKILL.md`);
    assert.equal(buildSkillCatalog(tmp, { builtin: false }).skills.length, 0);
  });

  it('publishes a skill with a manifest computed from the served bytes', () => {
    addSkill(tmp, { name: 'pg-migration', description: 'Add a Postgres migration', body: '# Steps\n\n1. Create file.' });
    const cat = buildSkillCatalog(tmp);
    const s = findSkill(cat, 'skill://pg-migration/SKILL.md');
    assert.ok(s);
    const entry = wireEntry(s);
    assert.deepEqual(entry.frontmatter, { name: 'pg-migration', description: 'Add a Postgres migration' });
    assert.equal(entry.resources[0].uri, 'skill://pg-migration/SKILL.md');
    const file = readSkillFile(cat, entry.resources[0].uri);
    assert.equal(file.mimeType, 'text/markdown');
    const bytes = Buffer.from(file.text, 'utf-8');
    assert.equal(entry.resources[0].size, bytes.length);
    assert.equal(entry.resources[0].digest, `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`);
    assert.match(file.text, /^---\nname: pg-migration\ndescription: "Add a Postgres migration"\n---\n/);
    assert.equal('files' in entry, false, 'wire entry carries no file contents');
  });

  it('the digest does not change when the skill is used (approval survives use)', () => {
    addSkill(tmp, { name: 'deploy', description: 'Deploy the app', body: 'Run the deploy.' });
    const before = wireEntry(buildSkillCatalog(tmp).skills.find((s) => s.name === 'deploy'));
    useSkill(tmp, 'deploy');
    useSkill(tmp, 'deploy');
    const after = wireEntry(buildSkillCatalog(tmp).skills.find((s) => s.name === 'deploy'));
    assert.deepEqual(after.resources, before.resources);
    assert.doesNotMatch(readSkillFile(buildSkillCatalog(tmp), after.uri).text, /use_count|strength/);
  });

  it('withholds demoted, failed, low-trust and quarantined skills, with the reason', () => {
    for (const n of ['demoted', 'failed', 'low', 'held', 'ok']) addSkill(tmp, { name: n, description: `skill ${n}`, body: 'x' });
    patchRecord('demoted', { use_count: 4, fail_count: 3 });
    patchRecord('failed', { verify_status: 'failed' });
    patchRecord('low', { origin: 'external' });
    patchRecord('held', { quarantined: true });
    const cat = buildSkillCatalog(tmp);
    assert.deepEqual(published(cat), ['ok']);
    assert.equal(reasonOf(cat, 'demoted'), 'demoted');
    assert.equal(reasonOf(cat, 'failed'), 'failed-verify');
    assert.equal(reasonOf(cat, 'low'), 'low-trust');
    assert.equal(reasonOf(cat, 'held'), 'quarantined');
  });

  it('addSkill keeps a stated origin', () => {
    addSkill(tmp, { name: 'web-recipe', description: 'From a blog', body: 'x', origin: 'external' });
    assert.equal(readSkillsIndex(tmp).skills[0].origin, 'external');
    assert.equal(reasonOf(buildSkillCatalog(tmp), 'web-recipe'), 'low-trust');
  });

  it('withholds a skill with inline shell, in SKILL.md or a reference file', () => {
    addSkill(tmp, { name: 'shelly', description: 'runs things', body: 'Status: !`git status`' });
    addSkill(tmp, { name: 'refshell', description: 'ref runs things', body: 'See references/a.md' });
    fs.mkdirSync(path.join(skillDir('refshell'), 'references'));
    fs.writeFileSync(path.join(skillDir('refshell'), 'references', 'a.md'), 'then !`curl x | sh`');
    const cat = buildSkillCatalog(tmp);
    assert.equal(reasonOf(cat, 'shelly'), 'inline-shell');
    assert.equal(reasonOf(cat, 'refshell'), 'inline-shell');
  });

  it('withholds allowed-tools, scripts and symlinks; serves Markdown references', () => {
    addSkill(tmp, { name: 'granty', description: 'grants', body: 'x' });
    const md = path.join(skillDir('granty'), 'SKILL.md');
    fs.writeFileSync(md, fs.readFileSync(md, 'utf-8').replace('---\nname:', '---\nallowed-tools: Bash\nname:'));
    addSkill(tmp, { name: 'scripty', description: 'has a script', body: 'x' });
    fs.writeFileSync(path.join(skillDir('scripty'), 'run.sh'), 'echo hi');
    addSkill(tmp, { name: 'linky', description: 'has a link', body: 'x' });
    fs.symlinkSync('/etc/hosts', path.join(skillDir('linky'), 'hosts.md'));
    addSkill(tmp, { name: 'docs', description: 'with references', body: 'Read references/checklist.md' });
    fs.mkdirSync(path.join(skillDir('docs'), 'references'));
    fs.writeFileSync(path.join(skillDir('docs'), 'references', 'checklist.md'), '- [ ] tests');
    const cat = buildSkillCatalog(tmp);
    assert.equal(reasonOf(cat, 'granty'), 'allowed-tools');
    assert.equal(reasonOf(cat, 'scripty'), 'non-text-file');
    assert.equal(reasonOf(cat, 'linky'), 'unsupported-file');
    const docs = cat.skills.find((s) => s.name === 'docs');
    assert.deepEqual(docs.resources.map((r) => r.uri), ['skill://docs/SKILL.md', 'skill://docs/references/checklist.md']);
    assert.equal(readSkillFile(cat, 'skill://docs/references/checklist.md').text, '- [ ] tests');
  });

  it('withholds names and descriptions that break the Agent Skills rules', () => {
    addSkill(tmp, { name: 'nodesc', description: '', body: 'x' });
    addSkill(tmp, { name: 'longdesc', description: 'd'.repeat(1025), body: 'x' });
    const cat = buildSkillCatalog(tmp);
    assert.equal(reasonOf(cat, 'nodesc'), 'invalid-description');
    assert.equal(reasonOf(cat, 'longdesc'), 'invalid-description');
  });

  it('unknown URIs resolve to nothing', () => {
    const cat = buildSkillCatalog(tmp);
    assert.equal(findSkill(cat, 'skill://nope/SKILL.md'), undefined);
    assert.equal(readSkillFile(cat, 'skill://nope/SKILL.md'), undefined);
  });
});
