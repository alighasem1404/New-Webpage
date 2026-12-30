// Uses the existing reader session, never the temporary email/Google popup app.
export const siteUsersDatabaseId = 'ai-studio-firebaseadmincon-ff83be65-8bc2-4103-b245-cdff9f69ca85';
const loadFirestore = () => import('https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js');

export function createUserDataSync(auth, authSdk, loadSdk = loadFirestore) {
  let database;
  let unsubscribe;

  async function context(uid) {
    if (!uid || auth.currentUser?.uid !== uid || !auth.currentUser?.emailVerified) throw Error('Reader session changed.');
    const firestore = await loadSdk();
    if (auth.currentUser?.uid !== uid || !auth.currentUser?.emailVerified) throw Error('Reader session changed.');
    database ??= firestore.getFirestore(auth.app, siteUsersDatabaseId);
    return { firestore, db: database };
  }

  const tabletopRoles = ['', 'gm', 'player', 'both'];

  function namesFromAuth(user) {
    const display = (user.displayName || user.email?.split('@')[0] || 'Site User').trim() || 'Site User';
    const [first, ...rest] = display.split(/\s+/);
    return { firstName: first.slice(0, 100), lastName: rest.join(' ').slice(0, 100) };
  }

  function storedNames(user, existing = {}) {
    const fallback = namesFromAuth(user);
    return {
      firstName: typeof existing.firstName === 'string' && existing.firstName.trim()
        ? existing.firstName : fallback.firstName,
      lastName: typeof existing.lastName === 'string' ? existing.lastName : fallback.lastName
    };
  }

  function validateProfileDetails(details) {
    const firstName = typeof details.firstName === 'string' ? details.firstName.trim() : '';
    const lastName = typeof details.lastName === 'string' ? details.lastName.trim() : '';
    const tabletopRole = details.tabletopRole;
    const displayName = [firstName, lastName].filter(Boolean).join(' ');
    if (!firstName || firstName.length > 100 || lastName.length > 100 || displayName.length > 120
        || !tabletopRoles.includes(tabletopRole)) throw Error('Invalid profile details.');
    return { firstName, lastName, displayName, tabletopRole };
  }

  function profileFields(user) {
    const providerIds = (user.providerData || []).map(p => p.providerId);
    return {
      displayName: (user.displayName || user.email?.split('@')[0] || 'Site User').slice(0, 120),
      email: (user.email || '').slice(0, 254),
      photoURL: (user.photoURL || '').slice(0, 500),
      provider: providerIds.includes('google.com') ? 'Google' : providerIds.includes('github.com') ? 'GitHub' : 'Email',
      emailVerified: Boolean(user.emailVerified),
      hasAccount: true
    };
  }

  function newProfile(user, timestamp) {
    const names = namesFromAuth(user);
    return {
      uid: user.uid, ...profileFields(user), ...names, role: 'Member', status: 'Active', notes: '',
      lastSignInAt: timestamp(), createdAt: timestamp(), updatedAt: timestamp()
    };
  }

  async function syncUserProfile(user, { recordSignIn = true, details } = {}) {
    const explicit = details === undefined ? null : validateProfileDetails(details);
    if (!user?.emailVerified) {
      if (explicit) throw Error('Verified reader required.');
      return;
    }
    const { firestore: f, db } = await context(user.uid);
    const ref = f.doc(db, 'site_users', user.uid);
    // A transaction prevents concurrent sign-ins from resetting admin-managed fields.
    await f.runTransaction(db, async transaction => {
      const snap = await transaction.get(ref);
      if (auth.currentUser?.uid !== user.uid || !auth.currentUser?.emailVerified) throw Error('Reader session changed.');
      if (snap.exists()) {
        const previous = snap.data();
        // Structured names are authoritative once stored. Login must not
        // overwrite an explicit profile edit made by the reader or admin.
        const names = storedNames(user, previous);
        const updates = { ...profileFields(user), ...names,
          displayName: [names.firstName, names.lastName].filter(Boolean).join(' ').slice(0, 120),
          ...(explicit || {}), updatedAt: f.serverTimestamp() };
        if (recordSignIn) updates.lastSignInAt = f.serverTimestamp();
        transaction.update(ref, updates);
      } else {
        transaction.set(ref, { ...newProfile(user, f.serverTimestamp), ...(explicit || {}) });
      }
    });
  }

  async function readProfileDetails(uid) {
    const { firestore: f, db } = await context(uid);
    const snap = await f.getDocFromServer(f.doc(db, 'site_users', uid));
    if (auth.currentUser?.uid !== uid || !auth.currentUser?.emailVerified) throw Error('Reader session changed.');
    if (!snap.exists()) return null;
    const data = snap.data();
    const names = storedNames(auth.currentUser, data);
    return { ...names,
      displayName: [names.firstName, names.lastName].filter(Boolean).join(' ').slice(0, 120),
      tabletopRole: tabletopRoles.includes(data.tabletopRole) ? data.tabletopRole : undefined
    };
  }

  function watchAndSyncUserProfile() {
    if (!unsubscribe) {
      unsubscribe = authSdk.onAuthStateChanged(auth, user => {
        if (!user?.emailVerified) return;
        syncUserProfile(user).catch(error => {
          // Admin database outages must not break Firebase Auth or reader pages.
          console.warn('Reader profile sync failed:', error.code || error.message);
        });
      });
    }
    return unsubscribe;
  }

  function bookDocument(f, db, uid, bookId) {
    if (bookId == null || String(bookId).length === 0) throw Error('Missing book ID.');
    return f.doc(db, 'site_users', uid, 'saved_books', encodeURIComponent(String(bookId)));
  }

  async function listFavoriteRecords(uid) {
    const { firestore: f, db } = await context(uid);
    const [profile, books] = await Promise.all([
      f.getDocFromServer(f.doc(db, 'site_users', uid)),
      f.getDocsFromServer(f.collection(db, 'site_users', uid, 'saved_books'))
    ]);
    if (auth.currentUser?.uid !== uid || !auth.currentUser?.emailVerified) throw Error('Reader session changed.');
    return {
      summary: profile.exists() && Array.isArray(profile.data().favoriteBooks) ? profile.data().favoriteBooks : [],
      books: books.docs.map(doc => ({ ...doc.data(), id: doc.id }))
    };
  }

  async function saveBookForUser(uid, bookId, { title, author = '', progress = '', status = 'Saved', notes = '' }) {
    const { firestore: f, db } = await context(uid);
    const user = auth.currentUser;
    if (!['Saved', 'Reading', 'Finished'].includes(status)) throw Error('Invalid book status.');
    const profileRef = f.doc(db, 'site_users', uid);
    const ref = bookDocument(f, db, uid, bookId);
    // Existing rules use exists(), not existsAfter(), on the parent. It
    // must be committed before saving a book, not in the same transaction.
    await f.runTransaction(db, async transaction => {
      const profile = await transaction.get(profileRef);
      if (auth.currentUser?.uid !== uid || !auth.currentUser?.emailVerified) throw Error('Reader session changed.');
      if (!profile.exists()) transaction.set(profileRef, newProfile(user, f.serverTimestamp));
    });
    await f.runTransaction(db, async transaction => {
      const [profile, book] = await Promise.all([transaction.get(profileRef), transaction.get(ref)]);
      if (auth.currentUser?.uid !== uid || !auth.currentUser?.emailVerified) throw Error('Reader session changed.');
      const details = { ownerId: uid, title: String(title ?? '').slice(0, 200), author: String(author ?? '').slice(0, 160) };
      if (!details.title.trim()) throw Error('Missing book title.');
      if (!profile.exists()) throw Error('Reader profile unavailable.');
      const current = Array.isArray(profile.data().favoriteBooks) ? profile.data().favoriteBooks : [];
      if (current.length < 20 && !current.some(t => typeof t === 'string' && t.trim().toLowerCase() === details.title.trim().toLowerCase())) {
        transaction.update(profileRef, { favoriteBooks: [...current, details.title.trim()], updatedAt: f.serverTimestamp() });
      }
      if (book.exists()) {
        // Re-saving does not erase reading progress, notes, or the creation date.
        transaction.update(ref, { ...details, updatedAt: f.serverTimestamp() });
      } else {
        transaction.set(ref, { ...details, progress: String(progress ?? '').slice(0, 40), status,
          notes: String(notes ?? '').slice(0, 1000), createdAt: f.serverTimestamp(), updatedAt: f.serverTimestamp() });
      }
    });
  }

  async function removeBookForUser(uid, bookId, { remoteIds, title } = {}) {
    const { firestore: f, db } = await context(uid);
    const ids = [...new Set(remoteIds ?? [encodeURIComponent(String(bookId))])];
    const refs = ids.map(id => f.doc(db, 'site_users', uid, 'saved_books', id));
    const profileRef = f.doc(db, 'site_users', uid);
    await f.runTransaction(db, async transaction => {
      const profile = await transaction.get(profileRef);
      const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
      if (auth.currentUser?.uid !== uid || !auth.currentUser?.emailVerified) throw Error('Reader session changed.');
      const titles = new Set([title, ...snapshots.filter(s => s.exists()).map(s => s.data().title)]
        .filter(t => typeof t === 'string').map(t => t.trim().toLowerCase()));
      const summary = profile.exists() ? profile.data().favoriteBooks : null;
      if (Array.isArray(summary)) {
        const next = summary.filter(t => typeof t !== 'string' || !titles.has(t.trim().toLowerCase()));
        if (next.length !== summary.length) transaction.update(profileRef, { favoriteBooks: next, updatedAt: f.serverTimestamp() });
      }
      snapshots.forEach((snap, i) => { if (snap.exists()) transaction.delete(refs[i]); });
    });
  }

  return { syncUserProfile, readProfileDetails, watchAndSyncUserProfile, listFavoriteRecords, saveBookForUser, removeBookForUser };
}
