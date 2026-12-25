'use strict';

/**
 * The Team page in a real browser, beside team-page.test.js: an invitation opened
 * with the wrong account, and the keyboard in a confirmation. Skipped where there
 * is no Chrome or Node is older than 22.
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { client, startSharedBrainsStore } = require('../conformance/helpers');
const { findBrowser, openBrowser } = require('./browser');

const found = findBrowser();

describe('the Team page: another account, and the Escape key', { skip: found.skip, timeout: 120000 }, () => {
  let s;
  let page;
  const api = {};

  /** Sign in as this person. Nobody is signed in when it is called. */
  async function signIn(who) {
    s.idp.state.person = s.people[who].person;
    await page.go(s.url + '/team/sign-in');
    await page.until(`location.pathname === '/team' && !!sessionStorage.getItem('brain-team-session') && !!document.querySelector('h1') && !document.body.innerText.includes('Sign in with your work account')`, 'signed in');
  }
  const invited = async (name, who) => {
    const id = (await api.a.json('POST', '/api/team/brains', { name })).data.id;
    return (await api.a.json('POST', `/api/team/brains/${id}/invites`, { email: s.people[who].email, role: 'reader' })).data.token;
  };

  before(async () => {
    s = await startSharedBrainsStore({ teamLimits: { owned: 50 } });
    for (const k of ['a', 'b', 'c']) api[k] = client(s.url, s.people[k].personToken);
    page = await openBrowser(found.file);
  });
  after(async () => {
    if (page) await page.close();
    if (s) await s.close();
  });
  beforeEach(() => { page.errors.length = 0; });

  it('an invitation opened with the wrong account is still there after "Use another account"', async () => {
    const token = await invited('Switch', 'c');
    await signIn('b');
    await page.go(`${s.url}/team?switch#invite=${token}`);
    await page.sees('This invitation does not work');
    await page.sees(s.people.b.email);
    await page.click('Use another account');
    await page.sees('You were invited to a shared brain.');
    await signIn('c');
    await page.sees('Join Switch?');
    await page.click('Join');
    await page.sees('you are a reader');
    assert.deepEqual(page.errors, []);
  });

  it('"Go to the Team page" lets the invitation go', async () => {
    const token = await invited('Let go', 'b');
    await page.click('Sign out');
    await page.sees('Sign in with your work account');
    await signIn('c');
    await page.go(`${s.url}/team?let-go#invite=${token}`);
    await page.sees('This invitation does not work');
    await page.js(`[...document.querySelectorAll('a.btn')].find((a) => a.textContent === 'Go to the Team page').click()`);
    await page.until(`!!document.getElementById('t-brains')`, 'the Team page');
    assert.equal(await page.shows('This invitation does not work'), false);
    await page.js('location.reload()');
    await page.until(`!!document.getElementById('t-brains')`, 'the Team page again');
    assert.deepEqual(page.errors, []);
  });

  it('Escape closes a confirmation, changes nothing, and gives the focus back', async () => {
    const id = (await api.c.json('POST', '/api/team/brains', { name: 'Keys' })).data.id;
    await page.js(`location.hash = '#/brain/${id}'`);
    await page.until(`!!document.getElementById('b-entries')`, 'the shared brain');
    await page.click('Close…');
    await page.until(`!!document.querySelector('.notice.warn')`, 'the confirmation');
    await page.js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await page.until(`!document.querySelector('.notice.warn')`, 'the confirmation closed');
    assert.equal(await page.js('document.activeElement.textContent'), 'Close…');
    assert.equal((await api.c.json('GET', '/api/team')).data.brains.find((b) => b.id === id).state, 'active');
    assert.deepEqual(page.errors, []);
  });
});
