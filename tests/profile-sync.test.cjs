const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, '../profile/profile.js'), 'utf8').replace(/^import .*$/gm, '');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function page({ denyWrite = false, denyAuth = false } = {}) {
  const elements = new Map(), calls = [], redirects = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', hidden: false, handlers: {},
      addEventListener(name, fn) { this.handlers[name] = fn; },
      querySelector: () => element('submit'), closest: () => null,
      replaceChildren() {}, append() {}, focus() {}
    });
    return elements.get(id);
  }
  const user = { uid: 'reader', email: 'reader@example.invalid', emailVerified: true, displayName: 'Old name',
    providerData: [{ providerId: 'password' }, { providerId: 'google.com' }] };
  const auth = { currentUser: user };
  const sdk = {
    onAuthStateChanged(a, notify) { notify(user); },
    async updateProfile(u, details) { calls.push(['auth-name', details.displayName]); if (denyAuth) throw Error('unavailable'); },
    async sendPasswordResetEmail(a, email) { calls.push(['reset', email]); },
    async signOut(a) { calls.push(['signout']); },
    async sendEmailVerification() { calls.push(['verification']); }
  };
  const userData = {
    async readProfileDetails() {
      return { firstName: 'Cloud First', lastName: 'Cloud Last', tabletopRole: 'both', displayName: 'Cloud First Cloud Last' };
    },
    async syncUserProfile(u, opts) {
      calls.push(['cloud-name-role', opts.details.firstName, opts.details.lastName, opts.details.tabletopRole, opts.recordSignIn]);
      if (denyWrite) throw Error('permission-denied');
    }
  };
  const ctx = {
    console: { warn() {} }, URLSearchParams, location: { search: '', replace: path => redirects.push(path) },
    document: { getElementById: element, createElement: () => element('link') }, window: { addEventListener() {} },
    loadAuth: async () => ({ auth, sdk, userData }), needsPasswordSetup: u => !u.emailVerified,
    bindAvatarPicker() {}, displayAvatar() {}, loadFavorites: async () => [], addBookCover() {}, getBookPath: () => null,
    getPreferences: () => ({ displayName: 'Old name', firstName: 'Local First', lastName: 'Local Last', role: 'gm' }),
    getSavedBooks: () => [], savePreferences: (uid, p) => calls.push(['cache', p.firstName, p.lastName, p.role]), setBookSaved() {}
  };
  vm.runInNewContext(source, ctx);
  await tick(); await tick();
  return { element, calls, auth, user, redirects };
}

test('profile renders shared names, tabletop role, email and connected provider; reset only on click', async () => {
  const p = await page();
  assert.equal(p.element('reader-first').value, 'Cloud First');
  assert.equal(p.element('reader-last').value, 'Cloud Last');
  assert.equal(p.element('reader-role').value, 'both');
  assert.equal(p.element('reader-email').textContent, 'reader@example.invalid');
  assert.equal(p.element('reader-verification').textContent, 'Email verified');
  assert.equal(p.element('reader-provider').textContent, 'Google account connected');
  assert.equal(p.element('reader-password').hidden, false);
  assert.equal(p.calls.some(call => call[0] === 'reset'), false);
  p.element('reader-password').handlers.click();
  await tick();
  assert.deepEqual(p.calls.at(-1), ['reset', 'reader@example.invalid']);
  p.element('reader-sign-out').handlers.click();
  await tick();
  assert.deepEqual(p.calls.at(-1), ['signout']);
});
test('successful form saves cloud first, then local cache and Auth display name', async () => {
  const p = await page();
  p.calls.length = 0;
  p.element('reader-first').value = 'New';
  p.element('reader-last').value = 'Name';
  p.element('reader-role').value = 'player';
  p.element('reader-form').handlers.submit({ preventDefault() {} });
  await tick();
  assert.deepEqual(p.calls, [
    ['cloud-name-role', 'New', 'Name', 'player', false],
    ['cache', 'New', 'Name', 'player'],
    ['auth-name', 'New Name']
  ]);
  assert.equal(p.element('reader-form-status').textContent, 'Profile saved.');
});
test('denied shared write must not show saved or write local/Auth values', async () => {
  const p = await page({ denyWrite: true });
  p.calls.length = 0;
  p.element('reader-form').handlers.submit({ preventDefault() {} });
  await tick();
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0][0], 'cloud-name-role');
  assert.match(p.element('reader-form-status').textContent, /Could not complete/);
});
test('successful cloud save with Auth mirror failure shows accurate partial result', async () => {
  const p = await page({ denyAuth: true });
  p.element('reader-form').handlers.submit({ preventDefault() {} });
  await tick();
  assert.match(p.element('reader-form-status').textContent, /Profile saved to your account.*could not be updated/);
});
test('custom avatar source is explicitly scoped to a reader browser key', () => {
  const avatar = readFileSync(join(__dirname, '../profile/avatar.js'), 'utf8').replace(/^export /gm, '');
  const store = new Map([['verseluft.reader.a.avatar', 'data:image/jpeg;base64,abc']]);
  const ctx = { localStorage: { getItem: key => store.get(key) } };
  vm.runInNewContext(avatar, ctx);
  assert.equal(ctx.getStoredAvatar('verseluft.reader.a.avatar'), 'data:image/jpeg;base64,abc');
  assert.equal(ctx.getStoredAvatar('verseluft.reader.b.avatar'), '');
});
