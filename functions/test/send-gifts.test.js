const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSettings, smtpUrl, blockedByLog, classify, buildMessage, deliver } = require('../send-gifts');
const { configuration } = require('../new-year-gift');

const config = configuration({});
const link = 'https://drive.google.com/file/d/example/view?usp=sharing';
const now = config.start + 5 * 86_400_000;
const at = config.start + 60_000;
const none = blockedByLog('');
const user = (localId, extra = {}) => ({ localId, email: `${localId}@example.com`, emailVerified: true,
  createdAt: String(at), passwordUpdatedAt: at + 5000, providerUserInfo: [{ providerId: 'password' }], ...extra });
const ids = rows => rows.map(row => row.uid);

test('settings keep special characters in the password', () => {
  const settings = parseSettings('# note\nSMTP_HOST=smtp.example.com\nSMTP_PORT=587\nSMTP_USER=info@verseluft.com\nSMTP_PASSWORD=a#b=c/@:d\n');
  const url = new URL(smtpUrl(settings));
  assert.equal(decodeURIComponent(url.password), 'a#b=c/@:d');
  assert.equal(decodeURIComponent(url.username), 'info@verseluft.com');
  assert.equal(url.protocol, 'smtp:');
  assert.equal(new URL(smtpUrl({ ...settings, SMTP_PORT: '465' })).protocol, 'smtps:');
});

test('only finished signups inside the window are ready', () => {
  const result = classify([
    user('email'),
    user('google', { passwordUpdatedAt: undefined, providerUserInfo: [{ providerId: 'google.com' }] }),
    user('early', { createdAt: String(config.start - 1), passwordUpdatedAt: config.start - 1 }),
    user('late', { createdAt: String(config.end), passwordUpdatedAt: config.end + 1 }),
    user('unverified', { emailVerified: false }),
    user('nopassword', { passwordUpdatedAt: at }),
    user('disabled', { disabled: true }),
    user('reset', { createdAt: String(config.start - 86_400_000) })
  ], config, none, now);
  assert.deepEqual(ids(result.ready), ['email', 'google']);
  assert.deepEqual(ids(result.unfinished), ['unverified', 'nopassword']);
  assert.deepEqual(ids(result.check), ['reset']);
});

test('sent, unfinished and unclear sends are never repeated; clear failures can be', () => {
  const entry = (uid, state) => JSON.stringify({ uid, email: `${uid}@example.com`, state });
  const log = blockedByLog([entry('a', 'sending'), entry('a', 'accepted'), entry('b', 'sending'),
    entry('c', 'unknown'), entry('d', 'sending'), entry('d', 'rejected')].join('\n'));
  const users = ['a', 'b', 'c', 'd'].map(id => user(id));
  users.push(user('a2', { email: 'A@example.com' }));
  const result = classify(users, config, log, now);
  assert.deepEqual(ids(result.ready), ['d']);
  assert.equal(result.alreadySent, 4);
  assert.deepEqual(log.uncertain, ['b@example.com', 'c@example.com']);
});

test('the send is logged first and stops at the first problem', async () => {
  const events = [];
  const rows = ['a', 'b', 'c'].map(uid => ({ uid, email: `${uid}@example.com` }));
  const totals = await deliver(rows, { link, record: entry => events.push(`${entry.uid}:${entry.state}`),
    send: async message => { events.push(`mail:${message.to}`); return { status: message.to[0] === 'a' ? 'accepted' : 'unknown' }; } });
  assert.deepEqual(events, ['a:sending', 'mail:a@example.com', 'a:accepted', 'b:sending', 'mail:b@example.com', 'b:unknown']);
  assert.equal(totals.accepted, 1);
});

test('the message uses the info address and rejects a wrong link', () => {
  const message = buildMessage(link, 'reader@example.com', 'x');
  assert.equal(message.from.address, 'info@verseluft.com');
  assert.equal(message.replyTo.address, 'info@verseluft.com');
  assert.ok(message.text.includes(link) && message.html.includes(link));
  assert.throws(() => buildMessage('https://example.com/file', 'reader@example.com', 'x'));
});
