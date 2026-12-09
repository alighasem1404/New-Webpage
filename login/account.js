import { firebaseConfig } from './firebase-config.js';
import { loadAuth } from './firebase-auth.js';
import { getBookPath } from '/profile/reader-storage.js';

const byId = id => document.getElementById(id);
const form = byId('account');
const status = byId('status');
let registering = false;

function setMode(create) {
  registering = create;
  byId('name-row').hidden = !create;
  byId('forgot-password').hidden = create;
  byId('name').required = create;
  byId('password').value = '';
  byId('password').autocomplete = create ? 'new-password' : 'current-password';
  byId('password').minLength = create ? 6 : 1;
  byId('submit').textContent = byId('heading').textContent = create ? 'Sign up' : 'Log in';
  byId('signup').setAttribute('aria-pressed', String(create));
  byId('login').setAttribute('aria-pressed', String(!create));
  status.textContent = '';
}

async function start() {
  const knownAccount = document.cookie.split(';').some(cookie => cookie.trim() === 'verseluftKnownAccount=1');
  setMode(!knownAccount); // Visitors can still switch tabs manually.
  byId('signup').onclick = () => setMode(true);
  byId('login').onclick = () => setMode(false);
  if (!firebaseConfig.apiKey || !firebaseConfig.authDomain || !firebaseConfig.projectId) {

    byId('controls').disabled = false;
    status.textContent = '';

    form.onsubmit = event => {
      event.preventDefault();
      status.textContent = 'Preview only. Your details have not been sent.';
    };
    byId('google').onclick = () => {
      status.textContent = 'Google sign-in will be available after setup.';
    };
    byId('forgot-password').onclick = () => {
      status.textContent = 'Password reset will be available after setup.';
    };
    return;
  }
  const { auth, sdk } = await loadAuth();
  const book = getBookPath(new URLSearchParams(location.search).get('book') ?? '');
  const profileUrl = book ? '/profile/?book=' + encodeURIComponent(book) : '/profile/';
  let busy = false;

  function openProfile() {
    document.cookie = 'verseluftKnownAccount=1; Max-Age=31536000; Path=/; SameSite=Lax' +
      (location.protocol === 'https:' ? '; Secure' : '');
    location.replace(profileUrl);
  }
  function render(user) {
    byId('guest').hidden = Boolean(user);
    byId('member').hidden = !user;
    byId('identity').textContent = user ? (user.displayName || user.email) : '';
    byId('heading').textContent = user ? 'Your account' : byId('submit').textContent;
    byId('controls').disabled = busy;
  }
  async function run(action, pendingMessage = '') {
    if (busy) return;
    busy = byId('controls').disabled = true;
    status.textContent = pendingMessage;
    try {
      await action();
    } catch (error) {
      const messages = {
        'auth/invalid-credential': 'Check your email and password and try again.',
        'auth/email-already-in-use': 'Try signing in with this email.',
        'auth/weak-password': 'Choose a stronger password.',
        'auth/network-request-failed': 'Could not reach the sign-in service. Check your connection and try again.',
        'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
        'auth/unauthorized-domain': 'Google sign-in is unavailable on this site address.',
        'auth/operation-not-allowed': 'This sign-in method is currently unavailable.',
        'auth/account-exists-with-different-credential': 'Sign in using the method you originally used for this email.',
        'auth/popup-blocked': 'Allow pop-ups to continue with Google.',
        'auth/popup-closed-by-user': 'Google sign-in was closed.'
      };
      status.textContent = messages[error.code] || 'Unable to complete this request. Please try again.';
    } finally {
      busy = false;
      render(auth.currentUser);
    }
  }
  sdk.onAuthStateChanged(auth, user => {
    if (user && !busy) {
      openProfile();
      return;
    }
    render(user);
  });
  status.textContent = '';
  byId('google').onclick = () => run(async () => {
    await sdk.signInWithPopup(auth, new sdk.GoogleAuthProvider());
    openProfile();
  }, 'Continue in the Google sign-in window. Close it to return to this form.');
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
  byId('logout').onclick = () => run(async () => {
    await sdk.signOut(auth);
    form.reset();
    setMode(false);
  }, 'Signing out…');
  form.onsubmit = event => {
    event.preventDefault();
    const name = byId('name').value.trim();
    if (registering && !name) {
      status.textContent = 'Enter your name.';
      return;
    }
    run(async () => {
      const email = byId('email').value.trim();
      const password = byId('password').value;
      if (registering) {
        const { user } = await sdk.createUserWithEmailAndPassword(auth, email, password);
        byId('password').value = '';
        try {
          await sdk.updateProfile(user, { displayName: name });
        } catch {
          status.textContent = 'Your account was created, but your name could not be saved.';
        }
      } else {
        await sdk.signInWithEmailAndPassword(auth, email, password);
        byId('password').value = '';
      }
      openProfile();
    }, registering ? 'Creating your account…' : 'Logging in…');
  };
}
start().catch(() => { status.textContent = 'Sign-in could not load. Refresh to try again.'; });

