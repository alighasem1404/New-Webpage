import { firebaseConfig } from './firebase-config.js';

let session;

export function loadAuth() {
  if (!session) {
    session = Promise.all([
      import('https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js')
    ]).then(([app, sdk]) => ({
      auth: sdk.getAuth(app.initializeApp(firebaseConfig)),
      sdk
    }));
  }
  return session;
}
