import { firebaseConfig } from './firebase-config.js';
import { createUserDataSync } from './firebase-data.js?v=20261230-profile';

let session;

// Kept under its existing export name so navigation and reader pages
// continue to gate access. Verification is now server-backed, not a local flag.
export function needsPasswordSetup(user) {
  return Boolean(user && !user.emailVerified);
}

// Legacy callers may clear their old flag; it is no longer an access check.
export function markPasswordSetup(user, pending) {
  if (!user) return;
  try { localStorage.removeItem('verseluft_pending_password_' + user.uid); } catch {}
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
      let pendingSignup;
      function signupAuth() {
        // The email link can return in a new tab. Persist this session separately
        // so reader pages and the profile observer cannot see it.
        pendingSignup ??= sdk.initializeAuth(app.initializeApp(firebaseConfig, 'signup'), {
          persistence: sdk.browserLocalPersistence
        });
        return pendingSignup;
      }
      return { auth, sdk, verificationAuth, signupAuth, userData };
    });
  }
  return session;
}
