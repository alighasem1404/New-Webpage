import { loadAuth, needsPasswordSetup } from '/login/firebase-auth.js?v=20261220';

const accountLinks = [...document.querySelectorAll('[data-auth-account]')];
const guestLinks = [...document.querySelectorAll('[data-auth-guest]')];

if (accountLinks.length || guestLinks.length) {
  loadAuth().then(({ auth, sdk }) => {
    sdk.onAuthStateChanged(auth, user => {
      const signedIn = Boolean(user && !needsPasswordSetup(user));
      accountLinks.forEach(link => { link.hidden = !signedIn; });
      guestLinks.forEach(link => { link.hidden = signedIn; });
    });
  }).catch(() => {
    accountLinks.forEach(link => { link.hidden = true; });
    guestLinks.forEach(link => { link.hidden = false; });
  });
}
