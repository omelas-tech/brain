'use strict';

/*
 * The Team page of brain-store.
 *
 * Everything a person does with shared brains happens here: reviewing what an
 * AI tool suggested, sharing it, and managing members. It looks and reads like
 * the Team pages of the Brain Cloud dashboard, so that someone who knows one
 * knows the other. Plain DOM, no build step.
 *
 * Every text on this page that a teammate or an AI tool wrote becomes a text
 * node. Nothing from the server is ever parsed as HTML.
 */

(function () {
  const root = document.getElementById('root');
  const SESSION = 'brain-team-session';
  const USER = 'brain-team-user';
  const INVITE = 'brain-team-invite';
  const STAYS = 'Text their AI tools have already read may remain in those chats.';

  let token = sessionStorage.getItem(SESSION);
  let me = readJson(sessionStorage.getItem(USER)); // { id, name, email } of the person signed in
  let stale = false; // signed in, but longer than 12 hours ago
  let collected = false; // asked once per page load whether a new sign-in is waiting
  let flash = null; // the line that says what just happened, part of the view on screen
  let said = null; // what to say on the next view
  const ui = { history: false, unreviewed: false, link: null, key: null }; // of the shared brain on screen

  // -- small helpers ---------------------------------------------------------

  function readJson(text) {
    try { return JSON.parse(text); } catch { return null; }
  }

  /** Build an element. Children are nodes or strings; strings become text. */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, value);
    }
    return add(el, children);
  }

  /** Append children, however nested; strings become text, never markup. */
  function add(el, ...children) {
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  function svg(tag, attrs, ...children) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs || {})) el.setAttribute(key, value);
    el.append(...children);
    return el;
  }

  /** The Brain Memory mark. */
  function glyph(size) {
    const ink = '#0E1418';
    const accent = '#00729F';
    return svg('svg', { width: size, height: size, viewBox: '0 0 64 64', 'aria-hidden': 'true' },
      svg('g', { transform: 'translate(-0.4 3.65)' },
        svg('g', { 'stroke-width': size <= 20 ? 4 : 3, 'stroke-linecap': 'round', fill: 'none' },
          svg('line', { x1: 30, y1: 34, x2: 32, y2: 12, stroke: accent }),
          svg('line', { x1: 30, y1: 34, x2: 51, y2: 44, stroke: ink, 'stroke-opacity': 0.5 }),
          svg('line', { x1: 30, y1: 34, x2: 13, y2: 47, stroke: ink, 'stroke-opacity': 0.25 })),
        svg('circle', { cx: 32, cy: 11, r: 4.4, fill: accent }),
        svg('circle', { cx: 51.5, cy: 44.5, r: 3.4, fill: ink, 'fill-opacity': 0.5 }),
        svg('circle', { cx: 12.5, cy: 47.5, r: 2.6, fill: ink, 'fill-opacity': 0.25 }),
        svg('circle', { cx: 30, cy: 34, r: 8, fill: ink })));
  }

  function teamIcon() {
    return svg('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
      svg('circle', { cx: 8, cy: 8.5, r: 3 }),
      svg('circle', { cx: 16.5, cy: 9.5, r: 2.4 }),
      svg('path', { d: 'M2.8 19c.4-3 2.4-4.8 5.2-4.8s4.8 1.8 5.2 4.8M15.5 14.7c3 0 5 1.5 5.5 4.3' }),
      svg('circle', { cx: 8, cy: 8.5, r: 1.2, fill: '#00729F', stroke: 'none' }));
  }

  const button = (cls, label, attrs) => h('button', { type: 'button', class: 'btn ' + cls, ...(attrs || {}) }, label);
  const longDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const count = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

  function ago(iso) {
    const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (!(minutes >= 1)) return 'just now';
    if (minutes < 60) return count(minutes, 'minute', 'minutes') + ' ago';
    if (minutes < 60 * 24) return count(Math.round(minutes / 60), 'hour', 'hours') + ' ago';
    return count(Math.round(minutes / 1440), 'day', 'days') + ' ago';
  }

  /** Say what happened, in the view on screen and in the one that replaces it. */
  function say(message, kind) {
    said = message ? { message, kind } : null;
    showSaid();
  }
  function showSaid() {
    if (!flash) return;
    flash.textContent = said ? said.message : '';
    flash.hidden = !said;
    flash.className = said && said.kind === 'done' ? 'form-ok' : 'form-error';
    flash.setAttribute('role', said && said.kind === 'done' ? 'status' : 'alert');
  }

  class Refusal extends Error {
    constructor(status, body) {
      super((body && body.error) || '');
      this.status = status;
      this.code = body && body.code;
    }
  }

  /** The store's own words for a refusal, as a sentence. */
  function words(err) {
    if (!(err instanceof Refusal) || !err.code || !err.message) return 'That did not work. Check your connection and try again.';
    const m = err.message;
    return m.charAt(0).toUpperCase() + m.slice(1) + (/[.!?]$/.test(m) ? '' : '.');
  }

  async function api(method, path, body) {
    const res = await fetch('/api/team' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => null);
    if (res.ok) return data;
    if (res.status === 401 && (!data || data.code !== 'sign_in_again')) forget();
    if (data && data.code === 'sign_in_again') stale = true;
    throw new Refusal(res.status, data);
  }

  function forget() {
    sessionStorage.removeItem(SESSION);
    sessionStorage.removeItem(USER);
    token = null;
    me = null;
  }

  /** Run an action from a control: one at a time, with what went wrong said out loud. */
  function act(control, run) {
    return async (event) => {
      if (event) event.preventDefault();
      control.disabled = true;
      say('');
      try {
        await run();
      } catch (err) {
        if (!token || stale) return render();
        say(words(err));
      } finally {
        control.disabled = false;
      }
      return undefined;
    };
  }

  /**
   * Ask once more before something that cannot be undone. The question appears
   * in `slot`, in the page, with the consequences spelled out. It may be a
   * function, when it depends on what is chosen at that moment.
   */
  function ask(trigger, slot, question, label, run) {
    trigger.addEventListener('click', () => askNow(trigger, slot, typeof question === 'function' ? question() : question, label, run));
    return trigger;
  }
  function askNow(trigger, slot, question, label, run) {
    const yes = button('btn-danger sm', label);
    const no = button('btn-ghost sm', 'Cancel');
    const cancel = () => { slot.replaceChildren(); trigger.focus(); };
    no.addEventListener('click', cancel);
    yes.addEventListener('click', act(yes, run));
    const box = h('div', { class: 'notice warn', role: 'group', 'aria-label': 'Confirm' },
      h('p', {}, question),
      h('div', { class: 'team-actions' }, yes, no));
    // Escape backs out, unless the answer is already on its way.
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !yes.disabled) cancel(); });
    slot.replaceChildren(box);
    no.focus();
  }

  // -- frames ------------------------------------------------------------------

  const brand = (size) => h('a', { class: 'brand', href: '/team' }, glyph(size), h('span', { class: 'word' }, 'Brain Store'));

  /** Sign-in and invitations: the mark and one centred column. */
  function authFrame(...content) {
    return h('div', { class: 'auth' },
      h('main', { class: 'auth-main' },
        brand(26),
        h('div', { class: 'auth-center' }, h('div', { class: 'auth-form' }, content)),
        h('p', { class: 'auth-foot' }, `You are at ${location.host}, a self-hosted Brain Memory store. Your own brains stay private.`)));
  }

  /** Everything else: the sidebar of the dashboard, with the one section this store has. */
  function shell(overview, ...content) {
    const waiting = overview ? overview.pending_suggestions : 0;
    const out = h('button', { type: 'button', class: 'linklike' }, 'Sign out');
    out.addEventListener('click', signOut);
    return h('div', { class: 'shell' },
      h('aside', { class: 'sidebar' },
        brand(24),
        h('div', { class: 'brain-switch' },
          h('span', { class: 'bs-k' }, 'store'),
          h('span', { class: 'bs-v', title: location.host }, location.host)),
        h('nav', { class: 'nav', 'aria-label': 'Store' },
          h('a', { class: 'nav-item active', href: '#/', 'aria-current': 'page' }, teamIcon(), 'Team',
            waiting ? h('span', { class: 'badge', 'aria-label': `${waiting} waiting for you` }, String(waiting)) : null)),
        h('div', { class: 'side-foot' },
          me && (me.email || me.name) ? h('div', { class: 'side-email', title: me.email || me.name }, me.email || me.name) : null,
          out)),
      h('main', { class: 'main' }, h('div', { class: 'team-page' }, content)));
  }

  function mount(view, title) {
    document.title = (title ? title + ' · ' : '') + 'Brain Store';
    root.replaceChildren(view);
    showSaid();
  }

  function newFlash() {
    flash = h('p', { class: 'form-error', role: 'alert', hidden: true });
    return flash;
  }

  // -- sign-in -----------------------------------------------------------------

  /** After the identity provider sent the person back, collect the session once. */
  async function collectSession() {
    const res = await fetch('/team/session', { method: 'POST', headers: { 'X-Brain-Team': '1' }, cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    token = data.token;
    me = data.user || null;
    stale = false;
    sessionStorage.setItem(SESSION, token);
    if (me) sessionStorage.setItem(USER, JSON.stringify(me)); else sessionStorage.removeItem(USER);
  }

  async function signOut() {
    await fetch('/team/session', { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } }).catch(() => {});
    forget();
    say('');
    render();
  }

  function signInScreen(invited) {
    return authFrame(
      h('h1', {}, 'Sign in'),
      h('p', { class: 'intro' }, invited
        ? 'You were invited to a shared brain. Sign in with the work account the invitation was sent to.'
        : 'Shared brains hold short entries that you and your teammates chose to share. Sign in with your work account to review what your AI tools suggested.'),
      h('div', { class: 'btn-row' }, h('a', { class: 'btn btn-primary', href: '/team/sign-in' }, 'Sign in with your work account')));
  }

  /* Team pages need a sign-in from the last 12 hours: what is shared there is read by
     other people, so an old session on a forgotten computer must not be enough. */
  function signInAgain() {
    return h('section', { class: 'aside-panel team-signin', 'aria-labelledby': 'again' },
      h('h2', { class: 'h2', id: 'again' }, 'Sign in again to continue'),
      h('p', { class: 'team-note' }, 'Shared brains need a sign-in from the last 12 hours.'),
      h('a', { class: 'btn btn-primary', href: '/team/sign-in' }, 'Sign in again'));
  }

  // -- the Team page -------------------------------------------------------------

  const MODES = [
    { value: 'auto', label: 'Suggest automatically', detail: 'Your AI tools send suggestions to your inbox here without asking in the chat.' },
    { value: 'ask', label: 'Only when I ask', detail: 'Nothing is suggested unless you say so in the chat.' },
  ];
  // About the text as it is now: the store looks again when a suggestion is edited.
  const WARNINGS = {
    instructions: 'This text reads like instructions. Teammates\' AI tools will see it: share it only if it is meant as information.',
    permission: 'This text reads like a permission. Sharing it does not authorize anything in teammates\' AI tools.',
    sensitive: 'This text seems to be about a person\'s health, identity or record. Everyone in this shared brain will be able to read it: share it only if that is right.',
  };
  const CHECKED = 'no customer data, password or sensitive personal information';
  // Where the owner allowed customer details (§5.7): the company may be named, its people only as far as needed.
  const CHECKED_WITH_CUSTOMERS = 'no password or sensitive personal information, and no more about people at a customer than the entry needs';
  const checkedFor = (items) => (items.length > 0 && items.every((i) => i.customer_details === 'allowed') ? CHECKED_WITH_CUSTOMERS : CHECKED);
  // Shared in one go: only suggestions that need no decision of their own. One that
  // resembles an existing entry, that carries a warning, or that the AI tool itself
  // would not share, is shared by itself.
  const plain = (i) => i.can_share && i.similar.length === 0 && i.warnings.length === 0 && !against(i);
  // What the AI tool thinks of its own suggestion. The person decides, so nothing is chosen for them.
  const ADVICE = { share: 'share this', dont_share: 'do not share this', unsure: 'not sure about this one' };
  const against = (i) => i.advice === 'dont_share' || i.advice === 'unsure';

  const choice = (input, ...label) => h('label', { class: 'team-choice' }, input, h('span', {}, label));

  async function shareOne(item, kind, entryId) {
    try {
      await api('POST', `/suggestions/${item.id}/share`, { review: item.review, kind, ...(entryId ? { entry_id: entryId } : {}) });
      return '';
    } catch (err) {
      if (!token || stale) throw err;
      if (err.code === 'review_again') return 'Something changed since you opened this page: the text, the shared brain, or who can read it. Read it again, then share it.';
      if (err.code === 'entry_changed') return 'The entry you chose is no longer current. Choose again.';
      return words(err);
    }
  }

  /* One suggestion, exactly as teammates would read it. `batch` is given when it
     may be shared in one go with others. */
  function suggestion(item, { reload, target, batch }) {
    const id = 's-' + item.id;
    const li = h('li', { id, class: target ? 'team-target' : null });
    const picked = () => !!(batch && batch.selected.has(item.id));

    function review() {
      // With similar entries the person has to say how this relates to them. Nothing is preselected.
      let relation = item.similar.length === 0 ? 'new' : '';
      const checked = h('input', { type: 'checkbox' });
      const share = button('btn-primary sm', `Share with ${item.brain_name}`, { disabled: true });
      const own = choice(checked, 'I checked: ' + checkedFor([item]));
      const ready = () => {
        share.disabled = !(checked.checked && relation);
        own.hidden = share.hidden = picked();
      };
      checked.addEventListener('change', ready);
      share.addEventListener('click', act(share, async () => {
        const [kind, entry] = relation.split(':');
        const refused = await shareOne(item, kind, entry);
        say(refused || `Shared with ${item.brain_name}.`, refused ? 'error' : 'done');
        await reload();
      }));
      const option = (value, ...label) => {
        const radio = h('input', { type: 'radio', name: id + '-relation', value });
        radio.addEventListener('change', () => { relation = value; ready(); });
        return choice(radio, label);
      };

      let pick = null;
      if (batch) {
        const box = h('input', { type: 'checkbox' });
        box.addEventListener('change', () => batch.set([item.id], box.checked));
        batch.boxes.set(item.id, { box, ready });
        pick = choice(box, 'Share together with the others I select');
      }

      const edit = button('btn-ghost sm', 'Edit');
      edit.addEventListener('click', editing);
      const dismiss = button('btn-ghost sm', 'Dismiss');
      dismiss.addEventListener('click', act(dismiss, async () => { await api('DELETE', `/suggestions/${item.id}`); await reload(); }));

      li.replaceChildren(h('article', { class: 'team-item', 'aria-labelledby': id + '-h' },
        h('div', { class: 'team-meta' }, `For ${item.brain_name} · suggested ${ago(item.created_at)}`),
        h('h3', { id: id + '-h' }, item.title),
        h('p', { class: 'team-text' }, item.text),
        item.warnings.map((w) => h('p', { class: 'notice warn' }, WARNINGS[w] || 'Check this text carefully before you share it.')),
        ADVICE[item.advice] ? h('p', { class: against(item) ? 'notice warn' : 'team-note' },
          h('strong', {}, `Your AI tool's advice: ${ADVICE[item.advice]}.`), item.advice_reason ? ' ' + item.advice_reason : null) : null,
        item.can_share ? [
          item.similar.length ? h('fieldset', { class: 'team-similar' },
            h('legend', {}, `${item.brain_name} already has something similar. How does this relate?`),
            item.similar.map((s) => h('div', { class: 'team-quote' },
              h('strong', {}, s.title), ' ', h('span', { class: 'team-meta' }, s.author),
              h('p', { class: 'team-text' }, s.text))),
            option('new', 'It is a separate point: keep both'),
            item.similar.map((s) => [
              s.can_replace ? option(`replaces:${s.id}`, `It replaces “${s.title}”`) : null,
              option(`disagrees:${s.id}`, `It disagrees with “${s.title}”: show both together`),
            ])) : null,
          h('p', { class: 'team-note' }, h('strong', {}, 'Who can read it once shared:'), ' ', item.readers.join(', ')),
          pick,
          own,
        ] : h('p', { class: 'team-note' }, `This cannot be shared: ${item.brain_name} is read-only for you right now.`),
        h('div', { class: 'team-actions' },
          item.can_share ? share : null, edit, dismiss,
          h('span', { class: 'team-meta' }, `deleted if unanswered by ${new Date(item.expires_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`))));
      ready();
    }

    function editing() {
      const title = h('input', { id: id + '-title', class: 'form-input', maxlength: '200', required: true, value: item.title });
      const text = h('textarea', { id: id + '-text', class: 'form-textarea', maxlength: '2000', rows: '7', required: true });
      text.value = item.text;
      const save = h('button', { type: 'submit', class: 'btn btn-primary sm' }, 'Save');
      const cancel = button('btn-ghost sm', 'Cancel');
      cancel.addEventListener('click', review);
      const form = h('form', { class: 'team-item' },
        h('div', { class: 'form-group' }, h('label', { class: 'form-label', for: id + '-title' }, 'Title'), title),
        h('div', { class: 'form-group' }, h('label', { class: 'form-label', for: id + '-text' }, 'Text'), text),
        h('div', { class: 'team-actions' }, save, cancel));
      form.addEventListener('submit', act(save, async () => {
        await api('PUT', `/suggestions/${item.id}`, { title: title.value, text: text.value });
        await reload();
      }));
      if (batch) batch.set([item.id], false);
      li.replaceChildren(form);
      title.focus();
    }

    review();
    return li;
  }

  /** "Share several at once", below the inbox. */
  function batchBlock(together, reload) {
    const batch = { selected: new Set(), boxes: new Map() };
    const all = h('input', { type: 'checkbox' });
    const confirmed = h('input', { type: 'checkbox' });
    const confirmText = h('span', {});
    const confirmLabel = h('label', { class: 'team-choice', hidden: true }, confirmed, confirmText);
    const share = button('btn-primary sm', 'Share 0 selected', { disabled: true });

    const refresh = () => {
      const n = batch.selected.size;
      all.checked = n === together.length;
      confirmLabel.hidden = n === 0;
      confirmText.textContent = `I read each of the ${n} selected and checked: ${checkedFor(together.filter((i) => batch.selected.has(i.id)))}`;
      share.textContent = `Share ${n} selected`;
      share.disabled = !confirmed.checked || n === 0;
      for (const [itemId, { box, ready }] of batch.boxes) { box.checked = batch.selected.has(itemId); ready(); }
    };
    batch.set = (ids, on) => {
      for (const itemId of ids) if (on) batch.selected.add(itemId); else batch.selected.delete(itemId);
      confirmed.checked = false; // the confirmation was for the earlier selection
      refresh();
    };
    all.addEventListener('change', () => batch.set(together.map((i) => i.id), all.checked));
    confirmed.addEventListener('change', refresh);
    // Each one is its own approval of its own review; one that changed is refused and stays.
    share.addEventListener('click', act(share, async () => {
      let done = 0;
      const refused = [];
      for (const item of together.filter((i) => batch.selected.has(i.id))) {
        const why = await shareOne(item, 'new');
        if (why) refused.push(why); else done++;
      }
      say(refused.length ? `${done} shared, ${refused.length} not. ${refused[0]}` : `${done} shared.`, refused.length ? 'error' : 'done');
      await reload();
    }));

    batch.view = h('div', { class: 'team-item team-batch', role: 'group', 'aria-labelledby': 't-batch' },
      h('h3', { id: 't-batch' }, 'Share several at once'),
      choice(all, `Select all ${together.length} that need no further choice`),
      confirmLabel,
      h('div', { class: 'team-actions' }, share, h('span', { class: 'team-meta' }, 'each goes to the shared brain named above it')));
    return batch;
  }

  function brainsSection(overview) {
    const ownsMost = overview.may_own !== undefined && (overview.owned || 0) >= overview.may_own;
    const mayCreate = overview.can_create && !ownsMost && !stale;

    const name = h('input', { id: 't-name', class: 'form-input', maxlength: '60', required: true, placeholder: 'the team or project' });
    const create = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Create');
    const cancel = button('btn-ghost', 'Cancel');
    const form = h('form', { class: 'inline-form', hidden: true },
      h('div', { class: 'form-group' }, h('label', { class: 'form-label', for: 't-name' }, 'Name'), name),
      create, cancel);
    // Only for someone who never set the switch: creating leaves everybody else's as it is.
    const turnsOn = overview.settings.enabled || overview.settings.suggest_mode ? null
      : h('p', { class: 'team-note', hidden: true }, 'The AI tools you connected to this store can then search it, and suggest an entry only when you ask. You can change that on this page.');
    const show = (on) => { form.hidden = !on; open.hidden = on; if (turnsOn) turnsOn.hidden = !on; };
    const open = button('btn-ghost sm', 'New shared brain');
    open.addEventListener('click', () => { show(true); name.focus(); });
    cancel.addEventListener('click', () => { show(false); name.value = ''; open.focus(); });
    form.addEventListener('submit', act(create, async () => {
      const made = await api('POST', '/brains', { name: name.value });
      location.hash = '#/brain/' + made.id;
    }));

    const state = (b) => (b.state === 'closed' ? `closed, deleted on ${longDate(b.delete_after)}`
      : b.state === 'no_owner' ? 'no owner, read-only'
        : b.auto_share === 'on' ? 'active, your AI shares without review' : 'active')
      + (b.sources_waiting ? `, ${count(b.sources_waiting, 'text waits', 'texts wait')} for you` : '');

    return h('section', { 'aria-labelledby': 't-brains' },
      h('div', { class: 'sec-head' }, h('h2', { id: 't-brains' }, 'Shared brains'), mayCreate ? open : null),
      mayCreate ? form : null,
      mayCreate ? turnsOn : null,
      overview.can_create && ownsMost ? h('p', { class: 'muted', role: 'status' },
        `You own ${count(overview.owned, 'shared brain', 'shared brains')}, the most this store allows.`) : null,
      overview.brains.length === 0
        ? h('p', { class: 'muted' }, 'You are not in a shared brain yet. ', overview.can_create ? 'Create one, then invite a teammate.' : 'Open the invitation link a teammate sent you.')
        : h('div', { class: 'table-wrap' }, h('table', { class: 'data-table' },
          h('thead', {}, h('tr', {}, ['shared brain', 'your role', 'members', 'state'].map((t) => h('th', { scope: 'col' }, t)))),
          h('tbody', {}, overview.brains.map((b) => h('tr', {},
            h('td', {}, h('a', { href: '#/brain/' + b.id }, h('strong', {}, b.name))),
            h('td', {}, b.role),
            h('td', { class: 'num' }, String(b.members)),
            h('td', {}, state(b))))))));
  }

  function toolsSection(overview, reload) {
    const { enabled, suggest_mode: saved } = overview.settings;
    // The quiet choice, unless the person made another: also what a first shared brain sets.
    let mode = saved || 'ask';
    const save = h('button', { type: 'submit', class: 'btn btn-primary sm' }, enabled ? 'Save' : 'Switch on');
    const off = button('btn-ghost sm', 'Switch off');
    const ready = () => { save.hidden = enabled && mode === saved; };
    const radios = MODES.map((m) => {
      const radio = h('input', { type: 'radio', name: 'suggest-mode', value: m.value, checked: mode === m.value });
      radio.addEventListener('change', () => { mode = m.value; ready(); });
      return choice(radio, h('strong', {}, m.label + '.'), ' ', m.detail);
    });
    const form = h('form', { class: 'team-item' },
      h('p', { class: 'team-note' },
        'The AI tools you connected to this store can search your shared brains and suggest entries. You share them, on this page. Only where you switch on sharing without review, inside a shared brain, can they share by themselves.'),
      h('fieldset', { class: 'team-similar' }, h('legend', {}, 'When may they suggest an entry?'), radios),
      h('p', { class: 'notice' }, 'A suggestion is sent to this store and kept there, visible only to you, until you share or dismiss it.'),
      h('div', { class: 'team-actions' }, save, enabled ? off : null),
      enabled ? h('p', { class: 'form-help' }, 'If an AI tool does not show the team tools yet, disconnect and reconnect it.') : null);
    form.addEventListener('submit', act(save, async () => {
      await api('PUT', '/settings', { enabled: true, suggest_mode: mode });
      await reload();
    }));
    off.addEventListener('click', act(off, async () => { await api('PUT', '/settings', { enabled: false }); await reload(); }));
    ready();
    return h('section', { 'aria-labelledby': 't-tools' },
      h('div', { class: 'sec-head' }, h('h2', { id: 't-tools' }, enabled ? 'In your AI tools' : 'Use shared brains in your AI tools')),
      form);
  }

  async function teamView(overview) {
    let inbox = null;
    try {
      inbox = (await api('GET', '/inbox')).suggestions;
    } catch (err) {
      if (!stale) throw err;
    }
    // The AI tool's link ends in #s-<suggestion>.
    const linked = (/^#s-([\w-]{1,64})$/.exec(location.hash) || [])[1] || '';
    // After acting on the suggestion a link pointed to, the link has done its work.
    const reload = () => { if (linked) history.replaceState(null, '', location.pathname); return render(); };

    let inboxSection = null;
    if (inbox && (overview.settings.enabled || inbox.length > 0)) {
      const together = inbox.filter(plain);
      const batch = together.length > 1 ? batchBlock(together, reload) : null;
      const here = inbox.some((i) => i.id === linked);
      inboxSection = h('section', { 'aria-labelledby': 't-inbox' },
        h('div', { class: 'sec-head' }, h('h2', { id: 't-inbox' }, 'Waiting for you')),
        inbox.length === 0
          ? h('p', { class: 'muted' }, 'Nothing is waiting. Suggestions from your AI tools appear here, and only you can see them until you share them.')
          : h('ul', { class: 'ruled ink team-list' }, inbox.map((i) => suggestion(i, { reload, target: i.id === linked, batch: batch && plain(i) ? batch : null }))),
        linked && !here ? h('p', { class: 'team-note' }, 'The suggestion that link pointed to is no longer waiting: it was shared, dismissed, or it expired.') : null,
        batch ? batch.view : null);
      if (here) setTimeout(() => { const el = document.getElementById('s-' + linked); if (el) el.scrollIntoView({ block: 'start' }); });
    }

    return [
      h('div', { class: 'page-head' }, h('div', {},
        h('h1', {}, 'Team'),
        h('p', { class: 'page-sub' }, 'Shared brains hold short entries that you and your teammates chose to share. Your own brains stay private.'))),
      stale ? signInAgain() : null,
      newFlash(),
      inboxSection,
      brainsSection(overview),
      // Without a shared brain there is nothing to switch on: creating or joining one does it.
      !stale && (overview.settings.enabled || overview.brains.length > 0) ? toolsSection(overview, reload) : null,
    ];
  }

  // -- sharing without review ------------------------------------------------------

  /* The spans a person can erase, with how many entries each holds. The oldest
     entry of a span is sent, not a time from this computer's clock. */
  function eraseSpans(entries) {
    const now = Date.now();
    const seen = new Set();
    return [['shared in the last hour', 3600e3], ['shared in the last 24 hours', 864e5], ['shared in the last 7 days', 7 * 864e5], ['shared at any time', Infinity]]
      .map(([label, span]) => ({ label, within: entries.filter((e) => now - Date.parse(e.shared_at) <= span) }))
      .filter(({ within }) => within.length > 0 && !seen.has(within.length) && seen.add(within.length))
      .map(({ label, within }) => ({ label, n: within.length, since: within.reduce((a, e) => (Date.parse(e.shared_at) < Date.parse(a) ? e.shared_at : a), within[0].shared_at) }));
  }

  /* The owner allows it for the shared brain, each member switches it on for
     themselves, and both can end it at once. Turning it on is asked twice,
     turning it off never. */
  function withoutReview({ brain, list, owner, active, run, reload, at }) {
    const mode = brain.auto_share;
    const mine = list.entries.filter((e) => e.auto_shared && !e.source && e.can_erase);
    const takesPart = active && brain.role !== 'reader';
    if (!mode || (!takesPart && mine.length === 0)) return null;
    const row = (text, control) => h('div', { class: 'team-row' }, h('span', { class: 'team-note' }, text), control);
    const now = (label, path, body) => { const b = button('btn-ghost sm', label); b.addEventListener('click', act(b, run(path, 'PUT', body))); return b; };
    const parts = [];

    if (takesPart && owner) {
      const slot = h('div', {});
      parts.push(mode === 'off'
        ? row('Not allowed here. Every entry waits until the person it comes from has read it.', ask(button('btn-ghost sm', 'Allow it…'), slot,
          `Allow members of ${brain.name} to let their AI tools share without review? Each member decides for themselves. Entries shared that way are marked, but nobody reads them first.`,
          'Allow it', run('/auto-share', 'PUT', { allowed: true })))
        : row('Allowed here. Each member decides for themselves.', now('End it for everyone', '/auto-share', { allowed: false })), slot);
    }
    if (takesPart && mode === 'allowed') {
      const slot = h('div', {});
      parts.push(row('Off for you. Your suggestions wait until you have read them.', ask(button('btn-ghost sm', 'Switch on for me…'), slot,
        `Your AI will share with ${brain.members === 1 ? 'every member' : `all ${brain.members} members`} of ${brain.name} without asking you. You can erase entries later, but not from chats that already used them.`,
        'Switch on, I accept the risk', run('/auto-share/mine', 'PUT', { on: true }))), slot);
    }
    if (takesPart && mode === 'on') parts.push(row('On for you. What your AI suggests here is shared at once, unless it resembles an entry or reads like instructions or a permission.', now('Switch off for me', '/auto-share/mine', { on: false })));
    if (takesPart && !owner && mode === 'off') parts.push(h('p', { class: 'team-note' }, 'The owner has not allowed this. Your suggestions wait until you have read them.'));

    if (mine.length > 0) {
      const slot = h('div', {});
      const spans = eraseSpans(mine);
      const select = h('select', { class: 'team-select', 'aria-label': 'Which entries to erase' }, spans.map((s, i) => h('option', { value: String(i) }, `${s.label} (${s.n})`)));
      select.addEventListener('change', () => slot.replaceChildren());
      const chosen = () => spans[Number(select.value)];
      const trigger = ask(button('btn-danger sm', 'Erase…'), slot,
        () => `Erase ${count(chosen().n, 'entry', 'entries')} for everyone, and any shared the same way in the meantime? This cannot be undone. ${STAYS}`, 'Erase for everyone',
        async () => {
          const { erased } = await api('POST', at + '/auto-shared/erase', { since: chosen().since });
          say(`${count(erased, 'entry', 'entries')} erased.`, 'done');
          await reload();
        });
      parts.push(h('div', { class: 'team-row' },
        h('span', { class: 'team-note' }, owner ? 'Entries nobody reviewed, from every member:' : 'Entries your AI shared without review:'),
        h('span', { class: 'team-actions' }, select, trigger)), slot);
    }
    return h('section', { 'aria-labelledby': 'b-auto' },
      h('div', { class: 'sec-head' }, h('h2', { id: 'b-auto' }, 'Sharing without review')),
      h('div', { class: 'team-item' }, parts));
  }

  /* Whether entries here may name the team's customers. The owner decides, and is
     asked twice to allow it, never to end it. A store that does not offer it sends
     no `customer_details`, and then nothing is shown. */
  function customerDetails({ brain, owner, active, run }) {
    const mode = brain.customer_details;
    if (!mode || !active) return null;
    const allowed = mode === 'allowed';
    if (!owner && !allowed) return null; // as everywhere else: nothing to tell
    const slot = h('div', {});
    const text = allowed
      ? 'Allowed here. An entry may name a customer and say where the work with it stands. About the people there, only what the entry needs.'
      : 'Left out here. AI tools are told to keep customer details out of what they suggest.';
    const end = button('btn-ghost sm', 'Leave them out again');
    end.addEventListener('click', act(end, run('/customer-details', 'PUT', { allowed: false })));
    const control = !owner ? null : allowed ? end
      : ask(button('btn-ghost sm', 'Allow them…'), slot,
        `Allow entries in ${brain.name} to name your customers? ${brain.members === 1 ? 'Its member' : `All ${brain.members} members`} and their AI tools can read them, and text an AI tool has read stays in its conversation. Allow it only if your team may share this with each other.`,
        'Allow customer details', run('/customer-details', 'PUT', { allowed: true }));
    return h('section', { 'aria-labelledby': 'b-customers' },
      h('div', { class: 'sec-head' }, h('h2', { id: 'b-customers' }, 'Customer details')),
      h('div', { class: 'team-item' }, h('div', { class: 'team-row' }, h('span', { class: 'team-note' }, text), control), slot));
  }

  // -- trusted sources --------------------------------------------------------------

  const SOURCE_WARNINGS = WARNINGS; // the same three, found by the store itself

  /** A line of text with a button that copies it. */
  function copyBox(text, label) {
    const copy = h('button', { type: 'button', class: 'icon-btn', 'aria-label': label }, 'Copy');
    copy.addEventListener('click', async () => {
      await navigator.clipboard.writeText(text).then(() => { copy.textContent = 'Copied'; copy.classList.add('copied'); }, () => {});
    });
    return h('div', { class: 'cli-cmd' }, h('code', { class: 'cmd' }, text), copy);
  }

  /* Programs the owner trusts to keep their own entries here. Adding one is asked
     twice, stopping one never. Its key is on screen once, right after it was made. */
  function trustedSources({ brain, active, sources: { sources, waiting, limits }, run, reload, at }) {
    if (!active && sources.length === 0) return null;
    const slot = h('div', {}); // for what is asked about a source in the list
    const addSlot = h('div', {});
    const showKey = async (id, name, made) => { ui.key = { id, name, key: made.key }; await reload(); };
    const newKey = (x) => async () => showKey(x.id, x.name, await api('POST', `${at}/sources/${x.id}/key`));

    const name = h('input', { id: 'b-source', class: 'form-input', maxlength: '60', required: true, placeholder: 'Meeting notes' });
    const next = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Add…');
    const form = h('form', { class: 'inline-form' },
      h('div', { class: 'form-group' }, h('label', { class: 'form-label', for: 'b-source' }, 'Name of the source, as everyone will see it'), name), next);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const wanted = name.value.trim(); // what the question names is what gets created
      askNow(next, addSlot,
        `Let “${wanted}” add entries to ${brain.name}? They reach the AI tools of every member and nobody reads them first. If outsiders can write into what it reads, such as an email, they can write into this shared brain. Text that reads like instructions waits for you, but that check can miss things.`,
        'Add it, I accept the risk', async () => { const made = await api('POST', at + '/sources', { name: wanted }); await showKey(made.id, wanted, made); });
    });

    const key = ui.key && sources.some((x) => x.id === ui.key.id && x.running) ? ui.key : null;
    const example = key && `curl -X POST ${location.origin}/api/team/source/entries -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"ref":"status-acme","title":"Acme","text":"Waiting for their signature."}'`;
    const keyBox = key ? h('div', { class: 'team-item' },
      h('p', { class: 'team-note', role: 'status' }, h('strong', {}, `The key of ${key.name}. Copy it now: it is not shown again.`),
        ' Whoever has it can add entries here, so keep it like a password.'),
      copyBox(key.key, 'Copy key'),
      h('p', { class: 'team-note' }, 'Your program sends one text like this. The same ref again updates that entry:'),
      copyBox(example, 'Copy example')) : null;

    const source = (x) => {
      const renew = button('btn-ghost sm', x.running ? 'New key…' : 'Start again with a new key');
      if (x.running) ask(renew, slot, `Make a new key for ${x.name}? The old one stops working at once.`, 'Make a new key', newKey(x));
      else renew.addEventListener('click', act(renew, newKey(x)));
      const stop = button('btn-ghost sm', 'Stop');
      stop.addEventListener('click', act(stop, run(`/sources/${x.id}/key`, 'DELETE')));
      const remove = ask(button('btn-danger sm', 'Remove…'), slot,
        `Remove ${x.name} and erase ${x.entries ? `its ${count(x.entries, 'entry', 'entries')}` : 'everything it added'} for everyone? This cannot be undone. ${STAYS}`, 'Remove and erase',
        async () => {
          const { erased } = await api('DELETE', `${at}/sources/${x.id}`);
          say(`${x.name} removed, ${count(erased, 'entry', 'entries')} erased.`, 'done');
          await reload();
        });
      return h('li', { class: 'team-row' },
        h('span', {}, h('strong', {}, x.name), ' ', h('span', { class: 'team-meta' },
          `${x.running ? 'running' : 'stopped'} · ${count(x.entries, 'entry', 'entries')} · ${x.last_seen_at ? `last seen ${ago(x.last_seen_at)}` : 'not used yet'}`)),
        h('span', { class: 'team-actions' }, active ? renew : null, x.running ? stop : null, remove));
    };

    const held = (w) => {
      const share = button('btn-primary sm', w.entry_id ? 'Share, in place of the old text' : 'Share', { disabled: !active });
      share.addEventListener('click', act(share, run(`/sources/waiting/${w.id}/share`)));
      const discard = button('btn-ghost sm', 'Discard');
      discard.addEventListener('click', act(discard, run(`/sources/waiting/${w.id}`, 'DELETE')));
      return h('li', {}, h('article', { class: 'team-item' },
        h('div', { class: 'team-meta' }, `From ${w.source} · ${ago(w.created_at)}`),
        h('h3', {}, w.title),
        h('p', { class: 'team-text' }, w.text),
        w.warnings.map((c) => h('p', { class: 'notice warn' }, SOURCE_WARNINGS[c] || 'Check this text carefully before you share it.')),
        h('div', { class: 'team-actions' }, share, discard,
          h('span', { class: 'team-meta' }, `deleted if unanswered by ${longDate(w.expires_at)}`))));
    };

    return h('section', { 'aria-labelledby': 'b-sources' },
      h('div', { class: 'sec-head' }, h('h2', { id: 'b-sources' }, 'Trusted sources'), h('span', { class: 'k' }, `${sources.length} of ${limits.sources}`)),
      h('div', { class: 'team-sources' }, h('p', { class: 'team-note' }, `A program you trust, such as your meeting notes or a status page, can keep its own entries here without a click. Each may send ${limits.writes_per_day.toLocaleString('en-US')} texts in 24 hours. It cannot touch anybody else's entries.`),
      keyBox,
      sources.length ? h('ul', { class: 'ruled' }, sources.map(source)) : null,
      slot,
      waiting.length ? [
        h('h3', { id: 'b-held' }, `Waiting for you (${waiting.length})`),
        h('ul', { class: 'ruled ink team-list', 'aria-labelledby': 'b-held' }, waiting.map(held))] : null,
      active && sources.length < limits.sources ? [form, addSlot] : null));
  }

  // -- one shared brain ----------------------------------------------------------

  async function brainView(id) {
    const at = `/brains/${id}`;
    const [brain, list] = await Promise.all([api('GET', at), api('GET', at + '/entries')]);
    const owner = brain.role === 'owner';
    const sources = owner ? await api('GET', at + '/sources') : null;
    const active = brain.state === 'active';
    const reload = () => render();
    const run = (path, method, body) => async () => { await api(method || 'POST', at + path, body); await reload(); };
    const invites = brain.invites || [];
    // Open invitations take a place, and only the owner sees them.
    const full = brain.people.length + invites.length >= brain.limits.members;
    const byId = new Map(list.entries.map((e) => [e.id, e]));
    const replacedBy = new Map(list.entries.filter((e) => e.replaces).map((e) => [e.replaces, e]));
    const old = list.entries.filter((e) => e.state !== 'current').length;
    const current = (e) => ui.history || e.state === 'current';
    const unreviewed = list.entries.filter((e) => e.auto_shared && current(e)).length;
    const shown = list.entries.filter((e) => current(e) && (!ui.unreviewed || !unreviewed || e.auto_shared)).reverse();
    const offeredTo = brain.people.find((p) => p.user_id === brain.transfer_to);

    const download = button('btn-ghost sm', 'Download entries');
    download.addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(list, null, 2)], { type: 'application/json' }));
      const a = h('a', { href: url, download: `${brain.name.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}-shared-brain.json` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    const take = (label) => {
      const b = button('btn-ghost sm', label);
      b.addEventListener('click', act(b, run('/transfer/accept')));
      return h('div', { class: 'team-actions' }, b);
    };

    // Entries.
    const entry = (e) => {
      const next = replacedBy.get(e.id);
      const against = (e.conflicts_with || []).map((c) => byId.get(c) && byId.get(c).title).filter(Boolean);
      const slot = h('div', {});
      const closes = e.source ? ` ${e.source} cannot add it again.` : '';
      const retire = e.can_change && active ? ask(button('btn-ghost sm', 'Retire'), slot,
        `Retire “${e.title}”? AI tools stop finding it. It stays in the history here.${closes}`, 'Retire', run(`/entries/${e.id}/retire`)) : null;
      const erase = e.can_erase ? ask(button('btn-danger sm', 'Erase'), slot,
        `Erase “${e.title}” for everyone? This cannot be undone.${closes} ${STAYS}`, 'Erase for everyone', run(`/entries/${e.id}`, 'DELETE')) : null;
      // A mark made on an earlier version of either entry: the owner, or the author
      // of one of the two, may say that the new wording settled it.
      const carried = (e.conflicts_carried_over || []).map((c) => byId.get(c)).filter(Boolean).map((o) => h('p', { class: 'team-note' },
        `The mark against “${o.title}” was carried over from the earlier version. `,
        e.can_change || o.can_change ? ask(button('btn-ghost sm', 'Clear this mark'), slot,
          `Clear the mark between “${e.title}” and “${o.title}”? AI tools stop showing them as disagreeing. Both entries stay.`,
          'Clear this mark', run(`/entries/${e.id}/conflicts/${o.id}`, 'DELETE')) : null));
      return h('li', {}, h('article', { class: 'team-item' },
        h('div', { class: 'team-meta' }, `${e.source ? 'from ' : ''}${e.author} · ${longDate(e.shared_at)}`,
          e.auto_shared ? [' · ', h('span', { class: 'badge badge-warning' }, e.source ? 'automatic source, not reviewed' : 'shared by AI, not reviewed')] : null,
          e.source && !e.auto_shared ? ' · automatic source, approved by the owner' : null,
          e.state !== 'current' ? [' · ', h('span', { class: 'badge badge-muted' }, e.state)] : null),
        h('h3', {}, e.title),
        h('p', { class: 'team-text' }, e.text),
        next ? h('p', { class: 'team-note' }, `Replaced by “${next.title}”.`) : null,
        against.length ? h('p', { class: 'notice warn' }, `Disagrees with ${against.map((t) => `“${t}”`).join(' and ')}. AI tools show both.`) : null,
        carried,
        retire || erase ? h('div', { class: 'team-actions' }, retire, erase) : null,
        slot));
    };
    const toggle = old > 0 ? button('btn-ghost sm', ui.history ? 'Hide history' : `Show history (${old})`, { 'aria-pressed': String(ui.history) }) : null;
    if (toggle) toggle.addEventListener('click', () => { ui.history = !ui.history; render(); });

    const only = unreviewed > 0 ? button('btn-ghost sm', ui.unreviewed ? 'Show all' : `Only not reviewed (${unreviewed})`, { 'aria-pressed': String(ui.unreviewed) }) : null;
    if (only) only.addEventListener('click', () => { ui.unreviewed = !ui.unreviewed; render(); });

    // People.
    const peopleSlot = h('div', {});
    const person = (p) => {
      const isMe = me ? p.user_id === me.id : owner && p.role === 'owner';
      const manage = owner && active && p.role !== 'owner';
      let role = p.role;
      let actions = null;
      if (manage) {
        role = h('select', { class: 'team-select', 'aria-label': `Role of ${p.name}` },
          ['contributor', 'reader'].map((r) => h('option', { value: r, selected: p.role === r }, r)));
        const select = role;
        select.addEventListener('change', act(select, async () => {
          await api('PUT', `${at}/members/${p.user_id}`, { role: select.value });
          await reload();
        }));
        actions = h('span', { class: 'team-actions' },
          p.role === 'contributor' && !brain.transfer_to ? ask(button('btn-ghost sm', 'Make owner'), peopleSlot,
            `Offer ownership to ${p.name}? You stay the owner until they accept.`, 'Offer ownership', run('/transfer', 'PUT', { user_id: p.user_id })) : null,
          ask(button('btn-danger sm', 'Remove'), peopleSlot,
            `Remove ${p.name}? They lose access at once. Entries they shared stay. ${STAYS}`, `Remove ${p.name}`, run(`/members/${p.user_id}`, 'DELETE')));
      }
      return h('tr', {},
        h('td', {}, h('span', { class: 'cell-title' },
          h('span', { class: 'n' }, p.name, isMe ? ' (you)' : null),
          p.email ? h('span', { class: 'p' }, p.email) : null)),
        h('td', {}, role),
        h('td', {}, longDate(p.joined_at)),
        h('td', { class: 'r' }, actions));
    };
    const withdraw = h('button', { type: 'button', class: 'linklike' }, 'Withdraw the offer');
    withdraw.addEventListener('click', act(withdraw, run('/transfer', 'PUT', { user_id: '' })));

    // Invitations: the store sends no email, so the owner passes the link on.
    let inviteSection = null;
    if (owner && active) {
      const email = h('input', { id: 'b-email', type: 'email', class: 'form-input', required: true, placeholder: 'teammate@example.com' });
      const role = h('select', { id: 'b-role', class: 'form-input' }, h('option', { value: 'contributor' }, 'Contributor'), h('option', { value: 'reader' }, 'Reader'));
      const send = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Invite');
      const form = h('form', { class: 'inline-form' },
        h('div', { class: 'form-group' }, h('label', { class: 'form-label', for: 'b-email' }, 'Their email address'), email),
        h('div', { class: 'form-group narrow' }, h('label', { class: 'form-label', for: 'b-role' }, 'Role'), role),
        send);
      form.addEventListener('submit', act(send, async () => {
        const made = await api('POST', at + '/invites', { email: email.value, role: role.value });
        ui.link = { email: email.value.trim(), url: `${location.origin}/team#invite=${made.token}` };
        await reload();
      }));
      let linkBox = null;
      if (ui.link) {
        linkBox = h('div', { class: 'team-item' },
          h('p', { class: 'team-note', role: 'status' },
            h('strong', {}, `This store sends no email. Send this link to ${ui.link.email} yourself.`),
            ' It works once, only for an account with that address, and is not shown again.'),
          copyBox(ui.link.url, 'Copy invitation link'));
      }
      inviteSection = h('section', { 'aria-labelledby': 'b-invite' },
        h('div', { class: 'sec-head' }, h('h2', { id: 'b-invite' }, 'Invite someone')),
        full ? h('p', { class: 'muted', role: 'status' },
          `This shared brain has room for ${brain.limits.members} members, open invitations included, and all places are taken. To invite someone else, cancel an invitation or remove a member.`) : form,
        linkBox,
        invites.length ? h('ul', { class: 'ruled' }, invites.map((i) => {
          const cancel = button('btn-ghost sm', 'Cancel invitation');
          cancel.addEventListener('click', act(cancel, run(`/invites/${i.id}`, 'DELETE')));
          return h('li', { class: 'team-row' },
            h('span', {}, i.email, ' ', h('span', { class: 'team-meta' }, `${i.role} · link valid until ${longDate(i.expires_at)}`)),
            cancel);
        })) : null);
    }

    const autoSection = withoutReview({ brain, list, owner, active, run, reload, at });
    const customersSection = customerDetails({ brain, owner, active, run });
    const sourcesSection = sources ? trustedSources({ brain, active, sources, run, reload, at }) : null;

    // Closing or leaving.
    let end = null;
    if (!(owner && brain.state === 'closed')) {
      const slot = h('div', {});
      const trigger = owner
        ? ask(button('btn-danger', 'Close…'), slot,
          `Close “${brain.name}” for everyone? It becomes read-only now and is deleted after 30 days. This cannot be undone.`, 'Close for everyone', run('', 'DELETE'))
        : ask(button('btn-danger', 'Leave…'), slot,
          `Leave “${brain.name}”? You need a new invitation to come back.`, 'Leave', async () => { await api('POST', at + '/leave'); location.hash = '#/'; });
      end = h('section', { class: 'set-section danger', 'aria-labelledby': 'b-end' },
        h('div', { class: 'set-head' }, h('h2', { id: 'b-end' }, owner ? 'Close this shared brain' : 'Leave this shared brain')),
        h('div', { class: 'set-body' },
          h('div', { class: 'team-row' },
            h('span', { class: 'team-note' }, owner
              ? 'It becomes read-only for everyone and is deleted after 30 days. To leave without closing it, make someone else the owner first.'
              : 'You lose access at once. Entries you shared stay, and your waiting suggestions for it are deleted.'),
            trigger),
          slot));
    }

    ui.title = brain.name;
    return [
      h('p', {}, h('a', { href: '#/' }, '← Team')),
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, brain.name), h('p', { class: 'page-sub' }, `Shared brain · you are ${owner ? 'the owner' : 'a ' + brain.role}`)),
        download),
      newFlash(),
      brain.state === 'closed' ? h('p', { class: 'notice warn' },
        `This shared brain is closed and read-only. It is deleted on ${longDate(brain.delete_after)}. Download the entries if you need them.`) : null,
      brain.state === 'no_owner' ? h('div', { class: 'notice warn' },
        h('p', {}, `The owner's account was removed from this store, so nothing can be changed here${brain.delete_after ? ` and it is deleted on ${longDate(brain.delete_after)}` : ''}.`),
        brain.role === 'contributor' ? take('Become the owner') : null) : null,
      brain.transfer_to_you && brain.state !== 'no_owner' ? h('div', { class: 'notice' },
        h('p', {}, 'The owner wants to hand this shared brain over to you.'), take('Accept ownership')) : null,

      h('section', { 'aria-labelledby': 'b-entries' },
        h('div', { class: 'sec-head' },
          h('h2', { id: 'b-entries' }, 'Entries'),
          h('span', { class: 'k' }, `${brain.current_entries} of ${brain.limits.entries.toLocaleString('en-US')}`),
          only, toggle),
        shown.length === 0
          ? h('p', { class: 'muted' }, 'No entries yet. Ask your AI tool to suggest one for the team, then share it from the ', h('a', { href: '#/' }, 'Team page'), '.')
          : h('ul', { class: 'ruled ink team-list' }, shown.map(entry))),

      autoSection,
      customersSection,
      sourcesSection,

      h('section', { 'aria-labelledby': 'b-people' },
        h('div', { class: 'sec-head' }, h('h2', { id: 'b-people' }, 'People'), h('span', { class: 'k' }, `${brain.people.length} of ${brain.limits.members}`)),
        h('div', { class: 'table-wrap' }, h('table', { class: 'data-table team-people' },
          h('thead', {}, h('tr', {},
            ['name', 'role', 'since'].map((t) => h('th', { scope: 'col' }, t)),
            h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Actions')))),
          h('tbody', {}, brain.people.map(person)))),
        peopleSlot,
        h('p', { class: 'form-help' }, 'Contributors can share entries. Readers can only search and read.'),
        owner && offeredTo ? h('p', { class: 'notice' }, `Ownership is offered to ${offeredTo.name}. `, withdraw) : null),

      inviteSection,
      end,
    ];
  }

  // -- an invitation ---------------------------------------------------------------

  async function inviteScreen(invite) {
    const leave = () => { sessionStorage.removeItem(INVITE); };
    let preview;
    try {
      preview = await api('POST', '/invites/preview', { token: invite });
    } catch (err) {
      if (!token || stale) throw err;
      // Kept for the account it was sent to: "Use another account" comes back here.
      const other = button('btn-primary', 'Use another account');
      other.addEventListener('click', signOut);
      const away = h('a', { class: 'btn btn-ghost', href: '/team' }, 'Go to the Team page');
      away.addEventListener('click', leave);
      return authFrame(
        h('h1', {}, 'This invitation does not work'),
        h('p', { class: 'intro' }, 'It may have expired or been used, or it was sent to another address.',
          me && me.email ? [' You are signed in as ', h('strong', {}, me.email), '.'] : null),
        h('div', { class: 'btn-row' }, other, away));
    }
    const join = button('btn-primary', 'Join');
    join.addEventListener('click', act(join, async () => {
      const joined = await api('POST', '/invites/accept', { token: invite });
      leave();
      location.hash = '#/brain/' + joined.brain_id;
    }));
    const later = button('btn-ghost', 'Decide later');
    later.addEventListener('click', () => { leave(); render(); });
    return authFrame(
      h('h1', {}, `Join ${preview.brain_name}?`),
      h('p', { class: 'intro' },
        `${preview.owner_name} invites you to a shared brain with ${count(preview.members, 'member', 'members')}, as a ${preview.role}.`,
        preview.role === 'reader' ? ' You can search and read its entries.' : ' You can read its entries and share your own.'),
      h('p', { class: 'team-note' }, 'Members see your name. Your own memories stay private: nothing is shared until you share it yourself, or choose to let your AI tools do it.'),
      h('p', { class: 'team-note' }, 'Once you join, the AI tools you connected to this store can search this shared brain, unless you switched that off. You can change it on the Team page.'),
      newFlash(),
      h('div', { class: 'btn-row' }, join, later));
  }

  // -- routing ---------------------------------------------------------------------

  async function render() {
    // An invitation token arrives in the fragment, which is never sent to a server.
    const fromLink = /^#invite=([A-Za-z0-9_-]{20,200})$/.exec(location.hash);
    if (fromLink) {
      sessionStorage.setItem(INVITE, fromLink[1]);
      history.replaceState(null, '', '/team');
    }
    if (!collected) {
      collected = true;
      await collectSession().catch(() => {});
    }
    const invite = sessionStorage.getItem(INVITE);
    if (!token) return mount(signInScreen(!!invite), 'Sign in');

    let overview = null;
    try {
      overview = await api('GET', ''); // answers after 12 hours too
      if (invite && !stale) return mount(await inviteScreen(invite), 'Invitation');
      const brain = /^#\/brain\/([0-9a-f-]{36})$/.exec(location.hash);
      return mount(shell(overview, brain ? await brainView(brain[1]) : await teamView(overview)), brain ? ui.title : 'Team');
    } catch (err) {
      if (!token) return render();
      const back = h('p', {}, h('a', { href: '#/' }, '← Team'));
      if (stale) return mount(shell(overview, back, signInAgain()), 'Sign in again');
      return mount(shell(overview, back,
        h('div', { class: 'page-head' }, h('div', {},
          h('h1', {}, err.status === 404 ? 'Not found' : 'That did not work'),
          h('p', { class: 'page-sub' }, err.status === 404 ? 'This shared brain does not exist, or you are not a member of it.' : words(err))))), 'Team');
    }
  }

  window.addEventListener('hashchange', () => {
    say('');
    ui.history = false;
    ui.unreviewed = false;
    ui.link = null;
    ui.key = null;
    window.scrollTo(0, 0);
    render();
  });
  render();
})();
