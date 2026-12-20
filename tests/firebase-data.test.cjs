const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const source = readFileSync(join(__dirname, '../login/firebase-data.js'), 'utf8');
const modulePromise = import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const tick = () => new Promise(resolve => setImmediate(resolve));

async function fixture() {
  const { createUserDataSync, siteUsersDatabaseId } = await modulePromise;
  const user = { uid: 'reader', email: 'reader@example.invalid', displayName: 'Reader', emailVerified: true,
    providerData: [{ providerId: 'password' }, { providerId: 'google.com' }] };
  const auth = { app: { projectId: 'verseluft-517010' }, currentUser: user };
  const records = new Map();
  let watches = 0, initializations = 0, clock = 0;
  const f = {
    getFirestore: (app, id) => {
      assert.equal(app, auth.app);
      assert.equal(id, 'ai-studio-firebaseadmincon-ff83be65-8bc2-4103-b245-cdff9f69ca85');
      assert.equal(id, siteUsersDatabaseId);
      initializations++;
      return {};
    },
    doc: (db, ...parts) => parts.join('/'),
    serverTimestamp: () => ++clock,
    runTransaction: async (db, callback) => {
      const changes = [];
      await callback({
        get: async ref => ({ exists: () => records.has(ref), data: () => records.get(ref) }),
        set: (ref, data) => changes.push(() => records.set(ref, data)),
        update: (ref, data) => changes.push(() => records.set(ref, { ...records.get(ref), ...data }))
      });
      changes.forEach(change => change());
    },
    deleteDoc: async ref => records.delete(ref)
  };
  const authSdk = { onAuthStateChanged: (a, notify) => {
    assert.equal(a, auth);
    watches++;
    a.notify = notify;
    return () => {};
  } };
  const bridge = createUserDataSync(auth, authSdk, async () => f);
  return { auth, user, records, bridge, counts: () => ({ watches, initializations }) };
}

test('one main auth observer writes the new reader profile to the named database', async () => {
  const { auth, user, records, bridge, counts } = await fixture();
  assert.equal(bridge.watchAndSyncUserProfile(), bridge.watchAndSyncUserProfile());
  auth.notify(null);
  await tick();
  assert.equal(records.size, 0);
  auth.notify(user);
  await tick();
  const profile = records.get('site_users/reader');
  assert.equal(profile.uid, 'reader');
  assert.equal(profile.provider, 'Google');
  assert.equal(profile.displayName, 'Reader');
  assert.equal(profile.emailVerified, true);
  assert.equal(profile.role, 'Member');
  assert.equal(profile.status, 'Active');
  assert.equal(profile.notes, '');
  assert.ok(profile.createdAt && profile.lastSignInAt && profile.updatedAt);
  assert.deepEqual(counts(), { watches: 1, initializations: 1 });
});

test('repeat sign-in and profile edits do not overwrite moderation fields', async () => {
  const { user, records, bridge } = await fixture();
  await bridge.syncUserProfile(user);
  const original = records.get('site_users/reader');
  records.set('site_users/reader', { ...original, role: 'Moderator', status: 'Suspended', notes: 'Panel note' });
  await bridge.syncUserProfile({ ...user, displayName: 'New name' });
  const changed = records.get('site_users/reader');
  assert.equal(changed.displayName, 'New name');
  assert.equal(changed.role, 'Moderator');
  assert.equal(changed.status, 'Suspended');
  assert.equal(changed.notes, 'Panel note');
  assert.equal(changed.createdAt, original.createdAt);
  assert.ok(changed.lastSignInAt > original.lastSignInAt);
  await bridge.syncUserProfile({ ...user, displayName: 'Edited name' }, { recordSignIn: false });
  assert.equal(records.get('site_users/reader').lastSignInAt, changed.lastSignInAt);
});

test('a saved book creates its parent when needed, keeps reading data, and can be removed', async () => {
  const { records, bridge } = await fixture();
  await bridge.saveBookForUser('reader', 15, { title: 'Golden Dungeons', author: 'Verseluft' });
  assert.ok(records.has('site_users/reader'));
  const ref = 'site_users/reader/saved_books/15';
  const first = records.get(ref);
  assert.equal(first.ownerId, 'reader');
  assert.equal(first.status, 'Saved');
  assert.equal(first.author, 'Verseluft');
  records.set(ref, { ...first, status: 'Reading', progress: '20%', notes: 'Panel note' });
  await bridge.saveBookForUser('reader', 15, { title: 'Golden Dungeons', author: 'Verseluft' });
  const resaved = records.get(ref);
  assert.equal(resaved.status, 'Reading');
  assert.equal(resaved.progress, '20%');
  assert.equal(resaved.notes, 'Panel note');
  assert.equal(resaved.createdAt, first.createdAt);
  await bridge.removeBookForUser('reader', 15);
  assert.equal(records.has(ref), false);
});

test('writes reject a different UID or a signed-out reader', async () => {
  const { auth, user, records, bridge } = await fixture();
  await assert.rejects(bridge.syncUserProfile({ ...user, uid: 'someone-else' }), /session changed/);
  await assert.rejects(bridge.saveBookForUser('someone-else', '15', { title: 'Other' }), /session changed/);
  await assert.rejects(bridge.removeBookForUser('someone-else', '15'), /session changed/);
  auth.currentUser = null;
  await assert.rejects(bridge.saveBookForUser('reader', '15', { title: 'Book' }), /session changed/);
  assert.equal(records.size, 0);
});
