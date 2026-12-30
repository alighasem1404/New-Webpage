const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const read = file => readFileSync(join(__dirname, '..', 'login', file), 'utf8');
const html = read('index.html');
const controller = read('account.js').replace(/^import .*$/gm, '').replace('start().catch', 'globalThis.ready = start().catch');
const submit = form => form.onsubmit({ preventDefault() {} });
const email = 'reader@example.invalid';
const password = 'Example123';

test('reader access requires a verified user in the shared session', () => {
  const source = read('firebase-auth.js').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const ctx = {};
  vm.runInNewContext(source, ctx);
  assert.equal(ctx.needsPasswordSetup({ uid: 'reader', emailVerified: false }), true);
  assert.equal(ctx.needsPasswordSetup({ uid: 'reader', emailVerified: true }), false);
  assert.equal(ctx.needsPasswordSetup(null), false);
});

async function page({
  url = 'https://verseluft.com/login/', accountHosting = false, cloudVerified = false,
  existingVerified = true, duplicate = false, sendError, setupError, invalidPolicy = false,
  resetError, googleError, loginError, pending = null, local = new Map()
} = {}) {
  const fields = Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) =>
    [id, { value: '', textContent: '', setAttribute() {}, focus() {}, addEventListener() {}, reportValidity: () => true }]));
  const actions = [], sent = [], redirects = [];
  const auth = { currentUser: null, authStateReady: async () => {} };
  const signup = { currentUser: pending, authStateReady: async () => {} };
  const temp = { currentUser: null };
  function user(uid, emailVerified) {
    return {
      uid, email, emailVerified,
      getIdToken: async force => { assert.equal(force, true); actions.push('refresh-token'); }
    };
  }
  const existingUser = user('reader', existingVerified);
  const newUser = user('new-reader', false);
  if (pending) pending.getIdToken = newUser.getIdToken;

  const sdk = {
    GoogleAuthProvider: class {},
    onAuthStateChanged: (a, notify) => { a.notify = notify; notify(a.currentUser); },
    signInWithPopup: async a => {
      assert.equal(a, temp);
      if (googleError) throw { code: googleError };
      a.currentUser = existingUser;
      actions.push('google');
      return { user: existingUser };
    },
    signOut: async a => { assert.ok([signup, temp].includes(a)); a.currentUser = null; },
    createUserWithEmailAndPassword: async (a, address, temporaryPassword) => {
      assert.equal(a, signup);
      assert.equal(address, email);
      assert.match(temporaryPassword, /^Aa1![a-f0-9]{48}$/);
      if (duplicate) throw { code: 'auth/email-already-in-use' };
      actions.push('create');
      a.currentUser = newUser;
      return { user: newUser };
    },
    sendEmailVerification: async (u, opts) => {
      assert.equal(auth.currentUser, null);
      assert.ok([signup.currentUser, temp.currentUser].includes(u));
      assert.equal(opts.handleCodeInApp, undefined);
      if (sendError) {
        const code = sendError;
        sendError = undefined;
        throw { code };
      }
      sent.push({ uid: u.uid, url: opts.url });
      actions.push('send-verification');
    },
    reload: async u => {
      assert.ok([signup.currentUser, temp.currentUser].includes(u));
      u.emailVerified = cloudVerified;
      actions.push('reload');
    },
    updatePassword: async (u, value) => {
      assert.equal(u, signup.currentUser);
      assert.equal(u.emailVerified, true);
      assert.equal(value, password);
      if (setupError) throw { code: setupError };
      actions.push('set-password');
    },
    updateProfile: async (u, data) => {
      assert.equal(auth.currentUser, null);
      assert.ok(u.emailVerified);
      u.displayName = data.displayName;
      actions.push(['name', data.displayName]);
    },
    updateCurrentUser: async (a, u) => {
      assert.equal(a, auth);
      assert.equal(u.emailVerified, true);
      a.currentUser = u;
      actions.push('publish');
      a.notify?.(u);
    },
    validatePassword: async () => ({ isValid: !invalidPolicy }),
    sendPasswordResetEmail: async (a, address, opts) => {
      assert.equal(a, auth);
      assert.equal(address, email);
      assert.equal(new URL(opts.url).origin, location.origin);
      if (resetError) throw { code: resetError };
      actions.push('reset');
    },
    signInWithEmailAndPassword: async (a, address, value) => {
      assert.equal(a, temp);
      assert.equal(address, email);
      assert.equal(value, password);
      if (loginError) throw { code: loginError };
      a.currentUser = existingUser;
      actions.push('login');
      return { user: existingUser };
    }
  };
  const location = new URL(url);
  location.replace = target => redirects.push(target);
  const ctx = {
    location, URL, URLSearchParams, console, crypto: webcrypto,
    localStorage: { getItem: key => local.get(key), setItem: (key, value) => local.set(key, value), removeItem: key => local.delete(key) },
    document: {
      getElementById: id => fields[id],
      querySelectorAll: () => [],
      querySelector: selector => accountHosting && selector === 'meta[name="verseluft-account-hosting"]' ? {} : null
    },
    history: { replaceState: () => actions.push('clean-url') },
    sessionStorage: { getItem: () => null, removeItem() {} },
    firebaseConfig: { apiKey: 'mock', authDomain: 'mock', projectId: 'mock' },
    getBookPath: () => null, needsPasswordSetup: u => Boolean(u && !u.emailVerified),
    loadAuth: async () => ({ auth, sdk, verificationAuth: () => temp, signupAuth: () => signup, userData: {} })
  };

  vm.runInNewContext(controller, ctx);
  await ctx.ready;
  assert.doesNotMatch(fields.status.textContent, /could not load/);
  const signUp = async () => {
    fields.email.value = email;
    fields.name.value = 'Reader';
    await submit(fields.account);
  };
  const logIn = async () => {
    fields.email.value = email;
    fields.password.value = password;
    await submit(fields.account);
  };
  const setPassword = async (value = password, confirmation = value) => {
    fields['new-password'].value = value;
    fields['confirm-password'].value = confirmation;
    await submit(fields['password-setup-form']);
  };
  return { fields, sent, actions, redirects, auth, signup, temp, signUp, logIn, setPassword,
    verify: () => { cloudVerified = true; } };
}

const signupUrl = 'https://verseluft.com/login/?mode=signup';
const returnUrl = 'https://verseluft.com/login/?signup=new-reader';
const stagedUser = () => ({ uid: 'new-reader', email, emailVerified: false });

test('signup collects only name and email and keeps account out of the reader session', async () => {
  const p = await page({ url: signupUrl });
  assert.equal(p.fields.name.required, true);
  assert.equal(p.fields.password.disabled, true);
  assert.equal(p.fields['forgot-password'].hidden, true);
  await p.signUp();
  assert.deepEqual(p.actions, ['create', 'send-verification']);
  assert.deepEqual(p.sent, [{ uid: 'new-reader', url: returnUrl }]);
  assert.equal(p.auth.currentUser, null);
  assert.equal(p.fields['verify-wait'].hidden, false);
  assert.equal(p.fields['password-setup'].hidden, true);
  assert.match(p.fields['verification-copy'].textContent, /inbox and spam/);
});

test('localhost returns to the same port and can resend without creating a new account', async () => {
  const p = await page({ url: 'http://localhost:8000/login/?mode=signup' });
  await p.signUp();
  await p.fields['resend-verification'].onclick();
  assert.equal(p.sent.length, 2);
  assert.ok(p.sent.every(message => message.url === 'http://localhost:8000/login/?signup=new-reader'));
  assert.deepEqual(p.actions, ['create', 'send-verification', 'reload', 'send-verification']);
});

test('verification reload and token refresh precede the password and profile update on return', async () => {
  const local = new Map();
  const start = await page({ url: signupUrl, local });
  await start.signUp();
  assert.deepEqual([...local.values()], ['Reader']);

  const p = await page({ url: start.sent[0].url, pending: start.signup.currentUser, cloudVerified: true, local });
  assert.deepEqual(p.actions, ['reload', 'refresh-token']);
  assert.equal(p.fields['password-setup'].hidden, false);
  assert.equal(p.fields['password-setup-recovery'].hidden, true);
  assert.equal(p.auth.currentUser, null);
  await p.setPassword();
  assert.deepEqual(p.actions, ['reload', 'refresh-token', 'set-password', ['name', 'Reader'], 'refresh-token', 'publish']);
  assert.equal(p.auth.currentUser.uid, start.signup.currentUser.uid);
  assert.equal(p.signup.currentUser, null);
  assert.equal(local.size, 0);
  assert.deepEqual(p.redirects, ['/']);
});

test('checking verification in the original tab requires server confirmation', async () => {
  const p = await page({ url: signupUrl });
  await p.signUp();
  await p.fields['check-verification'].onclick();
  assert.equal(p.fields['password-setup'].hidden, true);
  assert.match(p.fields.status.textContent, /open the verification link/i);
  p.verify();
  await p.fields['check-verification'].onclick();
  assert.equal(p.fields['password-setup'].hidden, false);
  assert.equal(p.auth.currentUser, null);
});

test('weak, mismatched and project-policy-invalid passwords never publish the reader session', async () => {
  const options = { url: returnUrl, cloudVerified: true };
  const p = await page({ ...options, pending: stagedUser() });
  for (const weak of ['weak', 'lowercase1', 'UPPERCASE1', 'NoNumbers']) {
    await p.setPassword(weak);
    assert.match(p.fields.status.textContent, /requirements/);
  }
  await p.setPassword(password, 'Different123');
  assert.match(p.fields.status.textContent, /do not match/);
  const invalid = await page({ ...options, invalidPolicy: true, pending: stagedUser() });
  await invalid.setPassword();
  assert.match(invalid.fields.status.textContent, /requirements/);
  for (const page of [p, invalid]) {
    assert.equal(page.auth.currentUser, null);
    assert.equal(page.actions.includes('set-password'), false);
  }
});

test('duplicate signup shows the same inbox screen and points to explicit password recovery', async () => {
  const fresh = await page({ url: signupUrl });
  const duplicate = await page({ url: signupUrl, duplicate: true });
  for (const p of [fresh, duplicate]) await p.signUp();
  for (const field of ['heading', 'verification-copy', 'status']) {
    assert.equal(duplicate.fields[field].textContent, fresh.fields[field].textContent);
  }
  await duplicate.fields['resend-verification'].onclick();
  assert.deepEqual(duplicate.sent, []);
  assert.equal(duplicate.auth.currentUser, null);
  assert.equal(duplicate.fields['back-to-login'].textContent, 'Use Forgot password');
  await duplicate.fields['back-to-login'].onclick();
  assert.equal(duplicate.fields['forgot-password'].hidden, false);
  assert.equal(duplicate.fields.email.value, email);
  assert.match(duplicate.fields.status.textContent, /Forgot password/);
  await duplicate.fields['forgot-password'].onclick();
  assert.ok(duplicate.actions.includes('reset'));
});

test('missing or different signup session goes to recovery without using email from the link', async () => {
  for (const pending of [null, { uid: 'other-reader', email: 'other@example.invalid', emailVerified: true }]) {
    const p = await page({ url: returnUrl + '&email=' + encodeURIComponent(email), pending });
    assert.equal(p.fields['password-setup'].hidden, true);
    assert.equal(p.fields['forgot-password'].hidden, false);
    assert.equal(p.fields.email.value, '');
    assert.match(p.fields.status.textContent, /Forgot password/);
    assert.equal(p.auth.currentUser, null);
    assert.deepEqual(p.actions, ['clean-url']);
  }
});

test('recent-login and expired-token errors lead to reset with the signup email prefilled', async () => {
  for (const setupError of ['auth/requires-recent-login', 'auth/user-token-expired']) {
    const p = await page({ url: returnUrl, pending: stagedUser(), cloudVerified: true, setupError });
    await p.setPassword();
    assert.equal(p.fields['password-setup'].hidden, true);
    assert.equal(p.fields['forgot-password'].hidden, false);
    assert.equal(p.fields.email.value, email);
    assert.match(p.fields.status.textContent, /expired.*Forgot password/);
    assert.equal(p.signup.currentUser, null);
    assert.equal(p.auth.currentUser, null);
    assert.deepEqual(p.redirects, []);
  }
});

test('network and quota errors keep the same account and allow the verification email to be retried', async () => {
  for (const [sendError, message] of [['auth/network-request-failed', /connection/], ['auth/quota-exceeded', /sending limit/]]) {
    const p = await page({ url: signupUrl, sendError });
    await p.signUp();
    assert.equal(p.signup.currentUser.uid, 'new-reader');
    assert.equal(p.auth.currentUser, null);
    assert.match(p.fields.status.textContent, message);
    await p.fields['resend-verification'].onclick();
    assert.equal(p.sent.length, 1);
    assert.deepEqual(p.actions, ['create', 'reload', 'send-verification']);
  }
});

test('verified password login retains the UID and redirects without sending email', async () => {
  for (const accountHosting of [false, true]) {
    const p = await page({ accountHosting });
    assert.equal(p.fields.name.required, false);
    assert.equal(p.fields.password.required, true);
    assert.equal(p.fields['forgot-password'].hidden, false);
    await p.logIn();
    assert.deepEqual(p.actions, ['login', 'refresh-token', 'publish']);
    assert.deepEqual(p.sent, []);
    assert.equal(p.auth.currentUser.uid, 'reader');
    assert.deepEqual(p.redirects, [accountHosting ? '/dashboard/' : '/']);
  }
});

test('unverified password login can resend verification only on explicit request', async () => {
  const p = await page({ existingVerified: false });
  await p.logIn();
  assert.equal(p.auth.currentUser, null);
  assert.deepEqual(p.sent, []);
  assert.equal(p.fields['verify-wait'].hidden, false);
  await p.fields['resend-verification'].onclick();
  assert.deepEqual(p.sent, [{ uid: 'reader', url: 'https://verseluft.com/login/?verified=1' }]);
  await p.fields['back-to-login'].onclick();
  assert.equal(p.temp.currentUser, null);
  assert.equal(p.fields.guest.hidden, false);
});

test('Google sends no email and only publishes a successful verified sign-in', async () => {
  const p = await page();
  await p.fields.google.onclick();
  assert.deepEqual(p.actions, ['google', 'refresh-token', 'publish']);
  assert.equal(p.auth.currentUser.uid, 'reader');
  assert.deepEqual(p.sent, []);
  assert.deepEqual(p.redirects, ['/']);
  for (const options of [{ existingVerified: false }, { googleError: 'auth/popup-closed-by-user' }]) {
    const p = await page(options);
    await p.fields.google.onclick();
    assert.equal(p.auth.currentUser, null);
    assert.deepEqual(p.sent, []);
    assert.deepEqual(p.redirects, []);
  }
});

test('forgot password has the same response for existing and unknown addresses', async () => {
  const known = await page();
  const unknown = await page({ resetError: 'auth/user-not-found' });
  for (const p of [known, unknown]) {
    p.fields.email.value = email;
    await p.fields['forgot-password'].onclick();
  }
  assert.deepEqual(known.actions, ['reset']);
  assert.deepEqual(unknown.actions, []);
  assert.equal(known.fields.status.textContent, unknown.fields.status.textContent);
});

test('old email sign-in links lead to recovery and incorrect login sends no email', async () => {
  const legacy = await page({ url: 'https://verseluft.com/login/?mode=signIn&oobCode=old' });
  assert.match(legacy.fields.status.textContent, /Forgot password/);
  assert.deepEqual(legacy.actions, ['clean-url']);
  assert.deepEqual(legacy.redirects, []);
  const p = await page({ loginError: 'auth/invalid-credential' });
  await p.logIn();
  assert.equal(p.fields.status.textContent, 'Incorrect email or password.');
  assert.deepEqual(p.sent, []);
  assert.equal(p.auth.currentUser, null);
});
