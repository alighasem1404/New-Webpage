const { test } = require('node:test');
const assert = require('node:assert/strict');
const { configuration, createCampaign, signupResult, utc } = require('../new-year-gift');
const { giftMessage } = require('../new-year-gift-template');
const { candidate, preview, applyApproved, fingerprint } = require('../backfill');

const start = Date.parse('2027-01-01T00:00:00Z');
const end = Date.parse('2027-01-11T00:00:00Z');
const flowId = 'a'.repeat(32);
const email = 'reader@example.test';
const testInbox = 'test@example.test';
const testGiftLink = 'https://drive.google.com/file/d/test-gift-file/view?usp=sharing';

function fixture(mode = 'live', address = email) {
  const config = configuration({
    NEW_YEAR_GIFT_TRACKING: 'true',
    NEW_YEAR_GIFT_DELIVERY: mode,
    NEW_YEAR_GIFT_AUTOMATIC_FROM_UTC: '2027-01-01T00:00:00Z',
    NEW_YEAR_GIFT_SMTP_SECRET: 'smtp',
    NEW_YEAR_GIFT_TEST_INBOX: testInbox
  });
  const records = new Map();
  let time = start - 60_000;
  const user = { email: address, emailVerified: false, createdAt: time, passwordUpdatedAt: time, version: 1 };
  const collection = prefix => ({ doc: id => document(prefix + '/' + id, id) });
  const document = (path, id) => ({
    path, id, collection: name => collection(path + '/' + name)
  });
  const snapshot = ref => ({ id: ref.id, ref, data: () => structuredClone(records.get(ref.path)) });
  const write = (ref, data) => records.set(ref.path, structuredClone(data));
  let locked = Promise.resolve();
  const db = {
    collection,
    runTransaction(work) {
      const request = locked.then(async () => {
        const writes = [];
        const result = await work({
          get: async ref => snapshot(ref),
          create(ref, data) {
            assert.equal(records.has(ref.path), false);
            writes.push(() => write(ref, data));
          },
          set: (ref, data) => writes.push(() => write(ref, data)),
          update: (ref, data) => writes.push(() => write(ref, { ...records.get(ref.path), ...data }))
        });
        writes.forEach(save => save());
        return result;
      });
      locked = request.catch(() => {});
      return request;
    }
  };
  let lookupAvailable = true;
  const campaign = createCampaign({
    db, config, now: () => time,
    lookupUser: async () => {
      if (!lookupAvailable) throw Error('Lookup unavailable');
      return { ...user };
    }
  });
  const track = (action, attemptId) => campaign.track('reader', { action, flowId, attemptId });
  return {
    config, campaign, user, track, db,
    setTime: ms => { time = ms; },
    getTime: () => time,
    changePassword() { user.passwordUpdatedAt = time; user.version++; },
    setLookupAvailable: available => { lookupAvailable = available; },
    signup: () => snapshot(campaign.signups.doc('reader')),
    job() {
      const path = [...records.keys()].find(key => key.includes('/deliveries/'));
      return path && snapshot(document(path, path.split('/').at(-1)));
    }
  };
}

async function prepare(f, reserve = true) {
  if (reserve) await f.track('reserve');
  f.user.emailVerified = true;
  return (await f.track('prepare')).attemptId;
}

async function complete(f) {
  const attempt = await prepare(f);
  f.setTime(start);
  f.changePassword();
  await f.track('complete', attempt);
}

test('window uses trusted UTC password update time, including opening but excluding closing', () => {
  for (const [timestamp, expected] of [[start - 1, 'outside-window'], [start, 'eligible'], [end - 1, 'eligible'], [end, 'outside-window']]) {
    const config = configuration({ NEW_YEAR_GIFT_AUTOMATIC_FROM_UTC: '2027-01-01T00:00:00Z' });
    const signup = {
      email,
      attempt: { startedAt: timestamp - 2, expiresAt: timestamp + 10, reported: true,
        baseline: { changedAt: timestamp - 5, version: 1 } }
    };
    const user = { email, emailVerified: true, passwordUpdatedAt: timestamp, version: 2 };
    assert.equal(signupResult(signup, user, config, timestamp).status, expected);
  }
  assert.equal(utc('2027-02-31T00:00:00Z'), null);
});

test('delivery is disabled by default and malformed config fails closed', () => {
  assert.equal(configuration({}).delivery, false);
  assert.equal(configuration({}).tracking, false);
  assert.equal(configuration({ NEW_YEAR_GIFT_TRACKING: 'true', NEW_YEAR_GIFT_DELIVERY: 'live' }).delivery, false);
  assert.equal(configuration({ NEW_YEAR_GIFT_TRACKING: 'true', NEW_YEAR_GIFT_START_UTC: 'Jan 1' }).tracking, false);
});

test('verification alone cannot enqueue; a pre-window start can enqueue once after saving a password', async () => {
  const f = fixture();
  const attempt = await prepare(f);
  f.setTime(start);
  assert.equal((await f.track('complete', attempt)).status, 'pending');
  assert.equal(f.job(), undefined);
  f.changePassword();
  await Promise.all([f.track('complete', attempt), f.track('complete', attempt)]);
  assert.equal(f.job().data().completedAt, start);
  assert.equal(f.signup().data().status, 'eligible');
});

test('lost callbacks, unclear Auth evidence and untracked reservations hold for review', async () => {
  const lost = fixture();
  await prepare(lost);
  lost.setTime(start);
  lost.changePassword();
  await lost.campaign.reconcile(lost.signup());
  assert.equal(lost.signup().data().reason, 'missing-completion-callback');
  assert.equal(lost.job(), undefined);
  await assert.rejects(lost.campaign.approveSignup('reader', end, 'Outside the window'));
  await lost.campaign.approveSignup('reader', start, 'Operator verified the completion time.');
  assert.equal(lost.job().data().state, 'queued');
  await assert.rejects(lost.campaign.approveSignup('reader', start, 'Replayed approval'));

  const legacy = fixture();
  const attempt = await prepare(legacy, false);
  legacy.setTime(start);
  legacy.changePassword();
  await legacy.track('complete', attempt);
  assert.equal(legacy.signup().data().reason, 'untracked-reservation');

  const ambiguous = fixture();
  const reset = await prepare(ambiguous);
  ambiguous.setTime(start);
  ambiguous.changePassword();
  ambiguous.changePassword();
  await ambiguous.track('complete', reset);
  assert.equal(ambiguous.signup().data().reason, 'ambiguous-password-change');
  assert.equal(ambiguous.job(), undefined);
});

test('a recorded completion survives a temporary Auth lookup failure', async () => {
  const f = fixture();
  const attempt = await prepare(f);
  f.setTime(start);
  f.changePassword();
  f.setLookupAvailable(false);
  await assert.rejects(f.track('complete', attempt));
  assert.equal(f.signup().data().attempt.reported, true);
  assert.equal(f.job(), undefined);
  f.setLookupAvailable(true);
  await f.campaign.reconcile(f.signup());
  assert.equal(f.job().data().state, 'queued');
});

test('test mode rejects other readers, uses the designated inbox and isolates the delivery record', async () => {
  const other = fixture('test');
  assert.equal(await prepare(other), undefined);
  const allowed = fixture('test', testInbox);
  await complete(allowed);
  const sent = [];
  await allowed.campaign.dispatch(allowed.job(), async message => {
    sent.push(message);
    return { status: 'accepted', messageId: message.messageId };
  }, testGiftLink);
  assert.equal(allowed.job().data().scope, 'test');
  assert.equal(sent[0].to, testInbox);
  assert.equal(allowed.job().data().state, 'accepted');
});

test('disabled delivery never calls SMTP even with an eligible record', async () => {
  const f = fixture('disabled');
  await complete(f);
  await f.campaign.dispatch(f.job(), async () => assert.fail('Unexpected delivery'), testGiftLink);
  assert.equal(f.job().data().state, 'queued');
});

test('concurrent dispatches claim once, retry explicit rejection and record acceptance after success', async () => {
  const f = fixture();
  await complete(f);
  const ids = [];
  const send = async message => {
    assert.equal(f.job().data().acceptedAt, undefined);
    assert.deepEqual(message.from, { name: 'Verseluft', address: 'info@verseluft.com' });
    assert.deepEqual(message.replyTo, { name: 'Verseluft', address: 'info@verseluft.com' });
    ids.push(message.messageId);
    return ids.length === 1 ? { status: 'retry' } : { status: 'accepted', messageId: message.messageId };
  };
  await Promise.all([f.campaign.dispatch(f.job(), send, testGiftLink), f.campaign.dispatch(f.job(), send, testGiftLink)]);
  assert.equal(ids.length, 1);
  f.setTime(f.job().data().nextActionAt);
  await f.campaign.dispatch(f.job(), send, testGiftLink);
  assert.equal(ids[0], ids[1]);
  assert.equal(f.job().data().acceptedAt, f.getTime());
  assert.equal(f.job().data().state, 'accepted');
  await f.campaign.dispatch(f.job(), async () => assert.fail('Unexpected replay'), testGiftLink);
});

test('unknown acceptance is held and never retried automatically', async () => {
  const f = fixture();
  await complete(f);
  await f.campaign.dispatch(f.job(), async () => { throw Error('Timed out after submission'); }, testGiftLink);
  assert.equal(f.job().data().reason, 'acceptance-unknown');
  assert.equal(f.job().data().acceptedAt, undefined);
  await f.campaign.dispatch(f.job(), async () => assert.fail('Unexpected replay'), testGiftLink);
});

test('template supplies the exact subject and a different link presentation in each format', () => {
  const message = giftMessage(testGiftLink);
  assert.equal(message.subject, 'Your New Year Gift – The Night of Hearths');
  assert.ok(message.html.includes(`href="${testGiftLink}"`));
  assert.match(message.text, /The Night of Hearths\nhttps:\/\/drive\.google\.com\//);
  assert.match(message.text, /Happy New Year!\n\nThe Verseluft Team$/);
  assert.throws(() => giftMessage());
  assert.throws(() => giftMessage('https://drive.google.com.example.test/file/d/fake/view'));
});

test('new Google registrations queue once after cutover and never before it', async () => {
  const f = fixture();
  Object.assign(f.user, { providerUserInfo: [{ providerId: 'google.com' }], emailVerified: true });
  f.setTime(start);
  await f.track('google');
  assert.equal(f.job(), undefined);
  f.user.createdAt = start;
  await Promise.all([f.track('google'), f.track('google')]);
  assert.equal(f.job().data().completedAt, start);
});

test('backfill previews verified Google and password accounts and applies only explicit approvals', async () => {
  const f = fixture('disabled');
  const users = [
    { localId: 'reader', email, emailVerified: true, createdAt: start, providerUserInfo: [{ providerId: 'google.com' }] },
    { localId: 'password', email: 'password@example.test', emailVerified: true, createdAt: start - 60_000,
      passwordUpdatedAt: start + 1, providerUserInfo: [{ providerId: 'password' }] },
    { localId: 'reset', email: 'reset@example.test', emailVerified: true, createdAt: start + 2,
      passwordUpdatedAt: start + 2, providerUserInfo: [{ providerId: 'password' }] },
    { localId: 'pending', email, emailVerified: false, createdAt: start, providerUserInfo: [{ providerId: 'password' }] }
  ];
  const services = {
    projectId: 'test-project',
    db: f.db,
    async *listUsers() { yield* users; },
    async lookupUser(uid) { return users.find(user => user.localId === uid); }
  };
  const now = start + 100;
  const database = 'named-database';
  const result = await preview(services, f.config, database, now, now);
  assert.deepEqual(result.rows.map(row => row.source),
    ['google-account-created', 'password-update-needs-confirmation', 'signup-time-unconfirmed']);
  assert.equal(result.rows.every(row => !row.approved), true);
  assert.equal(f.job(), undefined);
  assert.equal(candidate(users[0], f.config, start), null);
  Object.assign(result.rows[0], { approved: true, evidence: 'Reviewed Google creation timestamp.' });
  const content = JSON.stringify(result);
  await assert.rejects(applyApproved(services, f.config, database, content, '0'.repeat(64), now));
  assert.deepEqual(await applyApproved(services, f.config, database, content, fingerprint(content), now),
    { queued: 1, alreadyQueued: 0, changedSinceReview: 0 });
  assert.deepEqual(await applyApproved(services, f.config, database, content, fingerprint(content), now),
    { queued: 0, alreadyQueued: 1, changedSinceReview: 0 });
  users[0].email = 'changed@example.test';
  assert.equal((await applyApproved(services, f.config, database, content, fingerprint(content), now)).changedSinceReview, 1);
});
