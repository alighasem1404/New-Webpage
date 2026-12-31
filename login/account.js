import { firebaseConfig } from './firebase-config.js';
import { loadAuth, needsPasswordSetup } from './firebase-auth.js?v=20261220';
import { trackNewYearGift } from './new-year-gift.js';
import { getBookPath, setBookSaved } from '/profile/reader-storage.js';

const byId = id => document.getElementById(id);
const form = byId('account');
const status = byId('status');
let registering = false;
let step = 'guest';

function showStep(next) {
  step = next;
  byId('guest').hidden = next !== 'guest';
  byId('verify-wait').hidden = !['verification', 'signup-wait'].includes(next);
  byId('signup-confirm').hidden = next !== 'signup-confirm';
  byId('password-setup').hidden = next !== 'password-setup';
  byId('check-verification').hidden = next === 'signup-wait';
  byId('resend-verification').hidden = false;
}

function passwordChecks(value) {
  return { length: value.length >= 8, upper: /[A-Z]/.test(value), lower: /[a-z]/.test(value), number: /[0-9]/.test(value) };
}

function updatePasswordChecks(value) {
  const checks = passwordChecks(value);
  document.querySelectorAll('[data-password-check]').forEach(item => {
    const met = checks[item.dataset.passwordCheck];
    item.classList.toggle('is-met', met);
    item.setAttribute('aria-label', item.textContent.trim() + (met ? ', met' : ', not met'));
  });
}

function setMode(create) {
  registering = create;
  showStep('guest');
  byId('name-row').hidden = !create;
  byId('name').required = create;
  byId('login-password-row').hidden = create;
  byId('password').required = !create;
  byId('password').disabled = create;
  byId('password').autocomplete = 'current-password';
  byId('password-requirements').hidden = true;
  byId('forgot-password').hidden = create;
  byId('password').value = '';
  byId('confirm-password').value = '';
  byId('new-password').value = '';
  byId('heading').textContent = create ? 'Sign up' : 'Log in';
  byId('submit').textContent = create ? 'Send confirmation link' : 'Log in';
  byId('signup').setAttribute('aria-pressed', String(create));
  byId('login').setAttribute('aria-pressed', String(!create));
  updatePasswordChecks('');
  status.textContent = '';
}

const messages = {
  'auth/email-already-in-use': 'This email is already registered.',
  'auth/invalid-credential': 'Incorrect email or password.',
  'auth/user-not-found': 'Incorrect email or password.',
  'auth/wrong-password': 'Incorrect email or password.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/weak-password': 'Choose a stronger password.',
  'auth/password-does-not-meet-requirements': 'Use a password that meets the requirements shown.',
  'auth/network-request-failed': 'Could not reach the sign-in service. Check your connection and try again.',
  'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
  'auth/unauthorized-domain': 'Google sign-in is unavailable on this site address.',
  'auth/unauthorized-continue-uri': 'This site address is not authorized for email verification.',
  'auth/operation-not-allowed': 'This sign-in method is currently unavailable.',
  'auth/account-exists-with-different-credential': 'Log in using the method you originally used for this email.',
  'auth/popup-blocked': 'Allow pop-ups to continue with Google.',
  'auth/popup-closed-by-user': 'Google sign-in was closed.',
  'auth/invalid-action-code': 'This link is invalid or has already been used.',
  'auth/expired-action-code': 'This link has expired. Use Forgot password to recover your account.',
  'auth/user-disabled': 'This account is unavailable. Contact support.'
};

async function start() {
  if (location.hostname === '127.0.0.1') {
    const localUrl = new URL(location.href);
    localUrl.hostname = 'localhost';
    location.replace(localUrl.href);
    return;
  }
  const params = new URLSearchParams(location.search);
  const book = getBookPath(params.get('book') ?? '');
  setMode(params.get('mode') === 'signup');
  byId('signup').onclick = () => setMode(true);
  byId('login').onclick = () => setMode(false);
  const newPassword = byId('new-password');
  newPassword.addEventListener('focus', () => { byId('password-requirements').hidden = false; byId('password-hint').hidden = true; });
  newPassword.addEventListener('input', event => {
    byId('password-requirements').hidden = false;
    byId('password-hint').hidden = true;
    updatePasswordChecks(event.currentTarget.value);
  });
  if (!firebaseConfig.apiKey || !firebaseConfig.authDomain || !firebaseConfig.projectId) {
    status.textContent = 'Sign-in is unavailable until Firebase is configured.';
    return;
  }

  const { auth, sdk, verificationAuth, userData } = await loadAuth();
  const temp = verificationAuth();
  let busy = false;
  let reservedSignup = null;
  let confirmedSignup = null;
  const signupMarker = 'confirm-signup-v2';
  const link = location.href;
  const cachePrefix = 'verseluft.signup.flow.';
  const flowPattern = /^[a-f0-9]{32}$/;
  function signupContinuation() {
    if (params.get('flow') === signupMarker) return params;
    try {
      const continuation = new URL(params.get('continueUrl') || '');
      if (continuation.origin === location.origin && continuation.pathname === '/login/'
          && continuation.searchParams.get('flow') === signupMarker) return continuation.searchParams;
    } catch {}
    return null;
  }
  const continuation = signupContinuation();
  const incomingFlow = continuation?.get('signupId') || '';
  function rememberSignup(id, email) {
    try {
      localStorage.setItem(cachePrefix + id, JSON.stringify({ email, expires: Date.now() + 86400000 }));
    } catch {}
  }
  function rememberedSignup() {
    if (!flowPattern.test(incomingFlow)) return '';
    try {
      const key = cachePrefix + incomingFlow;
      const entry = JSON.parse(localStorage.getItem(key) || 'null');
      if (entry && typeof entry.email === 'string' && entry.expires > Date.now()) return entry.email;
      localStorage.removeItem(key);
    } catch {}
    return '';
  }
  function cleanLink() {
    const url = new URL('/login/', location.origin);
    if (book) url.searchParams.set('book', book);
    history.replaceState(null, '', url.pathname + url.search);
  }
  function randomTemporaryPassword() {
    return 'Aa1!' + Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  async function sendSignupConfirmation() {
    if (!reservedSignup) throw new Error('No new signup.');
    const url = new URL('/login/', location.origin);
    url.searchParams.set('flow', signupMarker);
    url.searchParams.set('signupId', reservedSignup.flowId);
    if (book) url.searchParams.set('book', book);
    if (temp.currentUser?.uid !== reservedSignup.uid) throw new Error('Signup reservation expired.');
    await sdk.reload(temp.currentUser);
    if (temp.currentUser.emailVerified) throw new Error('Signup already confirmed.');
    await sdk.sendSignInLinkToEmail(temp, reservedSignup.email, { url: url.href, handleCodeInApp: true });
    rememberSignup(reservedSignup.flowId, reservedSignup.email);
    byId('verification-copy').textContent = 'If this address is valid, look for the confirmation link in your inbox or spam (junk) folder. Open it to create your password.';
    status.textContent = '';
    byId('resend-verification').hidden = true;
    reservedSignup = null;
    await sdk.signOut(temp);
  }
  async function confirmSignup(email) {
    // The one-time Firebase link, not a local flag or a polled verified status,
    // is the proof of ownership. Never use an email address from the URL.
    const { user } = await sdk.signInWithEmailLink(temp, email, link);
    if (!user.emailVerified) {
      await sdk.signOut(temp);
      throw new Error('Email must be verified.');
    }
    confirmedSignup = user;
    if (flowPattern.test(incomingFlow)) {
      try { localStorage.removeItem(cachePrefix + incomingFlow); } catch {}
    }
    cleanLink();
    showStep('password-setup');
    byId('heading').textContent = 'Create your password';
    byId('password-requirements').hidden = true;
    byId('password-hint').hidden = false;
    newPassword.value = '';
    byId('confirm-password').value = '';
    status.textContent = '';
  }
  byId('signup-confirm-form').onsubmit = event => {
    event.preventDefault();
    return run(() => confirmSignup(byId('confirmation-email').value.trim()), 'Confirming your email…');
  };
  byId('password-setup-form').onsubmit = event => {
    event.preventDefault();
    return run(async () => {
      const password = newPassword.value;
      if (!confirmedSignup?.emailVerified || temp.currentUser?.uid !== confirmedSignup.uid) throw new Error('Confirmation required.');
      if (!Object.values(passwordChecks(password)).every(Boolean)) {
        byId('password-requirements').hidden = false;
        status.textContent = 'Use a password that meets the requirements shown.';
        return;
      }
      if (password !== byId('confirm-password').value) {
        status.textContent = 'The passwords do not match.';
        return;
      }
      if (!(await sdk.validatePassword(temp, password)).isValid) {
        status.textContent = 'Use a password that meets the requirements shown.';
        return;
      }
      const campaignSignup = await trackNewYearGift(temp, 'prepare', incomingFlow);
      await sdk.updatePassword(confirmedSignup, password);
      newPassword.value = '';
      byId('confirm-password').value = '';
      if (campaignSignup?.attemptId) {
        await trackNewYearGift(temp, 'complete', incomingFlow, campaignSignup.attemptId);
      }
      await publishVerified(confirmedSignup);
    }, 'Creating your password…');
  };

  async function openDashboard(user) {
    if (!user || needsPasswordSetup(user) || step === 'redirecting') return;
    showStep('redirecting');
    try {
      const pending = JSON.parse(sessionStorage.getItem('verseluft.pendingBookmark') || 'null');
      const path = pending?.path && getBookPath(pending.path);
      if (pending?.id && pending?.title && path && (!book || path === book)) {
        const entry = { id: String(pending.id), title: String(pending.title), author: String(pending.author || ''), path };
        try { setBookSaved(user.uid, entry, true); } catch {}
        await userData.saveBookForUser(user.uid, entry.id, entry);
      }
      sessionStorage.removeItem('verseluft.pendingBookmark');
    } catch (error) {
      console.warn('Could not save the pending favorite:', error.code || error.message);
    }
    showStep('redirecting');
    const accountHosting = document.querySelector('meta[name="verseluft-account-hosting"]');
    location.replace(accountHosting ? '/dashboard/' : '/');
  }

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

  // Never publish an unverified password account into the shared reader session.
  async function publishVerified(user) {
    if (!user?.emailVerified) throw new Error('Email must be verified.');
    await user.getIdToken(true);
    await sdk.updateCurrentUser(auth, user);
    await sdk.signOut(temp);
    await openDashboard(auth.currentUser);
  }

  function showVerification(user, message) {
    showStep('verification');
    byId('heading').textContent = 'Verify your email';
    byId('verification-copy').textContent = 'Verify your email address before accessing your account.';
    byId('verify-email').textContent = user.email || '';
    byId('password').value = '';
    byId('confirm-password').value = '';
    status.textContent = message;
  }

  function verificationSettings() {
    const url = new URL('/login/', location.origin);
    url.searchParams.set('verified', '1');
    if (book) url.searchParams.set('book', book);
    return { url: url.href };
  }

  async function sendVerification(user) {
    await sdk.sendEmailVerification(user, verificationSettings());
    status.textContent = 'Verification email sent. Check your inbox and spam folder.';
  }

  byId('resend-verification').onclick = () => run(async () => {
    if (step === 'signup-wait' && reservedSignup) return sendSignupConfirmation();
    const user = temp.currentUser;
    if (!user) { setMode(false); status.textContent = 'Log in to request another verification email.'; return; }
    await sdk.reload(user);
    if (user.emailVerified) { await publishVerified(user); return; }
    await sendVerification(user);
  }, 'Sending verification email…');

  byId('check-verification').onclick = () => run(async () => {
    const user = temp.currentUser;
    if (!user) { setMode(false); return; }
    await sdk.reload(user);
    if (!user.emailVerified) {
      status.textContent = 'Your email is not verified yet. Open the link in your inbox first.';
      return;
    }
    await publishVerified(user);
  }, 'Checking verification…');

  byId('back-to-login').onclick = () => run(async () => {
    await sdk.signOut(temp);
    reservedSignup = null;
    setMode(false);
  });

  byId('google').onclick = () => run(async () => {
    try {
      const result = await sdk.signInWithPopup(temp, new sdk.GoogleAuthProvider());
      const { user } = result;
      if (!user.emailVerified) {
        status.textContent = 'Use a Google account with a verified email address.';
        return;
      }
      if (sdk.getAdditionalUserInfo?.(result)?.isNewUser) await trackNewYearGift(temp, 'google');
      await publishVerified(user);
    } finally {
      if (temp.currentUser) await sdk.signOut(temp);
    }
  }, 'Continue in the Google sign-in window.');

  byId('forgot-password').onclick = () => {
    const email = byId('email');
    email.value = email.value.trim();
    if (!email.reportValidity()) return;
    run(async () => {
      try {
        await sdk.sendPasswordResetEmail(auth, email.value);
      } catch (error) {
        // Do not reveal whether someone else's account exists.
        if (error.code !== 'auth/user-not-found') throw error;
      }
      status.textContent = 'If an account exists for that email, look for a password reset link in your inbox or spam (junk) folder.';
    }, 'Requesting a password reset link…');
  };

  form.onsubmit = event => {
    event.preventDefault();
    const email = byId('email').value.trim();
    const name = byId('name').value.trim();
    const password = byId('password').value;
    if (registering && (!name || name.length > 100)) {
      status.textContent = 'Enter your name (up to 100 characters).';
      byId('name').focus();
      return;
    }
    return run(async () => {
      if (registering) {
        // Reserve the email atomically with Auth. This is intentionally NOT
        // a public Firestore lookup; an existing address gets no signup email.
        // The random credential is never stored, displayed, or published.
        const { user } = await sdk.createUserWithEmailAndPassword(temp, email, randomTemporaryPassword());
        const flowId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
        reservedSignup = { email: user.email || email, uid: user.uid, flowId };
        await trackNewYearGift(temp, 'reserve', flowId);
        showStep('signup-wait');
        byId('heading').textContent = 'Check your email';
        byId('verification-copy').textContent = 'Requesting your confirmation link.';
        byId('verify-email').textContent = user.email || email;
        try { await sdk.updateProfile(user, { displayName: name }); }
        catch { /* The reader can complete the name in Profile if needed. */ }
        // Keep only an in-memory session if transmission fails, so a failed
        // send can be retried from this screen. Never re-send after success.
        await sendSignupConfirmation();
      } else {
        const { user } = await sdk.signInWithEmailAndPassword(temp, email, password);
        byId('password').value = '';
        if (!user.emailVerified) {
          showVerification(user, 'Your email is not verified yet. Open your existing verification link or request a new one.');
          return;
        }
        await publishVerified(user);
      }
    }, registering ? 'Creating your account…' : 'Logging in…');
  };

  if (sdk.isSignInWithEmailLink(auth, link)) {
    if (continuation) {
      showStep('signup-confirm');
      byId('heading').textContent = 'Confirm your email';
      status.textContent = '';
      const remembered = rememberedSignup();
      if (remembered) {
        byId('confirmation-email').value = remembered;
        await run(() => confirmSignup(remembered), 'Confirming your email…');
      }
    } else {
      status.textContent = 'This is an older sign-in link. Log in or reset your password to keep your existing account.';
      cleanLink();
    }
  } else {
    sdk.onAuthStateChanged(auth, user => {
      if (!busy && step === 'guest' && user && !needsPasswordSetup(user)) openDashboard(user);
    });
    if (params.get('verified') === '1' && step === 'guest') {
      status.textContent = 'Log in with your email and password after verifying your email.';
    }
  }
  if (step !== 'redirecting') byId('controls').disabled = false;
}

start().catch(() => { status.textContent = 'Sign-in could not load. Refresh to try again.'; });
