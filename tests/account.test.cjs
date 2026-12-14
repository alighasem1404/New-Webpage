const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const read = file => readFileSync(join(__dirname, '..', 'login', file), 'utf8');
const html = read('index.html');
const controller = read('account.js').replace(/^import .*$/gm, '').replace('start().catch', 'globalThis.ready = start().catch');
const tick = () => new Promise(resolve => setImmediate(resolve));
const submit = async form => { form.onsubmit({ preventDefault() {} }); await tick(); };
const email = 'reader@example.invalid';

test('a storage write failure keeps password setup active in the current tab', () => {
  const source = read('firebase-auth.js').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const ctx = { localStorage: { getItem: () => null, setItem: () => { throw Error('Storage full'); } } };
  vm.runInNewContext(source, ctx);
  const reader = { uid: 'reader' };
  ctx.markPasswordSetup(reader, true);
  assert.equal(ctx.needsPasswordSetup(reader), true);
  assert.equal(ctx.needsPasswordSetup({ uid: 'other' }), false);
  ctx.markPasswordSetup(reader, false);
  assert.equal(ctx.needsPasswordSetup(reader), false);
});

async function page({ url = 'https://verseluft.com/login/', store = new Map(), google = false,
  isNewUser = false, failedLookup = false, failedSend = false, failedLink = false, uid = 'reader' } = {}) {
  const fields = Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) =>
    [id, { value: '', textContent: '', setAttribute() {}, reset() {}, focus() {}, reportValidity: () => true }]));
  fields['password-requirements'].textContent = 'Use at least 8 characters';
  const actions = [], sent = [], redirects = [];
  const auth = { currentUser: null }, temp = { currentUser: null };
  const user = { uid, email, providerData: [{ providerId: google ? 'google.com' : 'password' }], getIdToken: async () => 'mock' };
  const sdk = {
    GoogleAuthProvider: class {},
    isSignInWithEmailLink: () => url.includes('oobCode='),
    onAuthStateChanged: (a, notify) => { a.notify = notify; notify(a.currentUser); },
    signInWithPopup: async a => { assert.equal(a, temp); a.currentUser = user; return { user }; },
    signOut: async a => { a.currentUser = null; },
    sendSignInLinkToEmail: async (a, address, opts) => {
      assert.equal(temp.currentUser, null);
      assert.equal(auth.currentUser, null);
      assert.equal(opts.handleCodeInApp, true);
      if (failedSend) throw { code: 'auth/network-request-failed' };
      sent.push({ address, url: opts.url });
    },
    signInWithEmailLink: async (a, address) => {
      assert.equal(a, temp);
      assert.equal(address, email);
      if (failedLink) throw { code: 'auth/expired-action-code' };
      a.currentUser = user;
      return { user };
    },
    getAdditionalUserInfo: () => ({ isNewUser }),
    updateProfile: async (u, data) => actions.push(data.displayName),
    updateCurrentUser: async (a, u) => { a.currentUser = u; a.notify(u); },
    validatePassword: async () => ({ isValid: true }),
    updatePassword: async () => actions.push('password'),
    sendPasswordResetEmail: async () => actions.push('reset'),
    signInWithEmailAndPassword: async () => ({ user })
  };
  const location = new URL(url);
  location.replace = target => redirects.push(target);
  const listeners = {};
  const ctx = {
    location, window: { location, addEventListener: (type, callback) => { listeners[type] = callback; } },
    URL, URLSearchParams, AbortSignal, crypto: require('node:crypto'),
    document: { cookie: '', getElementById: id => fields[id] },
    history: { replaceState: () => actions.push('clean-url') },
    localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    firebaseConfig: { apiKey: 'mock', authDomain: 'mock', projectId: 'mock' },
    getBookPath: () => null, needsPasswordSetup: u => u.pending,
    markPasswordSetup: (u, pending) => { u.pending = pending; },
    loadAuth: async () => ({ auth, sdk, verificationAuth: () => temp }),
    fetch: async () => {
      const ok = !failedLookup;
      failedLookup = false;
      return { ok, json: async () => ({ users: [{ localId: uid, passwordUpdatedAt: 100 }] }) };
    }
  };
  vm.runInNewContext(controller, ctx);
  await ctx.ready;
  assert.doesNotMatch(fields.status.textContent, /could not load/);
  return { fields, sent, actions, redirects, auth, temp, store, listeners };
}

test('Google popup stays separate until the one-time link is completed', async () => {
  const first = await page({ google: true });
  await first.fields.google.onclick();
  assert.equal(first.fields['google-wait'].hidden, false);
  assert.equal(first.auth.currentUser, null);
  assert.equal(first.temp.currentUser, null);
  assert.deepEqual(first.redirects, []);
  const { url, address } = first.sent[0];
  assert.equal(address, email);
  assert.equal(new URL(url).searchParams.get('flow'), 'google');
  assert.ok(!decodeURIComponent(url).includes(email));
  await first.fields['resend-google'].onclick();
  assert.equal(first.sent.length, 2);
  const next = await page({ google: true, store: first.store, url: url + '&oobCode=test' });
  assert.deepEqual(next.redirects, ['/dashboard/']);
  assert.equal(next.auth.currentUser.email, email);
  assert.deepEqual(next.actions, ['clean-url']);
  assert.equal(first.store.has('verseluft_pending_google'), false);
});

test('Google mail failure leaves no reader session and permits retry', async () => {
  const p = await page({ failedSend: true, google: true });
  await p.fields.google.onclick();
  assert.equal(p.temp.currentUser, null);
  assert.equal(p.auth.currentUser, null);
  assert.equal(p.fields.controls.disabled, false);
  assert.match(p.fields.status.textContent, /connection/);
  assert.deepEqual(p.redirects, []);
});

test('cross-device Google confirmation requires matching email and Google provider', async () => {
  for (const google of [true, false]) {
    const p = await page({ google, url: 'https://verseluft.com/login/?flow=google&oobCode=mock' });
    assert.equal(p.fields['email-link-form'].hidden, false);
    p.fields['link-email'].value = email;
    await submit(p.fields['email-link-form']);
    assert.equal(Boolean(p.auth.currentUser), google);
    assert.deepEqual(p.redirects, google ? ['/dashboard/'] : []);
  }
});

test('login and signup links open their respective forms even on a fresh device', async () => {
  const login = await page();
  assert.equal(login.fields.heading.textContent, 'Log in');
  assert.equal(login.fields.password.required, true);
  assert.equal(login.fields['forgot-password'].hidden, false);
  const signup = await page({ url: 'https://verseluft-517010.web.app/login/?mode=signup' });
  assert.equal(signup.fields.heading.textContent, 'Sign up');
  assert.equal(signup.fields.password.required, false);
  assert.equal(signup.fields.name.required, true);
});

async function requestSignup(store = new Map(), address = email) {
  const p = await page({ url: 'https://verseluft-517010.web.app/login/?mode=signup', store });
  p.fields.name.value = 'Reader';
  p.fields.email.value = address;
  await submit(p.fields.account);
  const url = new URL(p.sent[0].url);
  assert.equal(url.origin, 'https://verseluft-517010.web.app');
  assert.ok(url.searchParams.get('request'));
  assert.ok(!decodeURIComponent(url.href).includes(address));
  url.searchParams.set('oobCode', 'test');
  return { store, url: url.href };
}

async function signup(options) {
  return page({ ...options, ...await requestSignup() });
}

test('a stale signup link cannot submit or clear the newer request’s details', async () => {
  const first = await requestSignup();
  const second = await requestSignup(first.store, 'other@example.invalid');
  assert.notEqual(first.url, second.url);
  const oldTab = await page(first);
  assert.equal(oldTab.fields['email-link-form'].hidden, false);
  assert.equal(oldTab.fields['link-email'].value, '');
  assert.equal(oldTab.fields.status.textContent, '');
  oldTab.fields['new-link'].onclick();
  assert.equal(oldTab.fields.name.value, '');
  assert.equal(second.store.get('verseluft_pending_email'), 'other@example.invalid');
});

test('new accounts require a matching password that meets the displayed requirements', async () => {
  const p = await signup({ isNewUser: true });
  assert.deepEqual(p.actions, ['clean-url', 'Reader']);
  assert.equal(p.fields['password-setup-form'].hidden, false);
  assert.equal(p.auth.currentUser.pending, true);
  for (const password of ['weak', 'lowercase1', 'UPPERCASE1', 'NoNumbers']) {
    p.fields['new-password'].value = p.fields['confirm-password'].value = password;
    await submit(p.fields['password-setup-form']);
    assert.match(p.fields.status.textContent, /8 characters/);
  }
  p.fields['new-password'].value = 'Example123';
  await submit(p.fields['password-setup-form']);
  assert.match(p.fields.status.textContent, /do not match/);
  assert.deepEqual(p.redirects, []);
  p.fields['confirm-password'].value = 'Example123';
  await submit(p.fields['password-setup-form']);
  assert.deepEqual(p.actions, ['clean-url', 'Reader', 'password']);
  assert.deepEqual(p.redirects, ['/dashboard/']);
});

test('repeat signup never updates an existing profile', async () => {
  const p = await signup({});
  assert.deepEqual(p.actions, ['clean-url']);
  assert.deepEqual(p.redirects, ['/dashboard/']);
});

test('the original tab retires password setup when a second tab completes it', async () => {
  const p = await signup({ isNewUser: true });
  p.listeners.storage({ newValue: null });
  assert.deepEqual(p.redirects, []);
  p.auth.currentUser.pending = false;
  p.listeners.storage({ newValue: null });
  assert.equal(p.fields['password-setup-form'].hidden, true);
  assert.deepEqual(p.redirects, ['/dashboard/']);
  assert.ok(!p.actions.includes('password'));
});

test('the original tab clears the inbox reminder after verification', async () => {
  const p = await page({ url: 'https://verseluft-517010.web.app/login/?mode=signup' });
  p.fields.name.value = 'Reader';
  p.fields.email.value = email;
  await submit(p.fields.account);
  assert.match(p.fields.status.textContent, /inbox/);
  p.auth.currentUser = { uid: 'reader', pending: true };
  p.auth.notify(p.auth.currentUser);
  assert.equal(p.fields.heading.textContent, 'Create your password');
  assert.equal(p.fields.status.textContent, '');
});

test('signing out in another tab clears the password form', async () => {
  const p = await signup({ isNewUser: true });
  p.auth.currentUser = null;
  p.auth.notify(null);
  assert.equal(p.fields['password-setup-form'].hidden, true);
  assert.equal(p.fields.heading.textContent, 'Log in');
  assert.deepEqual(p.redirects, []);
});

test('password lookup failure does not skip verification and retries without reusing the link', async () => {
  const p = await signup({ failedLookup: true });
  assert.equal(p.auth.currentUser, null);
  assert.equal(p.fields['lookup-retry'].hidden, false);
  await p.fields['retry-lookup'].onclick();
  assert.deepEqual(p.redirects, ['/dashboard/']);
  assert.deepEqual(p.actions, ['clean-url']);
});

test('expired signup link can be replaced', async () => {
  const p = await signup({ failedLink: true });
  assert.match(p.fields.status.textContent, /expired/);
  p.fields['new-link'].onclick();
  assert.equal(p.fields.email.value, email);
  assert.equal(p.fields.guest.hidden, false);
  assert.deepEqual(p.redirects, []);
});

test('existing password login and reset remain available', async () => {
  const p = await page();
  p.fields.login.onclick();
  p.fields.email.value = email;
  p.fields['forgot-password'].onclick();
  await tick();
  assert.deepEqual(p.actions, ['reset']);
  await submit(p.fields.account);
  assert.deepEqual(p.redirects, ['/dashboard/']);
});
