import { firebaseConfig } from './firebase-config.js';
import { loadAuth, needsPasswordSetup } from './firebase-auth.js?v=20261230-email-verification';
import { getBookPath, setBookSaved } from '/profile/reader-storage.js';

const byId = id => document.getElementById(id);
const form = byId('account');
const status = byId('status');
let registering = false;
let step = 'guest';

function showStep(next) {
  step = next;
  byId('guest').hidden = next !== 'guest';
  byId('verify-wait').hidden = next !== 'verification';
  byId('password-setup').hidden = next !== 'password-setup';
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
  byId('submit').textContent = create ? 'Send verification email' : 'Log in';
  byId('signup').setAttribute('aria-pressed', String(create));
  byId('login').setAttribute('aria-pressed', String(!create));
  updatePasswordChecks('');
  status.textContent = '';
}

const messages = {
  'auth/invalid-credential': 'Incorrect email or password.',
  'auth/user-not-found': 'Incorrect email or password.',
  'auth/wrong-password': 'Incorrect email or password.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/weak-password': 'Choose a stronger password.',
  'auth/password-does-not-meet-requirements': 'Use a password that meets the requirements shown.',
  'auth/network-request-failed': 'Could not reach the sign-in service. Check your connection and try again.',
  'auth/quota-exceeded': 'The sign-in service has reached its sending limit. Try again later.',
  'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
  'auth/unauthorized-domain': 'Google sign-in is unavailable on this site address.',
  'auth/unauthorized-continue-uri': 'This site address is not authorized to use account emails.',
  'auth/operation-not-allowed': 'This sign-in method is currently unavailable.',
  'auth/account-exists-with-different-credential': 'Log in using the method you originally used for this email.',
  'auth/popup-blocked': 'Allow pop-ups to continue with Google.',
  'auth/popup-closed-by-user': 'Google sign-in was closed.',
  'auth/invalid-action-code': 'This link is invalid or has already been used.',
  'auth/expired-action-code': 'This link has expired. Use Forgot password to recover your account.',
  'auth/user-disabled': 'This account is unavailable. Contact support.'
};

const signupInbox = 'Check your inbox and spam folder for a verification email. If you already started or cannot continue, use Forgot password.';
const signupRecovery = 'This browser does not have your pending sign-up session. Use Forgot password with the email you signed up with to set your password.';
const signupResent = 'Check your inbox and spam folder for a new verification email.';
const expiredSignup = new Set(['auth/requires-recent-login', 'auth/user-token-expired', 'auth/invalid-user-token']);

function randomTemporaryPassword() {
  return 'Aa1!' + Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
}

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

  const { auth, sdk, verificationAuth, signupAuth, userData } = await loadAuth();
  const temp = verificationAuth();
  const signup = signupAuth();
  let busy = false;
  let verification = null;
  let savedPassword = false;
  let recovering = false;
  const signupNameKey = uid => 'verseluft.signup.name.' + uid;
  let submittedName = null;

  function rememberName(uid, name) {
    submittedName = { uid, name };
    try {
      localStorage.setItem(signupNameKey(uid), name);
    } catch {}
  }

  async function saveSignupName(user) {
    let name = submittedName?.uid === user.uid ? submittedName.name : '';
    try {
      name ||= localStorage.getItem(signupNameKey(user.uid));
    } catch {}
    if (name && !user.displayName) await sdk.updateProfile(user, { displayName: name });
    try { localStorage.removeItem(signupNameKey(user.uid)); } catch {}
    if (submittedName?.uid === user.uid) submittedName = null;
  }

  function loginUrl() {
    const url = new URL('/login/', location.origin);
    if (book) url.searchParams.set('book', book);
    return url;
  }

  function cleanLink() {
    const url = loginUrl();
    history.replaceState(null, '', url.pathname + url.search);
  }

  function showRecovery(email = '', message = signupRecovery) {
    recovering = true;
    setMode(false);
    byId('email').value = email;
    status.textContent = message;
  }

  function showPasswordSetup() {
    showStep('password-setup');
    byId('password-setup-recovery').hidden = true;
    byId('heading').textContent = 'Create your password';
    byId('password-requirements').hidden = true;
    byId('password-hint').hidden = false;
    newPassword.value = '';
    byId('confirm-password').value = '';
    status.textContent = '';
  }

  async function recoverSignup(message) {
    const email = verification?.email;
    if (verification?.uid && signup.currentUser?.uid === verification.uid) await sdk.signOut(signup);
    verification = null;
    cleanLink();
    showRecovery(email, message);
  }

  byId('password-setup-form').onsubmit = event => {
    event.preventDefault();
    return run(async () => {
      const user = signup.currentUser;
      if (!user?.emailVerified || user.uid !== verification?.uid) {
        await recoverSignup();
        return;
      }
      try {
        if (!savedPassword) {
          const password = newPassword.value;
          if (!Object.values(passwordChecks(password)).every(Boolean) || !(await sdk.validatePassword(signup, password)).isValid) {
            byId('password-requirements').hidden = false;
            status.textContent = 'Use a password that meets the requirements shown.';
            return;
          }
          if (password !== byId('confirm-password').value) {
            status.textContent = 'The passwords do not match.';
            return;
          }
          await sdk.updatePassword(user, password);
          savedPassword = true;
        }
        await saveSignupName(user);
        await publishVerified(user, signup);
        newPassword.value = '';
        byId('confirm-password').value = '';
      } catch (error) {
        if (!expiredSignup.has(error.code)) throw error;
        await recoverSignup('Your sign-up session has expired. Use Forgot password to choose a password and log in.');
      }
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
    busy = true;
    byId('controls').setAttribute('aria-busy', 'true');
    status.textContent = pendingMessage;
    try {
      await action();
    } catch (error) {
      status.textContent = messages[error.code] || 'Unable to complete this request. Please try again.';
    } finally {
      busy = false;
      byId('controls').setAttribute('aria-busy', 'false');
    }
  }

  // Never publish an unverified password account into the shared reader session.
  async function publishVerified(user, session = temp) {
    if (!user?.emailVerified) throw new Error('Email must be verified.');
    await user.getIdToken(true);
    if (session.currentUser?.uid !== user.uid) throw new Error('Sign-in session changed.');
    await sdk.updateCurrentUser(auth, user);
    await sdk.signOut(session);
    await openDashboard(auth.currentUser);
  }

  function showVerification(session, user, email, message = '') {
    const isSignup = session === signup;
    verification = { session, uid: user?.uid, email };
    savedPassword = false;
    showStep('verification');
    byId('heading').textContent = isSignup ? 'Check your email' : 'Verify your email';
    byId('verification-copy').textContent = isSignup ? signupInbox : 'Verify your email address before accessing your account.';
    byId('verify-email').textContent = email;
    byId('back-to-login').textContent = isSignup ? 'Use Forgot password' : 'Back to log in';
    byId('password').value = '';
    byId('confirm-password').value = '';
    status.textContent = message;
  }

  async function sendVerification(user, isSignup) {
    const url = loginUrl();
    url.searchParams.set(isSignup ? 'signup' : 'verified', isSignup ? user.uid : '1');
    await sdk.sendEmailVerification(user, { url: url.href });
    status.textContent = isSignup ? '' : 'Verification email sent. Check your inbox and spam folder.';
  }

  async function checkVerification({ resend = false } = {}) {
    const { session, uid, email } = verification;
    const isSignup = session === signup;
    const user = session.currentUser;
    if (!uid) {
      status.textContent = resend ? signupResent : 'Open the verification link, or use Forgot password if you cannot continue.';
      return;
    }
    if (user?.uid !== uid) {
      if (isSignup) await recoverSignup();
      else showRecovery(email, 'Log in again to continue verifying your email.');
      return;
    }
    try {
      await sdk.reload(user);
      if (!user.emailVerified) {
        if (resend) {
          await sendVerification(user, isSignup);
          if (isSignup) status.textContent = signupResent;
        } else {
          status.textContent = 'Open the verification link in your inbox or spam folder, then try again.';
        }
        return;
      }
      if (isSignup) {
        await user.getIdToken(true);
        showPasswordSetup();
      } else {
        await saveSignupName(user);
        await publishVerified(user);
      }
    } catch (error) {
      if (!isSignup || !expiredSignup.has(error.code)) throw error;
      await recoverSignup();
    }
  }

  byId('resend-verification').onclick = () => run(() => checkVerification({ resend: true }), 'Sending verification email…');
  byId('check-verification').onclick = () => run(checkVerification, 'Checking verification…');
  byId('password-setup-recovery').onclick = () => run(() => recoverSignup());

  byId('back-to-login').onclick = () => run(async () => {
    if (verification.session === signup) {
      await recoverSignup();
      return;
    }
    await sdk.signOut(temp);
    verification = null;
    setMode(false);
  });

  byId('google').onclick = () => run(async () => {
    try {
      const { user } = await sdk.signInWithPopup(temp, new sdk.GoogleAuthProvider());
      if (!user.emailVerified) {
        status.textContent = 'Use a Google account with a verified email address.';
        return;
      }
      await publishVerified(user);
    } finally {
      if (temp.currentUser) await sdk.signOut(temp);
    }
  }, 'Continue in the Google sign-in window.');

  byId('forgot-password').onclick = () => {
    const email = byId('email');
    email.value = email.value.trim();
    if (!email.reportValidity()) return;
    return run(async () => {
      try {
        await sdk.sendPasswordResetEmail(auth, email.value, { url: loginUrl().href });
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
        let user;
        try {
          ({ user } = await sdk.createUserWithEmailAndPassword(signup, email, randomTemporaryPassword()));
        } catch (error) {
          if (error.code !== 'auth/email-already-in-use') throw error;
        }
        showVerification(signup, user, email);
        if (user) {
          rememberName(user.uid, name);
          await sendVerification(user, true);
        }
      } else {
        const { user } = await sdk.signInWithEmailAndPassword(temp, email, password);
        byId('password').value = '';
        if (!user.emailVerified) {
          showVerification(temp, user, email, 'Your email is not verified yet. Open your existing verification link or request a new one.');
          return;
        }
        await saveSignupName(user);
        await publishVerified(user);
      }
    }, registering ? 'Creating your account…' : 'Logging in…');
  };

  await Promise.all([auth.authStateReady(), signup.authStateReady()]);
  const returningUid = params.get('signup');
  const pending = signup.currentUser;
  if (params.get('mode') === 'signIn' || params.get('flow') === 'confirm-signup-v2') {
    cleanLink();
    showRecovery('', 'This sign-in link has been replaced. Log in or use Forgot password to access your account.');
  } else if (params.has('signup')) {
    if (pending && pending.uid === returningUid) {
      showVerification(signup, pending, pending.email);
      await run(checkVerification, 'Checking verification…');
    } else if (auth.currentUser?.emailVerified && auth.currentUser.uid === returningUid) {
      await openDashboard(auth.currentUser);
    } else {
      cleanLink();
      showRecovery();
    }
  } else if (params.get('verified') === '1') {
    status.textContent = 'Log in with your email and password after verifying your email.';
  } else if (pending && !auth.currentUser) {
    showVerification(signup, pending, pending.email);
    await run(checkVerification, 'Checking verification…');
  }
  sdk.onAuthStateChanged(auth, user => {
    if (!busy && !recovering && step === 'guest' && user && !needsPasswordSetup(user)) openDashboard(user);
  });
  if (step !== 'redirecting') byId('controls').disabled = false;
}

start().catch(() => { status.textContent = 'Sign-in could not load. Refresh to try again.'; });
