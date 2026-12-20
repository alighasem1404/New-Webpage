import { firebaseConfig } from './firebase-config.js';
import { createUserDataSync } from './firebase-data.js?v=20261220';

let session;

const passwordSetupKey = uid => 'verseluft_pending_password_' + uid;
const pendingInMemory = new Map();

export function needsPasswordSetup(user) {
  if (!user) return false;
  if (pendingInMemory.has(user.uid)) return pendingInMemory.get(user.uid);
  try {
    return localStorage.getItem(passwordSetupKey(user.uid)) === '1';
  } catch {
    return false;
  }
}

export function markPasswordSetup(user, pending) {
  if (!user) return;
  try {
    if (pending) localStorage.setItem(passwordSetupKey(user.uid), '1');
    else localStorage.removeItem(passwordSetupKey(user.uid));
    pendingInMemory.delete(user.uid);
  } catch {
    // Preserve the current page's password step when local storage is blocked.
    pendingInMemory.set(user.uid, pending);
  }
}

export function loadAuth() {
  if (!session) {
    session = Promise.all([
      import('https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js')
    ]).then(([app, sdk]) => {
      const auth = sdk.getAuth(app.initializeApp(firebaseConfig));
      const userData = createUserDataSync(auth, sdk);
      userData.watchAndSyncUserProfile();
      // The popup must never publish a session to the dashboard or other tabs.
      let temporary;
      function verificationAuth() {
        temporary ??= sdk.initializeAuth(app.initializeApp(firebaseConfig, 'verification'), {
          persistence: sdk.inMemoryPersistence,
          popupRedirectResolver: sdk.browserPopupRedirectResolver
        });
        return temporary;
      }
      return { auth, sdk, verificationAuth, userData };
    });
  }
  return session;
}
