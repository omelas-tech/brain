#!/usr/bin/env node

/**
 * brain cloud — CLI for syncing with Brain Cloud or a self-hosted brain-store
 *
 * Usage:
 *   brain cloud login [--api-url URL] [--brain NAME|ID]
 *                                       Authenticate via device code flow
 *   brain cloud login --api-url URL --token-stdin
 *                                       Authenticate to a self-hosted store with a token
 *   brain cloud logout                  End the session and clear stored credentials
 *   brain cloud brains                  List the account's brains
 *   brain cloud use NAME|ID [--create]  Sync with another brain
 *   brain cloud sync                    Merge this brain and the cloud, losing nothing
 *   brain cloud push [--force]          Upload ~/.brain/ to the cloud
 *   brain cloud pull [--overwrite]      Merge the cloud's changes into ~/.brain/
 *   brain cloud auto on|off|status      Sync by itself in the background (off by default)
 *   brain cloud status                  Show connection and sync status
 */

const cloud = require('../src/cloud-sync');
const auto = require('../src/auto-sync');
const { getBrainDir } = require('../src/index-manager');

// Resolved via getBrainDir so Cloud sync targets the same brain as the rest of
// the CLI, including a $BRAIN_DIR override (synced folder, git working copy, …).
const BRAIN_DIR = getBrainDir();

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || args.includes('--help') || args.includes('-h')) {
    console.log(`
brain cloud — Brain Cloud sync CLI

Commands:
  login [--api-url URL]   Authenticate via device code flow
        [--brain NAME|ID] Link this brain (created if no brain has that name);
                          without it, the account's first brain
        [--auto]          Also turn on automatic sync
  logout                  End the session and clear stored credentials
  brains                  List the account's brains; * marks the linked one
  use NAME|ID [--create]  Sync with another brain. ~/.brain/ is left as it is:
                          pull to load that brain, or push into an empty one
  sync                    Merge this brain and the cloud: nothing is lost on either side
  push [--force]          Upload ~/.brain/ to the cloud (merges first if the cloud changed)
  pull [--overwrite]      Merge the cloud's changes into ~/.brain/ (--overwrite replaces local files)
  auto on                 Sync by itself from now on: shortly after a change, at the start
                          and end of a session. Off until you turn it on
  auto off | status       Turn it off, or show how it is doing
  auto pause [--for 60m]  Hold it for a while (at most 24h, 60m by default); auto resume ends it
  status                  Show connection and sync status

Self-hosted store (brain-store):
  login --api-url URL --token-stdin    Read the token from standard input, e.g.
                                         pbpaste | brain cloud login --api-url URL --token-stdin
  login --api-url URL --token TOKEN    Pass the token as an argument (it lands in shell history)
  login --api-url URL                  With BRAIN_STORE_TOKEN set in the environment
  --allow-http                         Permit plain HTTP to a host other than this machine

When the cloud has changes this device has not seen, push merges both sides
before uploading. --force uploads anyway and replaces what the cloud holds.
A sync that would remove a large share of the brain stops; --allow-deletions lets it through.
`.trim());
    process.exit(0);
  }

  switch (command) {
    case 'login':
      await cmdLogin(args);
      break;
    case 'logout':
      await cmdLogout();
      break;
    case 'brains':
      await cmdBrains();
      break;
    case 'use':
      await cmdUse(args);
      break;
    case 'push':
      await cmdPush(args);
      break;
    case 'pull':
      await cmdPull(args);
      break;
    case 'sync':
      await cmdSync(args);
      break;
    case 'auto':
      await cmdAuto(args);
      break;
    case 'status':
      await cmdStatus();
      break;
    default:
      console.error(`Unknown command: ${command}`);
      process.exit(1);
  }
}

async function cmdLogin(args) {
  let apiUrl;
  const urlIdx = args.indexOf('--api-url');
  if (urlIdx !== -1 && args[urlIdx + 1]) {
    apiUrl = args[urlIdx + 1];
  }

  const brain = flagValue(args, '--brain');

  const token = await readToken(args);
  if (token) {
    const result = await cloud.loginWithToken(BRAIN_DIR, apiUrl, token, {
      allowHttp: args.includes('--allow-http'),
      brain,
    });
    console.log(`✓ Logged in as ${result.user_email || 'unknown'}`);
    printLinked(result.brain_id, result.brain_name, result);
    console.log(`  API: ${result.api_url}`);
    await afterLogin(args);
    return;
  }

  console.log('Requesting device code...');
  const loginInfo = await cloud.login(BRAIN_DIR, apiUrl, { brain, allowHttp: args.includes('--allow-http') });

  console.log();
  console.log('  Open this URL in your browser to log in:');
  console.log();
  console.log(`    ${loginInfo.verify_url}`);
  console.log();
  console.log(`  Your code: ${loginInfo.user_code}`);
  console.log();
  console.log(`  Waiting for approval (expires in ${Math.floor(loginInfo.expires_in / 60)} min)...`);

  const choice = await loginInfo.waitForApproval();

  const config = cloud.readConfig(BRAIN_DIR);
  console.log();
  console.log(`✓ Logged in as ${config.user_email || 'unknown'}`);
  printLinked(config.brain_id, config.brain_name, choice || {});
  console.log(`  API: ${config.api_url}`);
  await afterLogin(args);
}

/** Offer automatic sync once, where it is relevant. Never turn it on unasked. */
async function afterLogin(args) {
  if (args.includes('--auto')) {
    console.log();
    await turnAutoOn(args);
  } else if (auto.mode(BRAIN_DIR) === 'on') {
    auto.resume(BRAIN_DIR); // signed in again: no need to wait out the last failure
    auto.trigger(BRAIN_DIR, 'write');
    console.log('  Automatic sync is on.');
  } else {
    console.log('  To sync without having to remember it: brain cloud auto on');
  }
}

async function turnAutoOn(args) {
  console.log('Syncing once before turning automatic sync on...');
  const result = await auto.enable(BRAIN_DIR, { allowDeletions: args.includes('--allow-deletions') });
  printSync(result);
  const { api_url: url } = cloud.readConfig(BRAIN_DIR);
  console.log();
  console.log('✓ Automatic sync is on.');
  console.log(`  Memories are sent to ${new URL(url).host} shortly after they change, and changes made`);
  console.log('  elsewhere arrive here when you start working. You will only hear about it if it needs you.');
  console.log('  Turn it off with: brain cloud auto off');
}

async function cmdAuto(args) {
  const sub = args[1] && !args[1].startsWith('--') ? args[1] : 'status';
  switch (sub) {
    case 'on':
      return turnAutoOn(args);
    case 'off':
      console.log(auto.disable(BRAIN_DIR) ? '✓ Automatic sync is off. Sync by hand with: brain cloud sync' : 'Automatic sync is already off.');
      return undefined;
    case 'pause': {
      const minutes = parseMinutes(flagValue(args, '--for') || '60m');
      console.log(auto.pause(BRAIN_DIR, { reason: 'user', until: Date.now() + minutes * 60000 })
        ? `✓ Automatic sync is paused for ${minutes} minutes. Resume with: brain cloud auto resume`
        : 'Automatic sync is off, so there is nothing to pause.');
      return undefined;
    }
    case 'resume':
      switch (auto.resume(BRAIN_DIR)) {
        case 'off': console.log('Automatic sync is off, so there is nothing to resume.'); break;
        case 'restore': console.log(auto.attention(BRAIN_DIR).message); break;
        default:
          auto.trigger(BRAIN_DIR, 'write');
          console.log('✓ Automatic sync is running again.');
      }
      return undefined;
    case 'status':
      return printAuto();
    default:
      throw new Error('Usage: brain cloud auto on | off | status | pause [--for 60m] | resume');
  }
}

function parseMinutes(text) {
  const m = /^(\d{1,4})(m|h)$/.exec(text);
  const minutes = m ? Number(m[1]) * (m[2] === 'h' ? 60 : 1) : 0;
  if (minutes < 1 || minutes > 24 * 60) throw new Error('--for takes a time such as 30m or 2h, up to 24h.');
  return minutes;
}

function printAuto() {
  console.log(`Automatic sync: ${auto.describe(BRAIN_DIR)}`);
  const note = auto.attention(BRAIN_DIR);
  if (note) console.log(`  ${note.message}`);
  const { error } = auto.readState(BRAIN_DIR);
  if (error) console.log(`  Last error: ${error.message}`);
  if (auto.mode(BRAIN_DIR, {}) === 'off') console.log('  Turn it on with: brain cloud auto on');
}

function flagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  if (!args[idx + 1] || args[idx + 1].startsWith('--')) throw new Error(`${flag} needs a value.`);
  return args[idx + 1];
}

/** After a login: which brain is linked, and the others an account has. */
function printLinked(brainId, brainName, { brains = [], created = false }) {
  console.log(`  Brain:    ${brainName ? `"${brainName}" ` : ''}(${brainId})${created ? ' — new' : ''}`);
  const others = brains.filter((b) => b.id !== brainId);
  if (others.length > 0) {
    console.log(`  This account has ${others.length} other brain${others.length === 1 ? '' : 's'}: ${others.map((b) => `"${b.name}"`).join(', ')}`);
    console.log('  Switch with: brain cloud use <name>');
  }
}

async function cmdBrains() {
  const brains = await cloud.listBrains(BRAIN_DIR);
  if (brains.length === 0) {
    console.log('This account has no brains yet. `brain cloud push` creates one.');
    return;
  }
  for (const b of brains) {
    const synced = b.last_synced_at ? `synced ${String(b.last_synced_at).slice(0, 10)}` : 'never synced';
    console.log(`${b.linked ? '*' : ' '} ${b.name}  (${b.id})  ${b.file_count || 0} files, ${synced}`);
  }
}

async function cmdUse(args) {
  const selector = args.slice(1).find((a) => !a.startsWith('--'));
  if (!selector) throw new Error('Usage: brain cloud use <name|id> [--create]');
  const result = await cloud.useBrain(BRAIN_DIR, selector, { create: args.includes('--create') });
  if (!result.changed) {
    console.log(`Already syncing with "${result.brain.name}".`);
    return;
  }
  console.log(`✓ Now syncing with "${result.brain.name}" (${result.brain.id})${result.created ? ' — new' : ''}`);
  console.log('  ~/.brain/ is unchanged. Next:');
  console.log('    brain cloud pull --overwrite   replace it with this brain\'s memories');
  console.log('    brain cloud sync               merge it with this brain\'s memories');
  console.log('    brain cloud push               upload it, if this brain is still empty');
  if (auto.mode(BRAIN_DIR, {}) === 'other_brain') {
    console.log('  Automatic sync was on for the previous brain and is off for this one, so the two');
    console.log('  are not merged by accident. Turn it on here with: brain cloud auto on');
  }
}

/**
 * A store token from --token-stdin, --token, or BRAIN_STORE_TOKEN, in that order.
 * Standard input is preferred: it keeps the token out of shell history and out of
 * the process list.
 */
async function readToken(args) {
  if (args.includes('--token-stdin')) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const token = Buffer.concat(chunks).toString('utf8').trim();
    if (!token) throw new Error('--token-stdin was given but standard input was empty.');
    return token;
  }
  const idx = args.indexOf('--token');
  if (idx !== -1) {
    if (!args[idx + 1]) throw new Error('--token needs a value.');
    return args[idx + 1];
  }
  return process.env.BRAIN_STORE_TOKEN || null;
}

async function cmdLogout() {
  // The server first, while this device still has the token that names the session.
  const session = await cloud.endSession(BRAIN_DIR);
  const gone = cloud.logout(BRAIN_DIR) || {};
  console.log('✓ Logged out. Credentials cleared.');
  const parts = [];
  if (gone.backups > 0) parts.push(`${gone.backups} sync backup${gone.backups === 1 ? '' : 's'}`);
  if (gone.conflicts > 0) parts.push(`${gone.conflicts} set-aside version${gone.conflicts === 1 ? '' : 's'} of memories edited on two devices`);
  if (parts.length > 0) {
    const one = gone.backups + gone.conflicts === 1;
    console.log(`  ${parts.join(' and ')} ${one ? 'was' : 'were'} kept in ${cloud.resolvePaths(BRAIN_DIR).cloudDir}.`);
    console.log(`  ${one ? 'It is' : 'They are'} on this device only. Delete that folder if you do not want ${one ? 'it' : 'them'}. Your memories were not touched.`);
  }
  if (session === 'ended') console.log('  The session was ended on the server.');
  else if (session === 'not_ended') console.log('  The session could not be ended on the server. It will expire by itself.');
}

// --allow-deletions typed on a push or a sync: the removal goes through here,
// and the store is told the upload is meant (confirmedDeletions).
function deletions(args) {
  const allowed = args.includes('--allow-deletions');
  return { allowDeletions: allowed, confirmedDeletions: allowed };
}

async function cmdPush(args) {
  console.log('Packing ~/.brain/ ...');
  let result;
  try {
    result = await auto.manual(BRAIN_DIR, () => cloud.push(BRAIN_DIR, { force: args.includes('--force'), ...deletions(args) }));
  } catch (err) {
    if (err.code !== 'PUSH_CONFLICT') throw err;
    // The store has changes this brain has not seen (a chat app or another
    // device saved something). Merge both sides instead of asking the user to
    // choose which one to lose.
    console.log('The cloud has changes this device has not seen. Merging both sides...');
    return printSync(await auto.manual(BRAIN_DIR, () => cloud.sync(BRAIN_DIR, deletions(args))));
  }
  console.log();
  console.log('✓ Push complete!');
  console.log(`  Size:     ${formatBytes(result.size_bytes)}`);
  console.log(`  Files:    ${result.file_count}`);
  console.log(`  Checksum: ${result.checksum}`);
  printRestorePoints(result);
}

async function cmdPull(args) {
  console.log('Downloading from cloud...');
  const overwrite = args.includes('--overwrite');
  const result = await cloud.pull(BRAIN_DIR, { overwrite, allowDeletions: args.includes('--allow-deletions') });
  console.log();
  if (overwrite) {
    console.log('✓ Pull complete! Local files were overwritten with the cloud copy.');
    console.log(`  Size:     ${formatBytes(result.size_bytes)}`);
    if (result.removed_local > 0) {
      const n = result.removed_local;
      console.log(`  ${n} ${n === 1 ? 'memory that was' : 'memories that were'} only on this device ${n === 1 ? 'was' : 'were'} removed with ${n === 1 ? 'its file' : 'their files'}.`);
    }
    if (result.backup) console.log(`  Backup of what was here: ${result.backup}`);
    return;
  }
  console.log(result.changed ? '✓ Pull complete! Cloud changes were merged into this brain.' : '✓ Nothing new in the cloud.');
  printReport(result);
  console.log('  Memories that exist only here were kept. Run `brain cloud sync` to upload them.');
}

async function cmdSync(args) {
  console.log('Syncing with the cloud...');
  printSync(await auto.manual(BRAIN_DIR, () => cloud.sync(BRAIN_DIR, deletions(args))));
}

function printSync(result) {
  console.log();
  const headline = {
    in_sync: '✓ Already in sync. Nothing to do.',
    uploaded: '✓ Synced. Your changes were uploaded.',
    downloaded: '✓ Synced. Cloud changes were merged into this brain.',
    merged: '✓ Synced. Both sides had changes; they were merged.',
  }[result.status] || '✓ Synced.';
  console.log(headline);
  printReport(result);
}

function printReport(result) {
  const r = result.report;
  if (r) {
    const line = (n, text) => { if (n > 0) console.log(`  ${n} ${text}`); };
    line(r.from_cloud_new, 'new from the cloud');
    line(r.from_cloud_updated, 'updated from the cloud');
    line(r.to_cloud_new, 'new from this device');
    line(r.to_cloud_updated, 'updated on this device');
    line(r.removed_here, 'removed elsewhere, moved to _archived/ here');
    line(r.removed_in_cloud, 'removed here, now removed from the cloud');
    line(r.conflicts, 'edited on both sides: one version was kept');
    line(r.skipped, 'entries from the cloud skipped as invalid');
  }
  if (result.conflicts_dir) console.log(`  The other versions are kept in ${result.conflicts_dir}`);
  if (result.backup) console.log(`  Backup taken before changing anything: ${result.backup}`);
  printRestorePoints(result);
  if (result.reindexed === false) console.log('  The search index could not be rebuilt. Run: brain recall --reindex');
}

/** After an erased memory left the cloud: what happened to the earlier copies that still held it. */
function printRestorePoints(result) {
  const text = {
    purged: 'Earlier cloud versions and local sync backups held an erased memory, so they were deleted.',
    unsupported: 'This store cannot delete earlier versions. They still hold an erased memory until newer ones replace them.',
    pending: 'Earlier cloud versions still hold an erased memory. The next sync tries to delete them again.',
  }[result.restore_points];
  if (text) console.log(`  ${text}`);
}

async function cmdStatus() {
  const s = await cloud.status(BRAIN_DIR);

  if (!s.connected) {
    console.log('☁️  Not connected to Brain Cloud');
    console.log('   Run: brain cloud login');
    return;
  }

  console.log('☁️  Brain Cloud Status');
  console.log('─────────────────────────');
  console.log(`  API:          ${s.api_url}`);
  console.log(`  User:         ${s.user_email || 'unknown'}`);
  console.log(`  Brain ID:     ${s.brain_id || 'none'}`);
  if (s.brain_name) console.log(`  Brain Name:   ${s.brain_name}`);
  if (s.brain_size !== null) console.log(`  Cloud Size:   ${formatBytes(s.brain_size)}`);
  if (s.brain_files !== null) console.log(`  Cloud Files:  ${s.brain_files}`);
  console.log(`  Last Push:    ${s.last_push || 'never'}`);
  console.log(`  Last Pull:    ${s.last_pull || 'never'}`);
  console.log(`  Last Synced:  ${s.last_synced || 'never'}`);
  console.log(`  Connected:    ${s.connected_at || 'unknown'}`);
  console.log(`  Auto Sync:    ${auto.describe(BRAIN_DIR)}`);
  const note = auto.attention(BRAIN_DIR);
  if (note) console.log(`\n  ${note.message}`);
}

function formatBytes(bytes) {
  if (bytes === 0 || bytes === null || bytes === undefined) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
