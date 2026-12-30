const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

describe('which checks a change needs', () => {
  let ci, release;
  before(async () => {
    ci = await import('../scripts/ci-scope.mjs');
    release = await import('../scripts/require-full-check.mjs');
  });
  const jobs = (files) => ci.matrixOf(ci.scopeOf(files)).map((j) => `${j.os.split('-')[0]} ${j.node}`);

  it('connector only: the connector tests and nothing else', () => {
    assert.deepEqual(ci.scopeOf(['connector/src/clients.ts']), { plugin: false, integrations: false, connector: true, quick: false });
    assert.deepEqual(jobs(['connector/src/clients.ts']), []);
  });

  it('website or text only: one quick run', () => {
    for (const f of ['website/src/app/page.tsx', 'CHANGELOG.md', 'docs/a.md']) {
      assert.deepEqual(jobs([f]), ['ubuntu 22'], f);
      assert.equal(ci.scopeOf([f]).connector, false, f);
    }
  });

  it('plugin code: oldest and newest Node on Linux and Windows, and all that builds on it', () => {
    for (const f of ['bin/brain.js', 'src/scorer.js', 'hooks/hooks.json', 'store/lib/oidc.js', 'package.json', 'commands/brain/sleep.md', '.github/workflows/ci.yml']) {
      assert.deepEqual(jobs([f]), ['ubuntu 18', 'ubuntu 24', 'windows 18', 'windows 24'], f);
      const s = ci.scopeOf([f]);
      assert.ok(s.connector && s.integrations, f);
    }
  });

  it('a mix gets the checks of every part', () => {
    const s = ci.scopeOf(['connector/a.ts', 'website/b.tsx', 'integrations/pi/c.mjs']);
    assert.ok(s.connector && s.integrations && s.plugin);
  });

  it('an unknown folder or an unknown base runs everything', () => {
    for (const s of [ci.scopeOf(['new-folder/x.js']), ci.scopeOf(null)]) assert.ok(s.plugin && s.connector && s.integrations);
    assert.equal(ci.changedFiles(''), null);
    assert.equal(ci.changedFiles('0'.repeat(40)), null);
    assert.equal(ci.changedFiles('--output=x'), null);
  });

  it('a release needs a full check of its plugin code, not of its version bump', () => {
    const bump = ['package.json', 'CHANGELOG.md', 'server.json', '.claude-plugin/plugin.json', 'website/public/data/changelog.json', 'connector/src/a.ts'];
    assert.deepEqual(release.uncheckedFiles(bump, true), []);
    assert.deepEqual(release.uncheckedFiles(bump, false), ['package.json']);
    assert.deepEqual(release.uncheckedFiles([...bump, 'src/scorer.js'], true), ['src/scorer.js']);
  });
});
