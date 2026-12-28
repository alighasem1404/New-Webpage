import { firebaseConfig } from './firebase-config.js';
import { loadAuth, markPasswordSetup, needsPasswordSetup } from './firebase-auth.js?v=20261220';
import { getBookPath, setBookSaved } from '/profile/reader-storage.js';

const byId = id => document.getElementById(id);
const form = byId('account');
const status = byId('status');
const pendingEmailKey = 'verseluft_pending_email';
const pendingNameKey = 'verseluft_pending_name';
const pendingBookKey = 'verseluft_pending_book';
const pendingSignupKey = 'verseluft_pending_signup';
const pendingGoogleKey = 'verseluft_pending_google';
let registering = false;
let step = 'guest';

function readPending(key) {
  try { return localStorage.getItem(key) || ''; }
  catch { return ''; }
}

function savePending(id, email, name, book) {
  try {
    localStorage.removeItem(pendingSignupKey);
    localStorage.setItem(pendingEmailKey, email);
    localStorage.setItem(pendingNameKey, name);
    localStorage.setItem(pendingBookKey, book || '');
    localStorage.setItem(pendingSignupKey, id);
  } catch {
    // Email confirmation works on browsers and devices without local storage.
  }
}

function clearPending() {
  try {
    for (const key of [pendingSignupKey, pendingEmailKey, pendingNameKey, pendingBookKey]) localStorage.removeItem(key);
  } catch { /* Nothing else needs clearing if storage is blocked. */ }
}

function showStep(next) {
  step = next;
  byId('guest').hidden = next !== 'guest';
  byId('google-wait').hidden = next !== 'google-wait';
  byId('email-link-form').hidden = next !== 'link';
  byId('password-setup-form').hidden = next !== 'password';
  byId('lookup-retry').hidden = next !== 'lookup';
  byId('cancel-setup').hidden = next !== 'password' && next !== 'lookup';
}

function setMode(create) {
  registering = create;
  showStep('guest');
  byId('name-row').hidden = !create;
  byId('name').required = create;
  byId('login-password-row').hidden = create;
  byId('password').required = !create;
  byId('forgot-password').hidden = create;
  byId('password').value = '';
  byId('heading').textContent = create ? 'Sign up' : 'Log in';
  byId('submit').textContent = create ? 'Send verification link' : 'Log in';
  byId('signup').setAttribute('aria-pressed', String(create));
  byId('login').setAttribute('aria-pressed', String(!create));
  status.textContent = '';
}

// Firebase uses the "password" provider ID for email-link credentials too.
// For existing users, check the authenticated account's password timestamp.
async function hasLinkedPassword(user, sdk, credential) {
  if (sdk.getAdditionalUserInfo(credential)?.isNewUser) return false;
  if (!user.providerData.some(provider => provider.providerId === 'password')) return false;
  const response = await fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(firebaseConfig.apiKey),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: await user.getIdToken() }),
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(10000)
    }
  );
  if (!response.ok) throw new Error('Unable to check password status.');
  const account = (await response.json()).users?.find(entry => entry.localId === user.uid);
  if (!account) throw new Error('Unable to find signed-in account.');
  return Number(account.passwordUpdatedAt) > 0;
}

async function start() {
  if (location.hostname === '127.0.0.1') {
    const localUrl = new URL(location.href);
    localUrl.hostname = 'localhost';
    location.replace(localUrl.href);
    return;
  }

  const params = new URLSearchParams(location.search);
  setMode(params.get('mode') === 'signup');
  byId('signup').onclick = () => setMode(true);
  byId('login').onclick = () => setMode(false);

  if (!firebaseConfig.apiKey || !firebaseConfig.authDomain || !firebaseConfig.projectId) {
    status.textContent = 'Sign-in is unavailable until Firebase is configured.';
    return;
  }

  const { auth, sdk, verificationAuth, userData } = await loadAuth();
  let book = getBookPath(params.get('book') ?? '');
  let emailLink = sdk.isSignInWithEmailLink(auth, location.href) ? location.href : '';
  const googleLink = Boolean(emailLink && params.get('flow') === 'google');
  let busy = false;
  let pendingUser = null;
  let pendingCredential = null;
  let googleRequest = null;

  function openDashboard(user) {
    markPasswordSetup(user, false);
    try {
      const pending = JSON.parse(sessionStorage.getItem('verseluft.pendingBookmark') || 'null');
      const pendingPath = pending?.path && getBookPath(pending.path);
      if (pending?.id && pending?.title && pendingPath && (!book || pendingPath === book)) {
        const entry = { id: String(pending.id), title: String(pending.title), author: String(pending.author || ''), path: pendingPath };
        setBookSaved(user.uid, entry, true);
        void userData.saveBookForUser(user.uid, entry.id, entry).catch(error => console.warn('Favorite sync failed:', error.code || error.message));
      }
      sessionStorage.removeItem('verseluft.pendingBookmark');
    } catch (error) {
      console.warn('Could not save the pending favorite:', error.code || error.message);
    }
    showStep('redirecting');
    location.replace('/');
  }

  function showEmailConfirmation(email = '') {
    showStep('link');
    byId('heading').textContent = 'Verify your email';
    byId('link-email').value = email;
  }

  function showPasswordSetup(user) {
    pendingUser = user;
    showStep('password');
    status.textContent = '';
    byId('heading').textContent = 'Create your password';
    byId('new-password').required = true;
    byId('confirm-password').required = true;
    byId('new-password').value = '';
    byId('confirm-password').value = '';
    updatePasswordChecks('');
  }

  function updatePasswordChecks(value) {
    const checks = {
      length: value.length >= 8,
      upper: /[A-Z]/.test(value),
      lower: /[a-z]/.test(value),
      number: /[0-9]/.test(value)
    };
    document.querySelectorAll('[data-password-check]').forEach(item => {
      const met = checks[item.dataset.passwordCheck];
      item.classList.toggle('is-met', met);
      item.setAttribute('aria-label', `${item.textContent.trim()}${met ? ', met' : ', not met'}`);
    });
  }

  function syncPasswordSetup() {
    const user = auth.currentUser;
    if (!user || user.uid !== pendingUser?.uid) {
      byId('password-setup-form').reset();
      pendingUser = null;
      setMode(false);
      status.textContent = 'Your sign-in changed. Sign in again to continue.';
      return false;
    }
    if (!needsPasswordSetup(user)) {
      byId('password-setup-form').reset();
      openDashboard(user);
      return false;
    }
    return true;
  }

  function removeEmailLink() {
    emailLink = '';
    const url = new URL('/login/', location.origin);
    if (book) url.searchParams.set('book', book);
    history.replaceState(null, '', url.pathname + url.search);
  }

  const messages = {
    'auth/invalid-credential': 'The email address or password is incorrect. Check both and try again. If you have not set a password yet, choose Sign up to continue by email.',
    'auth/user-not-found': 'The email address or password is incorrect. Check both and try again. If you have not set a password yet, choose Sign up to continue by email.',
    'auth/wrong-password': 'The email address or password is incorrect. Check both and try again. If you have not set a password yet, choose Sign up to continue by email.',
    'auth/invalid-email': 'Enter the email address you used to request the link.',
    'auth/expired-action-code': 'This verification link has expired. Request a new link.',
    'auth/invalid-action-code': 'This link is invalid, already used, or does not match your email. Try again or request a new link.',
    'auth/weak-password': 'Choose a stronger password.',
    'auth/password-does-not-meet-requirements': 'Use a password that meets the requirements shown above.',
    'auth/network-request-failed': 'Could not reach the sign-in service. Check your connection and try again.',
    'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
    'auth/unauthorized-domain': 'Google sign-in is unavailable on this site address.',
    'auth/unauthorized-continue-uri': 'This site address is not authorized for email links.',
    'auth/operation-not-allowed': 'This sign-in method is currently unavailable.',
    'auth/account-exists-with-different-credential': 'Sign in using the method you originally used for this email.',
    'auth/popup-blocked': 'Allow pop-ups to continue with Google.',
    'auth/popup-closed-by-user': 'Google sign-in was closed.',
    'auth/user-mismatch': 'This link does not match the Google account. Start again with Google.',
    'auth/missing-email': 'Choose a Google account with an email address.',
    'auth/requires-recent-login': 'For your security, sign out and request a fresh email link to set your password.'
  };

  async function run(action, pendingMessage = '') {
    if (busy) return;
    busy = byId('controls').disabled = true;
    status.textContent = pendingMessage;
    try {
      await action();
    } catch (error) {
      status.textContent = messages[error.code] || 'Unable to complete this request. Please try again.';
    } finally {
      busy = false;
      if (step !== 'redirecting') byId('controls').disabled = false;
    }
  }

  // Never try a different tab's email address against this single-use link.
  function matchesSignupRequest() {
    return !googleLink && (params.get('request') || '') === readPending(pendingSignupKey);
  }

  function savedGoogleRequest() {
    try {
      const request = JSON.parse(readPending(pendingGoogleKey));
      if (request?.id && request.id === params.get('request') && typeof request.email === 'string') return request;
    } catch { /* On another device, ask for the email address instead. */ }
    return null;
  }

  function clearGoogleRequest(id) {
    try {
      if (JSON.parse(readPending(pendingGoogleKey))?.id === id) localStorage.removeItem(pendingGoogleKey);
    } catch { /* Storage is optional. */ }
  }

  async function sendGoogleLink(request) {
    const url = new URL('/login/', location.origin);
    url.searchParams.set('flow', 'google');
    url.searchParams.set('request', request.id);
    await sdk.sendSignInLinkToEmail(auth, request.email, { url: url.href, handleCodeInApp: true });
    try { localStorage.setItem(pendingGoogleKey, JSON.stringify(request)); } catch { /* Manual email entry works. */ }
    googleRequest = request;
    byId('heading').textContent = 'Check your email';
    byId('google-email').textContent = request.email;
    showStep('google-wait');
    status.textContent = '';
  }

  async function finishVerification() {
    const { user } = pendingCredential;
    let ready;
    try {
      ready = googleLink || await hasLinkedPassword(user, sdk, pendingCredential);
      markPasswordSetup(user, !ready);
      await sdk.updateCurrentUser(auth, user);
    } catch {
      showStep('lookup');
      byId('heading').textContent = 'Finish signing in';
      status.textContent = '';
      return;
    }
    pendingCredential = null;
    await sdk.signOut(verificationAuth());
    if (ready) openDashboard(user);
    else showPasswordSetup(auth.currentUser);
    status.textContent = '';
  }

  async function completeEmailLink(email) {
    const request = googleLink ? savedGoogleRequest() : null;
    const matches = matchesSignupRequest() && readPending(pendingEmailKey).trim().toLowerCase() === email.toLowerCase();
    const name = matches ? readPending(pendingNameKey).trim() : '';
    const savedBook = getBookPath(request?.book || (matches ? readPending(pendingBookKey) : ''));
    const temp = verificationAuth();
    const credential = await sdk.signInWithEmailLink(temp, email, emailLink);
    const { user } = credential;
    // A flow parameter alone must never skip password setup.
    if (googleLink && (!user.providerData.some(p => p.providerId === 'google.com') ||
        (request && request.uid !== user.uid))) {
      await sdk.signOut(temp);
      throw Object.assign(new Error(), { code: 'auth/user-mismatch' });
    }
    pendingCredential = credential;
    if (savedBook) book = savedBook;
    if (matches && matchesSignupRequest()) clearPending();
    if (request) clearGoogleRequest(request.id);
    removeEmailLink();

    let nameSaved = true;
    if (name && sdk.getAdditionalUserInfo(credential)?.isNewUser === true && !user.displayName) {
      try { await sdk.updateProfile(user, { displayName: name }); }
      catch { nameSaved = false; }
    }
    await finishVerification();
    if (!nameSaved && step === 'password') status.textContent = 'You can complete your name on the dashboard.';
  }

  byId('google').onclick = () => run(async () => {
    const temp = verificationAuth();
    let request;
    try {
      const { user } = await sdk.signInWithPopup(temp, new sdk.GoogleAuthProvider());
      if (!user.email) throw Object.assign(new Error(), { code: 'auth/missing-email' });
      request = { id: crypto.randomUUID(), uid: user.uid, email: user.email, book };
    } finally {
      if (temp.currentUser) await sdk.signOut(temp);
    }
    status.textContent = 'Sending your sign-in link.';
    await sendGoogleLink(request);
  }, 'Continue in the Google sign-in window. Close it to return to this form.');

  byId('resend-google').onclick = () => run(async () => {
    await sendGoogleLink(googleRequest);
    status.textContent = 'A new link is on its way. Open the latest email.';
  }, 'Sending a new link.');
  byId('cancel-google').onclick = () => {
    clearGoogleRequest(googleRequest.id);
    googleRequest = null;
    setMode(false);
  };

  byId('forgot-password').onclick = () => {
    const email = byId('email');
    email.value = email.value.trim();
    status.textContent = '';
    if (!email.reportValidity()) return;
    run(async () => {
      try {
        await sdk.sendPasswordResetEmail(auth, email.value);
      } catch (error) {
        if (error.code !== 'auth/user-not-found') throw error;
      }
      status.textContent = 'If an account exists for that email, you’ll receive a password reset link.';
    }, 'Requesting a password reset link…');
  };

  form.onsubmit = event => {
    event.preventDefault();
    const email = byId('email').value.trim();
    const name = byId('name').value.trim();
    if (registering && !name) {
      status.textContent = 'Enter your name.';
      byId('name').focus();
      return;
    }
    run(async () => {
      if (registering) {
        const request = crypto.randomUUID();
        const url = new URL('/login/', location.origin);
        url.searchParams.set('request', request);
        await sdk.sendSignInLinkToEmail(auth, email, {
          url: url.href,
          handleCodeInApp: true
        });
        savePending(request, email, name, book);
        status.textContent = 'Check your inbox and spam folder. If you already have a Verseluft account, open the link to sign in. If you’re new, the link will verify your email and continue setting up your account.';
      } else {
        const { user } = await sdk.signInWithEmailAndPassword(auth, email, byId('password').value);
        byId('password').value = '';
        openDashboard(user);
      }
    }, registering ? 'Sending your verification link…' : 'Logging in…');
  };

  byId('email-link-form').onsubmit = event => {
    event.preventDefault();
    run(() => completeEmailLink(byId('link-email').value.trim()), 'Verifying your email…');
  };

  byId('new-link').onclick = () => {
    if (googleLink) {
      clearGoogleRequest(params.get('request'));
      removeEmailLink();
      setMode(false);
      status.textContent = 'Choose Continue with Google to request a fresh link.';
      return;
    }
    const email = byId('link-email').value.trim();
    const matches = matchesSignupRequest() && readPending(pendingEmailKey).toLowerCase() === email.toLowerCase();
    const name = matches ? readPending(pendingNameKey) : '';
    if (matches) clearPending();
    removeEmailLink();
    setMode(true);
    byId('email').value = email;
    byId('name').value = name;
    status.textContent = 'Request a fresh verification link below.';
  };

  byId('password-setup-form').onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const user = auth.currentUser;
      if (!syncPasswordSetup()) return;
      const password = byId('new-password').value;
      if (password !== byId('confirm-password').value) {
        status.textContent = 'The passwords do not match.';
        return;
      }
      if (password.length < 8 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
        status.textContent = byId('password-requirements').textContent;
        return;
      }
      const validation = await sdk.validatePassword(auth, password);
      if (!syncPasswordSetup()) return;
      if (!validation.isValid) {
        status.textContent = 'Use a password that meets the requirements shown above.';
        return;
      }
      await sdk.updatePassword(user, password);
      byId('password-setup-form').reset();
      openDashboard(user);
    }, 'Saving your password…');
  };

  byId('new-password').addEventListener('input', event => updatePasswordChecks(event.currentTarget.value));

  byId('retry-lookup').onclick = () => run(finishVerification, 'Checking your account.');
  byId('cancel-setup').onclick = () => run(async () => {
    if (pendingCredential) await sdk.signOut(verificationAuth());
    else await sdk.signOut(auth);
    pendingCredential = null;
    pendingUser = null;
    byId('password-setup-form').reset();
    setMode(false);
  }, 'Signing out…');

  // Decide whether a link is being completed before installing the observer.
  // The sign-in callback otherwise fires before the password step appears.
  const savedEmail = googleLink ? savedGoogleRequest()?.email :
    (matchesSignupRequest() ? readPending(pendingEmailKey) : '');
  if (emailLink) showEmailConfirmation(savedEmail);

  // Verification links often open in a second tab. Retire the original
  // password form once setup finishes there, even if the uid never changes.
  window.addEventListener('storage', event => {
    if (step === 'password' && !busy && event.newValue === null) syncPasswordSetup();
  });
  sdk.onAuthStateChanged(auth, user => {
    if (!busy && step === 'password' && user?.uid !== pendingUser?.uid) {
      syncPasswordSetup();
      return;
    }
    if (busy || (step !== 'guest' && step !== 'google-wait')) return;
    if (user) {
      if (needsPasswordSetup(user)) showPasswordSetup(user);
      else openDashboard(user);
    }
    byId('controls').disabled = step === 'redirecting';
  });

  status.textContent = '';
  if (emailLink) {
    if (savedEmail) await run(() => completeEmailLink(savedEmail.trim()), 'Verifying your email.');
    else {
      byId('controls').disabled = false;
      byId('link-email').focus();
    }
  }
}

start().catch(() => { status.textContent = 'Sign-in could not load. Refresh to try again.'; });

