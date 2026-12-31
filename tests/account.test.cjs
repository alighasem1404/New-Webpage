const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const read = file => readFileSync(join(__dirname, '..', 'login', file), 'utf8');
const html = read('index.html');
const controller = read('account.js').replace(/^import .*$/gm, '').replace('start().catch', 'globalThis.ready = start().catch');
const tick = () => new Promise(resolve => setImmediate(resolve));
const submit = async form => { await form.onsubmit({ preventDefault() {} }); await tick(); };
const email = 'reader@example.invalid';

test('access gating uses verified status, not a local password flag', () => {
  const source = read('firebase-auth.js').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const ctx = { localStorage: { getItem: () => '1', removeItem() {} } };
  vm.runInNewContext(source, ctx);
  assert.equal(ctx.needsPasswordSetup({ uid: 'reader', emailVerified: false }), true);
  assert.equal(ctx.needsPasswordSetup({ uid: 'reader', emailVerified: true }), false);
  assert.equal(ctx.needsPasswordSetup(null), false);
});

async function page({ accountHosting = false, signup = false, verified = true, duplicate = false, failedSend = false, invalidPolicy = false, failedReset = false, failedGoogle = false, failedLogin = false, invalidLink = false, url, initialUser = null, cache = new Map(), expectedEmail = email, trackGift, newGoogleUser = false } = {}) {
  const fields = Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) =>
    [id, { value: '', textContent: '', setAttribute() {}, reset() {}, focus() {}, addEventListener() {}, reportValidity: () => true }]));
  const actions = [], sent = [], redirects = [];
  const auth = { currentUser: initialUser }, temp = { currentUser: null };
  const existingUser = { uid: 'reader', email, emailVerified: verified, getIdToken: async () => 'mock' };
  const newUser = { uid: 'new-reader', email: expectedEmail, emailVerified: false, getIdToken: async () => 'mock' };
  const sdk = {
    GoogleAuthProvider: class {},
    getAdditionalUserInfo: () => ({ isNewUser: newGoogleUser }),
    isSignInWithEmailLink: () => Boolean(url?.includes('oobCode=')),
    onAuthStateChanged: (a, notify) => { a.notify = notify; notify(a.currentUser); },
    signInWithPopup: async a => { assert.equal(a, temp); if (failedGoogle) throw { code: 'auth/popup-closed-by-user' }; a.currentUser = existingUser; actions.push('google'); return { user: existingUser }; },
    signOut: async a => { assert.equal(a, temp); a.currentUser = null; },
    sendSignInLinkToEmail: async (a, address, opts) => {
      assert.equal(a, temp); assert.equal(address, expectedEmail); assert.equal(auth.currentUser, null);
      assert.equal(opts.handleCodeInApp, true);
      if (failedSend) { failedSend = false; throw { code: 'auth/network-request-failed' }; }
      sent.push({ uid: a.currentUser.uid, url: opts.url });
      actions.push('signup-link');
    },
    signInWithEmailLink: async (a, address) => {
      assert.equal(a, temp); assert.equal(address, expectedEmail);
      if (invalidLink) throw { code: 'auth/invalid-action-code' };
      a.currentUser = newUser; newUser.emailVerified = true;
      actions.push('confirm-link'); return { user: newUser };
    },
    updatePassword: async (u, password) => {
      assert.equal(u, newUser); assert.equal(u.emailVerified, true); assert.equal(password, 'Example123');
      actions.push('set-password');
    },
    sendEmailVerification: async (u, opts) => {
      assert.equal(auth.currentUser, null);
      assert.equal(u, temp.currentUser);
      if (failedSend) { failedSend = false; throw { code: 'auth/network-request-failed' }; }
      sent.push({ uid: u.uid, url: opts.url });
    },
    reload: async () => {},
    createUserWithEmailAndPassword: async (a, address, password) => {
      assert.equal(a, temp); assert.equal(address, expectedEmail); assert.match(password, /^Aa1![a-f0-9]{48}$/);
      if (duplicate) throw { code: 'auth/email-already-in-use' };
      actions.push('create'); a.currentUser = newUser; return { user: newUser };
    },
    updateProfile: async (u, data) => { assert.equal(u, newUser); actions.push(['name', data.displayName]); },
    updateCurrentUser: async (a, u) => { assert.equal(a, auth); assert.equal(u.emailVerified, true); a.currentUser = u; a.notify?.(u); },
    validatePassword: async () => ({ isValid: !invalidPolicy }),
    sendPasswordResetEmail: async (a, address) => {
      assert.equal(a, auth); assert.equal(address, expectedEmail);
      if (failedReset) throw { code: 'auth/user-not-found' };
      actions.push('reset');
    },
    signInWithEmailAndPassword: async (a, address, password) => {
      assert.equal(a, temp); assert.equal(address, expectedEmail); assert.equal(password, 'Example123');
      if (failedLogin) throw { code: 'auth/invalid-credential' };
      a.currentUser = existingUser; actions.push('login'); return { user: existingUser };
    }
  };
  const location = new URL(url || 'https://verseluft.com/login/' + (signup ? '?mode=signup' : ''));
  location.replace = target => redirects.push(target);
  const ctx = {
    location, URL, URLSearchParams, console, crypto: webcrypto,
    localStorage: { getItem: key => cache.get(key), setItem: (key, value) => cache.set(key, value), removeItem: key => cache.delete(key) },
    document: {
      getElementById: id => fields[id],
      querySelectorAll: () => [],
      querySelector: selector => accountHosting && selector === 'meta[name="verseluft-account-hosting"]' ? {} : null
    },
    history: { replaceState: () => actions.push('clean-url') },
    sessionStorage: { getItem: () => null, removeItem() {} },
    firebaseConfig: { apiKey: 'mock', authDomain: 'mock', projectId: 'mock' },
    getBookPath: () => null, needsPasswordSetup: u => Boolean(u && !u.emailVerified),
    trackNewYearGift: async (account, action, flowId, attemptId) => trackGift?.(account, action, flowId, attemptId, actions),
    loadAuth: async () => ({ auth, sdk, verificationAuth: () => temp, userData: {} })
  };
  vm.runInNewContext(controller, ctx);
  await ctx.ready;
  assert.doesNotMatch(fields.status.textContent, /could not load/);
  fields.email.value = expectedEmail;
  fields.name.value = 'Reader';
  fields.password.value = fields['new-password'].value = fields['confirm-password'].value = 'Example123';
  fields['confirmation-email'].value = expectedEmail;
  return { fields, sent, actions, redirects, auth, temp, newUser, existingUser };
}

test('signup collects only name and email; normal login requires password', async () => {
  const signup = await page({ signup: true });
  assert.equal(signup.fields.name.required, true);
  assert.equal(signup.fields.password.required, false);
  assert.equal(signup.fields.password.disabled, true);
  assert.equal(signup.fields['password-setup'].hidden, true);
  assert.equal(signup.fields['forgot-password'].hidden, true);
  const login = await page();
  assert.equal(login.fields.name.required, false);
  assert.equal(login.fields.password.required, true);
  assert.equal(login.fields['forgot-password'].hidden, false);
});

const confirmationUrl = 'https://verseluft.com/login/?flow=confirm-signup-v2&oobCode=actual';
test('gift tracking uses the signup account and completes only after Firebase saves the password', async () => {
  const flow = 'a'.repeat(32);
  const trackGift = (auth, action, flowId, attemptId, actions) => {
    assert.equal(auth.currentUser.uid, 'new-reader');
    assert.match(flowId, /^[a-f0-9]{32}$/);
    if (action === 'complete') assert.equal(attemptId, 'prepared');
    actions.push(action);
    return action === 'prepare' ? { attemptId: 'prepared' } : null;
  };
  const signup = await page({ signup: true, trackGift });
  await submit(signup.fields.account);
  assert.ok(signup.actions.indexOf('reserve') < signup.actions.indexOf('signup-link'));
  const confirmation = await page({ url: confirmationUrl + '&signupId=' + flow, trackGift });
  await submit(confirmation.fields['signup-confirm-form']);
  confirmation.fields['new-password'].value = confirmation.fields['confirm-password'].value = 'Example123';
  await submit(confirmation.fields['password-setup-form']);
  assert.deepEqual(confirmation.actions.filter(action => ['prepare', 'set-password', 'complete'].includes(action)),
    ['prepare', 'set-password', 'complete']);
  assert.equal(confirmation.auth.currentUser.uid, 'new-reader');
  const login = await page({ trackGift });
  await submit(login.fields.account);
  assert.equal(login.actions.includes('complete'), false);
});

test('signup still finishes when the campaign service returns no attempt', async () => {
  const confirmation = await page({ url: confirmationUrl + '&signupId=' + 'b'.repeat(32), trackGift: () => null });
  await submit(confirmation.fields['signup-confirm-form']);
  confirmation.fields['new-password'].value = confirmation.fields['confirm-password'].value = 'Example123';
  await submit(confirmation.fields['password-setup-form']);
  assert.equal(confirmation.actions.includes('set-password'), true);
  assert.equal(confirmation.auth.currentUser.uid, 'new-reader');
});

test('only new Google signup starts campaign tracking', async () => {
  const calls = [];
  const trackGift = (_auth, action) => { calls.push(action); };
  const existing = await page({ trackGift });
  await existing.fields.google.onclick();
  assert.deepEqual(calls, []);
  const signup = await page({ trackGift, newGoogleUser: true });
  await signup.fields.google.onclick();
  assert.deepEqual(calls, ['google']);
  assert.equal(signup.auth.currentUser.uid, 'reader');
});
test('rejects weak passwords and mismatched confirmation after email-link proof', async () => {
  const p = await page({ url: confirmationUrl });
  await submit(p.fields['signup-confirm-form']);
  for (const password of ['weak', 'lowercase1', 'UPPERCASE1', 'NoNumbers']) {
    p.fields['new-password'].value = p.fields['confirm-password'].value = password;
    await submit(p.fields['password-setup-form']);
    assert.match(p.fields.status.textContent, /requirements/);
  }
  p.fields['new-password'].value = 'Example123';
  await submit(p.fields['password-setup-form']);
  assert.match(p.fields.status.textContent, /do not match/);
  assert.equal(p.actions.includes('set-password'), false);
  assert.equal(p.auth.currentUser, null);
});

test('also enforces Firebase password policy', async () => {
  const p = await page({ url: confirmationUrl, invalidPolicy: true });
  await submit(p.fields['signup-confirm-form']);
  p.fields['new-password'].value = p.fields['confirm-password'].value = 'Example123';
  await submit(p.fields['password-setup-form']);
  assert.match(p.fields.status.textContent, /requirements/);
  assert.equal(p.actions.includes('set-password'), false);
});

test('duplicate signup is rejected by Auth and sends no email', async () => {
  const p = await page({ signup: true, duplicate: true });
  await submit(p.fields.account);
  assert.equal(p.fields.status.textContent, 'This email is already registered.');
  assert.deepEqual(p.sent, []);
  assert.equal(p.auth.currentUser, null);
  assert.deepEqual(p.redirects, []);
});

test('new signup reserves unused email and sends only a confirmation link', async () => {
  const p = await page({ signup: true });
  await submit(p.fields.account);
  assert.deepEqual(p.actions, ['create', ['name', 'Reader'], 'signup-link']);
  assert.equal(p.sent.length, 1);
  assert.equal(p.sent[0].uid, 'new-reader');
  assert.equal(new URL(p.sent[0].url).searchParams.get('flow'), 'confirm-signup-v2');
  assert.equal(p.auth.currentUser, null);
  assert.equal(p.temp.currentUser, null);
  assert.equal(p.fields['verify-wait'].hidden, false);
  assert.equal(p.fields['resend-verification'].hidden, true);
  assert.equal(p.fields['password-setup'].hidden, true);
});

test('actual signup confirmation link must be consumed before setting password and publishing session', async () => {
  const p = await page({ url: confirmationUrl });
  assert.equal(p.fields['signup-confirm'].hidden, false);
  assert.equal(p.auth.currentUser, null);
  await submit(p.fields['signup-confirm-form']);
  assert.equal(p.fields['password-setup'].hidden, false);
  assert.equal(p.auth.currentUser, null);
  p.fields['new-password'].value = p.fields['confirm-password'].value = 'Example123';
  await submit(p.fields['password-setup-form']);
  assert.equal(p.auth.currentUser.uid, 'new-reader');
  assert.deepEqual(p.actions, ['confirm-link', 'clean-url', 'set-password']);
  assert.deepEqual(p.redirects, ['/']);
});

test('failed confirmation send preserves the account and permits retry from the same tab', async () => {
  const p = await page({ signup: true, failedSend: true });
  await submit(p.fields.account);
  assert.equal(p.temp.currentUser.uid, 'new-reader');
  assert.equal(p.auth.currentUser, null);
  assert.equal(p.fields['verify-wait'].hidden, false);
  assert.match(p.fields.status.textContent, /connection/);
  await p.fields['resend-verification'].onclick();
  assert.equal(p.sent.length, 1);
  assert.equal(p.actions.filter(x => x === 'create').length, 1);
});

test('verified password login sends no email and retains UID', async () => {
  const p = await page();
  await submit(p.fields.account);
  assert.deepEqual(p.actions, ['login']);
  assert.deepEqual(p.sent, []);
  assert.equal(p.auth.currentUser.uid, 'reader');
  assert.deepEqual(p.redirects, ['/']);
});

test('unverified login cannot enter site and sends nothing unless explicitly requested', async () => {
  const p = await page({ verified: false });
  await submit(p.fields.account);
  assert.equal(p.auth.currentUser, null);
  assert.deepEqual(p.sent, []);
  assert.deepEqual(p.redirects, []);
  assert.equal(p.fields['verify-wait'].hidden, false);
  await p.fields['resend-verification'].onclick();
  assert.equal(p.sent.length, 1);
  await p.fields['back-to-login'].onclick();
  assert.equal(p.temp.currentUser, null);
  assert.equal(p.fields.guest.hidden, false);
});

test('Google signs in directly without sending an email', async () => {
  const p = await page();
  await p.fields.google.onclick();
  assert.deepEqual(p.actions, ['google']);
  assert.equal(p.auth.currentUser.uid, 'reader');
  assert.deepEqual(p.sent, []);
  assert.deepEqual(p.redirects, ['/']);
});

test('unverified Google account or cancelled popup cannot publish a session', async () => {
  for (const options of [{ verified: false }, { failedGoogle: true }]) {
    const p = await page(options);
    await p.fields.google.onclick();
    assert.equal(p.auth.currentUser, null);
    assert.deepEqual(p.sent, []);
    assert.deepEqual(p.redirects, []);
  }
});

test('forgot password only runs on explicit request; response does not disclose account existence', async () => {
  const known = await page();
  const unknown = await page({ failedReset: true });
  for (const p of [known, unknown]) { p.fields['forgot-password'].onclick(); await tick(); }
  assert.deepEqual(known.actions, ['reset']);
  assert.deepEqual(unknown.actions, []);
  assert.equal(known.fields.status.textContent, unknown.fields.status.textContent);
});

test('old email sign-in links cannot revive passwordless login', async () => {
  const p = await page({ url: 'https://verseluft.com/login/?oobCode=old' });
  assert.match(p.fields.status.textContent, /older sign-in link/);
  assert.deepEqual(p.redirects, []);
  assert.deepEqual(p.actions, ['clean-url']);
});

test('incorrect login has a short generic error, no email sent', async () => {
  const p = await page({ failedLogin: true });
  await submit(p.fields.account);
  assert.equal(p.fields.status.textContent, 'Incorrect email or password.');
  assert.deepEqual(p.sent, []);
  assert.equal(p.auth.currentUser, null);
});
test('invalid signup link does not open password setup or publish a session', async () => {
  const p = await page({ url: confirmationUrl, invalidLink: true });
  await submit(p.fields['signup-confirm-form']);
  assert.equal(p.fields['password-setup'].hidden, true);
  assert.equal(p.auth.currentUser, null);
  assert.match(p.fields.status.textContent, /invalid/);
});
test('signup marker without a Firebase action code cannot open password setup', async () => {
  const p = await page({ url: 'https://verseluft.com/login/?flow=confirm-signup-v2' });
  assert.equal(p.fields['password-setup'].hidden, true);
  assert.equal(p.fields['signup-confirm'].hidden, true);
  assert.equal(p.auth.currentUser, null);
});

test('signup messages explain inbox and spam without claiming delivery', async () => {
  const p = await page({ signup: true });
  await submit(p.fields.account);
  assert.match(p.fields['verification-copy'].textContent, /If this address is valid/);
  assert.match(p.fields['verification-copy'].textContent, /spam/);
  assert.equal(p.fields.status.textContent, '');
});
test('simultaneous signup flows use separate cache entries and auto-confirm only the matching flow', async () => {
  const cache = new Map();
  const first = await page({ signup: true, cache });
  const secondEmail = 'second@example.invalid';
  const second = await page({ signup: true, cache, expectedEmail: secondEmail });
  await submit(first.fields.account);
  await submit(second.fields.account);
  const a = new URL(first.sent[0].url);
  const b = new URL(second.sent[0].url);
  assert.notEqual(a.searchParams.get('signupId'), b.searchParams.get('signupId'));
  assert.match(a.searchParams.get('signupId'), /^[a-f0-9]{32}$/);
  assert.equal(a.href.includes(encodeURIComponent(email)), false);
  assert.equal(cache.size, 2);
  a.searchParams.set('oobCode', 'first');
  b.searchParams.set('oobCode', 'second');
  const firstResult = await page({ url: a.href, cache });
  assert.equal(firstResult.fields['password-setup'].hidden, false);
  assert.equal(firstResult.auth.currentUser, null);
  assert.equal(cache.size, 1);
  const secondResult = await page({ url: b.href, cache, expectedEmail: secondEmail });
  assert.equal(secondResult.fields['password-setup'].hidden, false);
  assert.equal(cache.size, 0);
});
test('another browser cannot auto-confirm from URL alone; email is required', async () => {
  const p = await page({ url: confirmationUrl + '&signupId=' + 'a'.repeat(32) + '&email=' + encodeURIComponent(email) });
  assert.equal(p.fields['signup-confirm'].hidden, false);
  assert.equal(p.fields['password-setup'].hidden, true);
  assert.deepEqual(p.actions, []);
  await submit(p.fields['signup-confirm-form']);
  assert.equal(p.fields['password-setup'].hidden, false);
});

test('the account-only Hosting site sends a signed-in reader to the dashboard', async () => {
  const p = await page({ accountHosting: true });
  await submit(p.fields.account);
  assert.deepEqual(p.redirects, ['/dashboard/']);
});
