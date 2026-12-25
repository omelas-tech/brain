#!/usr/bin/env node

/**
 * brain remind — reminders: memories that come back on a date, or at the next
 * session in their project, until they are handled (src/reminders.js).
 *
 * Usage:
 *   brain remind "<title>" [--at <when> | --in <30m|4h|3d|2w>] [--note <text>|-]
 *                          [--project <name> | --global] [--sensitive]
 *   brain remind add "<title>" ...        the same, for a title such as "list"
 *   brain remind list [--due] [--all] [--project <name>]
 *   brain remind show <id>
 *   brain remind done <id> [<id>...]
 *   brain remind cancel <id>
 *   brain remind snooze <id> --at <when> | --in <duration>
 *   brain remind reopen <id>
 *
 * JSON on stdout. An error is {"error": "..."} on stderr with exit code 1.
 */

const path = require('path');
const { getBrainDir, readIndex, writeIndex, readConfig, readArchiveIndex } = require('../src/index-manager');
const { withBrainLock } = require('../src/brain-lock');
const { appendAudit } = require('../src/audit');
const { readMemoryFile } = require('../src/memory-file');
const { clearSupersessionOf } = require('../src/temporal');
const { storeMemories, detectAgent } = require('./memorize');
const R = require('../src/reminders');

const USAGE = 'Usage: brain remind "<title>" [--at <date> | --in <30m|4h|3d|2w>] [--note <text>] [--project <name> | --global], ' +
  'or brain remind list | show <id> | done <id> | cancel <id> | snooze <id> --at <date> | reopen <id>';

// Which options each form takes. Anything else is an error, so that a typo such as
// `--on 2027-01-04` cannot quietly create a reminder without its date.
const VALUE = { '--at': 'at', '--in': 'in', '--note': 'note', '--project': 'project' };
const FLAG = { '--global': 'global', '--sensitive': 'sensitive', '--due': 'due', '--all': 'all' };
const FORMS = {
  add: ['--at', '--in', '--note', '--project', '--global', '--sensitive'],
  list: ['--due', '--all', '--project'],
  show: [], done: [], cancel: [], snooze: ['--at', '--in'], reopen: [],
};

// Words somebody tries as a command. As a title they need `add`, so that a guess
// does not leave a reminder called "delete" behind.
const GUESSES = ['help', 'ls', 'rm', 'remove', 'delete', 'finish', 'complete', 'close', 'edit', 'update', 'move', 'clear', 'status'];

/** @throws {Error} with a message for the person who typed it */
function parseArgs(argv) {
  const known = Object.hasOwn(FORMS, argv[0] || '');
  const args = { command: known ? argv[0] : 'add', words: [] };
  const rest = known ? argv.slice(1) : argv;
  let literal = false; // after `--` everything is a word
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (literal || !a.startsWith('-') || a === '-') { args.words.push(a); continue; }
    if (a === '--') { literal = true; continue; }
    if (!FORMS[args.command].includes(a)) {
      // Before any title word, it may be the title itself.
      const asTitle = args.command === 'add' && args.words.length === 0 ? ' For a title that starts with -, write: brain remind -- "<title>".' : '';
      throw new Error(`Unknown option ${a} for brain remind${known ? ` ${args.command}` : ''}.${asTitle} ${USAGE}`);
    }
    const key = VALUE[a] || FLAG[a];
    if (args[key] !== undefined) throw new Error(`${a} is given twice`);
    if (FLAG[a]) { args[key] = true; continue; }
    const next = rest[i + 1];
    // A note is free text and may start with dashes; only another option of this command means it was left out.
    const leftOut = next === undefined ||
      (a === '--note' ? next === '--' || Object.hasOwn(VALUE, next) || Object.hasOwn(FLAG, next) : next.startsWith('--'));
    if (leftOut) throw new Error(`${a} needs a value`);
    args[key] = rest[++i];
  }
  const [first, second] = args.words;
  if (!known && GUESSES.includes(first) && (second === undefined || R.USABLE_ID.test(second))) {
    throw new Error(`There is no "brain remind ${first}". For a reminder with this title: brain remind add ${first}. ${USAGE}`);
  }
  if (!known && R.USABLE_ID.test(first)) throw new Error(`${first} is the id of a memory. To see it: brain remind show ${first}`);
  if (args.at !== undefined && args.in !== undefined) throw new Error('Give --at or --in, not both');
  if (args.global && args.project !== undefined) throw new Error('Give --project or --global, not both');
  return args;
}

/** The moment asked for with --at or --in, or null when neither is given. */
function momentOf(args, now, config) {
  if (args.in !== undefined) return R.parseDuration(args.in, { now });
  if (args.at !== undefined) return R.parseWhen(args.at, { now, defaultTime: config.reminders_default_time });
  return null;
}

/** Says so when a day was given without a time and the default time in the settings cannot be read. */
function defaultTimeNote(args, config) {
  const set = config.reminders_default_time;
  if (args.at === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(String(args.at).trim())) return {};
  if (set === undefined || set === null || set === '' || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(set))) return {};
  return { setting_warning: `reminders_default_time in config.json is not a time brain can read (write HH:MM, such as 09:00), so this day starts at ${R.DEFAULT_TIME}` };
}

/**
 * The project as the session hooks name it, which is the name of the current
 * folder, and the name of the repository that folder lies in (null outside one).
 * A reminder keeps both and comes back under either, so one set in a subfolder
 * or in a linked worktree is shown at the root of its repository.
 */
function currentProject() {
  let cwd;
  try { cwd = process.cwd(); } catch { throw new Error('The current folder no longer exists. Give --project <name> or --global'); }
  return { project: path.basename(cwd.replace(/[\\/]+$/, '')) || null, repository: R.repositoryName(cwd) };
}

function view(r, now = new Date()) {
  return {
    id: r.id,
    title: r.title,
    due: r.due,
    due_local: r.due ? R.dueTime(new Date(r.due)) : null,
    project: r.project,
    ...(r.repository ? { repository: r.repository } : {}),
    status: r.status,
    ...(r.status === 'open' ? { is_due: R.isDue(r, now) } : {}),
    ...(r.closed ? { closed: r.closed } : {}),
  };
}

function load() {
  const brainDir = getBrainDir();
  let index;
  try { index = readIndex(); } catch (err) {
    throw new Error(`index.json in the brain folder cannot be read (${err.message}). Bring back a copy with brain restore, or repair the file`);
  }
  if (!index || !index.memories || typeof index.memories !== 'object' || Array.isArray(index.memories)) {
    throw new Error('Brain not initialized. Run `brain init` first.');
  }
  const config = readConfig();
  return { brainDir, index, config, ...R.readReminders(brainDir, { index, config }) };
}

/** The reminder with this full id. @throws {Error} that says why there is none */
function find(state, id) {
  const found = state.reminders.find((r) => r.id === id);
  if (found) return found;
  const entry = Object.hasOwn(state.index.memories, id) ? state.index.memories[id] : null;
  if (entry && !R.isReminder(entry)) throw new Error(`Not a reminder: ${id} is a memory of type ${entry.type}`);
  if (entry) throw new Error(`This reminder is hidden: ${id}. It waits for review (brain verify list), or it was not set by you on a trusted device`);
  const archived = (readArchiveIndex() || {}).memories || {};
  if (Object.hasOwn(archived, id)) throw new Error(`This reminder was forgotten: ${id}`);
  throw new Error(`Reminder not found: ${id}. Give the full id, as brain remind list shows it`);
}

// --- Commands ----------------------------------------------------------------

function add(args, note) {
  if (args.words.length !== 1) throw new Error(args.words.length ? `Put the title in quotes. ${USAGE}` : USAGE);
  const { config } = load(); // before anything is written: is there a brain to write to
  const due = momentOf(args, new Date(), config);
  // A project that was named has that one name; the folder it was named from says nothing about it.
  const here = args.global || args.project !== undefined ? null : currentProject();
  const project = args.global ? '' : here ? here.project || '' : args.project.trim();
  if (args.project !== undefined && !project) throw new Error('--project needs a name. For every project, use --global');
  const { stored: [s] } = storeMemories({
    memories: [{
      type: R.REMINDER_TYPE, title: args.words[0], content: note, origin: 'user',
      ...(due ? { due: due.toISOString() } : {}),
      ...(args.sensitive ? { sensitivity: 'sensitive' } : {}),
      encoding_context: { project, ...(here && here.repository ? { repository: here.repository } : {}) },
    }],
  });
  const state = load();
  return {
    ...view(find(state, s.id)),
    ...defaultTimeNote(args, config),
    ...(s.duplicate ? { duplicate: true } : {}),
    ...(s.lint_flags ? { warnings: s.lint_flags } : {}),
    ...(s.credential_warning ? { credential_warning: s.credential_warning } : {}),
  };
}

function list(args) {
  if (args.words.length) throw new Error(`Unknown word after list: ${args.words[0]}. ${USAGE}`);
  if (args.due && args.all) throw new Error('Give --due or --all, not both');
  const now = new Date();
  const state = load();
  const shown = state.reminders
    .filter((r) => args.all || r.status === 'open')
    .filter((r) => !args.due || R.isDue(r, now))
    .filter((r) => args.project === undefined || R.inProject(r, args.project));
  const open = shown.filter((r) => r.status === 'open').sort(R.byDue);
  const finished = shown.filter((r) => r.status !== 'open').sort((a, b) => String(b.closed).localeCompare(String(a.closed)) || (a.id < b.id ? -1 : 1));
  return {
    reminders: [...open, ...finished].map((r) => view(r, now)),
    total: shown.length,
    ...(state.hidden ? { hidden: state.hidden } : {}),
    ...(state.skipped ? { skipped_files: state.skipped } : {}),
    ...(state.unsigned ? { unsigned_changes_ignored: state.unsigned } : {}),
  };
}

function show(args) {
  if (args.words.length !== 1) throw new Error('Usage: brain remind show <id>');
  const state = load();
  const r = find(state, args.words[0]);
  const file = readMemoryFile(state.brainDir, r.id, r.path);
  return {
    ...view(r),
    created: r.created,
    text: file ? file.body : null,
    changes: r.files.map(({ record }) => ({ event: record.event, at: record.at, ...(record.until ? { until: record.until } : {}), by: R.byOf(record) }))
      .sort((a, b) => a.at.localeCompare(b.at)),
  };
}

/** What `event` still has to add to reach the state asked for, or null when it holds already. */
function changeFor(event, r, due) {
  if (r.status === 'replaced') {
    // Reopening takes the replacement off the reminder, and whatever closed it before. The other memory stays as it is.
    if (event === 'reopen') return { event, withdraws: R.closingFiles(r.files).map((f) => f.name), replaced: true };
    throw new Error(`This reminder was replaced by another memory: ${r.id}. To have it back: brain remind reopen ${r.id}`);
  }
  if (event === 'done') return r.status === 'done' ? null : { event };
  if (event === 'cancel') return r.status === 'open' ? { event } : null;
  if (event === 'reopen') return r.status === 'open' ? null : { event, withdraws: R.closingFiles(r.files).map((f) => f.name) };
  if (r.status !== 'open') throw new Error(`This reminder is ${r.status}: ${r.id}. Reopen it first: brain remind reopen ${r.id}`);
  const until = due.toISOString();
  if (until === r.due) return null;
  const snoozes = r.files.filter((f) => f.record.event === 'snooze').map((f) => f.record.at).sort();
  return { event, until, after: snoozes.pop() };
}

/** done, cancel, snooze and reopen. Every id is checked before anything is written. */
function change(args) {
  const event = args.command;
  const ids = [...new Set(args.words)];
  if (!ids.length || (event !== 'done' && ids.length > 1)) {
    throw new Error(`Usage: brain remind ${event} <id>${event === 'done' ? ' [<id>...]' : event === 'snooze' ? ' --at <date> | --in <30m|4h|3d|2w>' : ''}`);
  }
  const config = readConfig();
  const due = momentOf(args, new Date(), config);
  if (event === 'snooze' && !due) throw new Error('Until when? Give --at <date> or --in <30m|4h|3d|2w>');
  const brainDir = getBrainDir();
  const results = withBrainLock(brainDir, () => {
    const before = load();
    const plans = ids.map((id) => ({ id, plan: changeFor(event, find(before, id), due) }));
    for (const { id, plan } of plans) {
      if (!plan) continue;
      const { replaced, ...state } = plan;
      const by = replaced ? clearSupersessionOf(brainDir, before.index, id) : null;
      if (replaced) writeIndex(before.index);
      R.addState(brainDir, id, { ...state, config: before.config });
      // The id and the agent only: never the title or the note.
      appendAudit(brainDir, { event: `remind_${event}`, id, agent: detectAgent(), ...(by ? { was_replaced_by: by } : {}) });
    }
    const after = load();
    return plans.map(({ id, plan }) => ({ ...view(find(after, id)), changed: Boolean(plan) }));
  });
  return event === 'done' ? { reminders: results } : { ...results[0], ...defaultTimeNote(args, config) };
}

async function readStdin() {
  if (process.stdin.isTTY) throw new Error('--note - reads the note from stdin, and nothing is piped in');
  let text = '';
  process.stdin.setEncoding('utf-8');
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.length > R.LIMITS.note * 10) throw new Error(`The note is too long, the most is ${R.LIMITS.note} characters`);
  }
  return text;
}

async function run(argv) {
  const args = parseArgs(argv);
  switch (args.command) {
    case 'add': return add(args, args.note === '-' ? await readStdin() : args.note || '');
    case 'list': return list(args);
    case 'show': return show(args);
    default: return change(args);
  }
}

async function main(argv) {
  try {
    console.log(R.toPrintable(await run(argv || process.argv.slice(2)), 2));
  } catch (err) {
    console.error(R.toPrintable(err.payload || { error: err.message }));
    process.exit(1);
  }
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { main, run, parseArgs };
