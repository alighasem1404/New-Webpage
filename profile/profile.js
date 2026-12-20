import { loadAuth, needsPasswordSetup } from '/login/firebase-auth.js?v=20261220';
import { bindAvatarPicker, displayAvatar } from './avatar.js';
import { addBookCover } from './book-covers.js';
import { getBookPath, getPreferences, getSavedBooks, savePreferences, setBookSaved } from './reader-storage.js';

const byId = id => document.getElementById(id);
const form = byId('reader-form');
const accountStatus = byId('reader-account-status');
const formStatus = byId('reader-form-status');
const shelfStatus = byId('reader-shelf-status');
const firstName = byId('reader-first');
const lastName = byId('reader-last');
const role = byId('reader-role');
const photo = byId('reader-photo');
const verifyButton = byId('reader-verify');
const passwordButton = byId('reader-password');
const signOutButton = byId('reader-sign-out');
const bookPath = getBookPath(new URLSearchParams(location.search).get('book') ?? '');
let currentUser;
let userData;

async function syncShelfChange(uid, book, saved) {
  try {
    if (saved) await userData.saveBookForUser(uid, book.id, book);
    else await userData.removeBookForUser(uid, book.id);
    if (currentUser?.uid === uid) shelfStatus.textContent = saved ? 'Book saved.' : 'Book removed.';
  } catch (error) {
    console.warn('Saved book sync failed:', error.code || error.message);
    if (currentUser?.uid === uid) shelfStatus.textContent = 'Changed on this device only. Could not sync to your account.';
  }
}

const avatarKey = () => currentUser ? 'verseluft.reader.' + currentUser.uid + '.avatar' : '';

function renderAvatar(user) {
  const name = user.displayName || user.email || 'Verseluft';
  const words = name.trim().split(/\s+/);
  byId('reader-initials').textContent = words.slice(0, 2).map(word => Array.from(word)[0] ?? '').join('').toUpperCase();
  byId('reader-identity').textContent = user.displayName || '';
  const google = user.providerData.find(provider => provider.providerId === 'google.com');
  displayAvatar(photo, avatarKey(), google?.photoURL);
}

function renderEmail(user) {
  byId('reader-email').textContent = user.email || '';
  byId('reader-verification').textContent = user.email
    ? (user.emailVerified ? 'Email verified' : 'Email verification pending')
    : '';
  verifyButton.hidden = !user.email || user.emailVerified;
}

function renderSavedBooks() {
  const list = byId('reader-saved-books');
  list.replaceChildren();
  byId('reader-empty').hidden = true;
  try {
    const books = getSavedBooks(currentUser.uid);
    byId('reader-empty').hidden = books.length > 0;
    for (const book of books) {
      const row = document.createElement('li');
      const link = document.createElement('a');
      link.className = 'reader-link reader-saved-book';
      link.href = book.path;
      link.textContent = book.title;
      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'reader-button';
      removeButton.textContent = 'Remove';
      removeButton.setAttribute('aria-label', 'Remove ' + book.title + ' from saved books');
      removeButton.addEventListener('click', () => {
        try {
          const uid = currentUser.uid;
          setBookSaved(uid, book, false);
          renderSavedBooks();
          shelfStatus.textContent = 'Removed on this device. Syncing…';
          void syncShelfChange(uid, book, false);
          byId('reader-continue').focus();
        } catch {
          shelfStatus.textContent = 'This browser could not remove the book.';
        }
      });
      row.append(link, removeButton);
      list.append(row);
      addBookCover(link, book.id);
    }
  } catch {
    shelfStatus.textContent = 'This browser does not allow access to your saved books.';
  }
}

function renderProfile(user) {
  const displayName = user.displayName?.trim() || '';
  const [givenName = '', ...remainingNames] = displayName.split(/\s+/);
  let preferences = {};
  try {
    preferences = getPreferences(user.uid);
  } catch {
    formStatus.textContent = 'This browser does not allow local preferences.';
  }
  const matchesAccount = preferences.displayName === displayName;
  firstName.value = matchesAccount && typeof preferences.firstName === 'string' ? preferences.firstName : givenName;
  lastName.value = matchesAccount && typeof preferences.lastName === 'string' ? preferences.lastName : remainingNames.join(' ');
  role.value = ['gm', 'player', 'both'].includes(preferences.role) ? preferences.role : '';
  const providers = user.providerData.map(provider => provider.providerId);
  byId('reader-provider').textContent = providers.includes('google.com') ? 'Google account connected' : '';
  passwordButton.hidden = !user.email || !providers.includes('password');
  renderEmail(user);
  renderAvatar(user);
  if (bookPath) {
    const back = byId('reader-continue');
    back.href = bookPath;
    back.textContent = 'Back to book';
    try {
      const pending = JSON.parse(sessionStorage.getItem('verseluft.pendingBookmark') ?? 'null');
      if (pending?.path === bookPath && typeof pending.id === 'string' && typeof pending.title === 'string') {
        setBookSaved(user.uid, pending, true);
        sessionStorage.removeItem('verseluft.pendingBookmark');
        shelfStatus.textContent = 'Saved on this device. Syncing…';
        void syncShelfChange(user.uid, pending, true);
      }
    } catch {
      shelfStatus.textContent = 'This browser could not save the book. You can try again from the Library.';
    }
  }
  renderSavedBooks();
}

async function perform(button, status, action) {
  button.disabled = true;
  status.textContent = '';
  try {
    await action();
  } catch (error) {
    status.textContent = error.code === 'auth/too-many-requests'
      ? 'Too many attempts. Wait a few minutes and try again.'
      : 'Could not complete this request. Please try again.';
  } finally {
    button.disabled = false;
  }
}

loadAuth().then(({ auth, sdk, userData: data }) => {
  userData = data;
  sdk.onAuthStateChanged(auth, user => {
    currentUser = null;
    byId('reader-account').hidden = true;
    try {
      if (!user || needsPasswordSetup(user)) {
        location.replace(bookPath ? '/login/?book=' + encodeURIComponent(bookPath) : '/login/');
        return;
      }
      if (auth.currentUser?.uid !== user.uid) return;
      currentUser = user;
      renderProfile(user);
      byId('profile-loading').hidden = true;
      byId('reader-account').hidden = false;
    } catch {
      showLoadError();
    }
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    const user = auth.currentUser;
    if (!user) return;
    const first = firstName.value.trim();
    const last = lastName.value.trim();
    if (!first) {
      formStatus.textContent = 'Enter your first name.';
      firstName.focus();
      return;
    }
    const displayName = [first, last].filter(Boolean).join(' ');
    const preference = role.value;
    perform(form.querySelector('button[type="submit"]'), formStatus, async () => {
      await sdk.updateProfile(user, { displayName });
      if (auth.currentUser?.uid !== user.uid) return;
      renderAvatar(user);
      try {
        savePreferences(user.uid, { displayName, firstName: first, lastName: last, role: preference });
        formStatus.textContent = 'Profile saved.';
      } catch {
        formStatus.textContent = 'Name saved. This browser could not save tabletop preferences.';
      }
      try {
        await userData.syncUserProfile(user, { recordSignIn: false });
      } catch (error) {
        console.warn('Reader profile sync failed:', error.code || error.message);
        if (auth.currentUser?.uid === user.uid) formStatus.textContent += ' Could not sync to your account database.';
      }
    });
  });

  verifyButton.addEventListener('click', () => {
    const user = auth.currentUser;
    if (!user || user.emailVerified) return;
    perform(verifyButton, accountStatus, async () => {
      await sdk.sendEmailVerification(user);
      accountStatus.textContent = 'Verification email sent. Check your inbox.';
    });
  });

  passwordButton.addEventListener('click', () => {
    const user = auth.currentUser;
    if (!user?.email) return;
    perform(passwordButton, accountStatus, async () => {
      await sdk.sendPasswordResetEmail(auth, user.email);
      accountStatus.textContent = 'Password reset link sent. Check your inbox.';
    });
  });

  signOutButton.addEventListener('click', () => perform(signOutButton, accountStatus, () => sdk.signOut(auth)));
  photo.addEventListener('error', () => { photo.hidden = true; });
  bindAvatarPicker(avatarKey, () => { if (currentUser) renderAvatar(currentUser); });
  window.addEventListener('storage', () => { if (currentUser) renderSavedBooks(); });
  window.addEventListener('focus', async () => {
    const user = auth.currentUser;
    if (!user?.email || user.emailVerified) return;
    try {
      await sdk.reload(user);
      if (auth.currentUser?.uid === user.uid) {
        renderEmail(user);
        if (user.emailVerified) {
          await user.getIdToken(true);
          await userData.syncUserProfile(user, { recordSignIn: false });
        }
      }
    } catch {
      // The displayed status remains valid until a refresh succeeds.
    }
  });
}).catch(showLoadError);

function showLoadError() {
  const loading = byId('profile-loading');
  loading.hidden = false;
  loading.textContent = 'Your profile could not load. ';
  const link = document.createElement('a');
  link.className = 'reader-link';
  link.href = '/login/';
  link.textContent = 'Return to login';
  loading.append(link);
}
