// Sends the New Year gift by hand from this computer. Works on the free Firebase plan.
// Usage: node functions/send-gifts.js setup | test | list | send
// Settings, the Firebase key and the sent log stay in ~/VerseluftPrivate, never in this public repository.
// Do not use this together with the automatic Cloud Functions worker: they do not share a sent log.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline/promises');
const { createHash } = require('node:crypto');
const { configuration, googleSignup, usableAccount } = require('./new-year-gift');
const { giftMessage } = require('./new-year-gift-template');

const projectId = 'verseluft-517010';
const settingsTemplate = `# Fill in the values after each = sign, then save. Do not share this file.
SMTP_HOST=
SMTP_PORT=465
SMTP_USER=info@verseluft.com
SMTP_PASSWORD=
GIFT_LINK=
TEST_INBOX=
`;

function parseSettings(text) {
  const settings = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z_]+)\s*=(.*)$/.exec(line);
    if (match) settings[match[1]] = match[2].trim();
  }
  return settings;
}

function requireSettings(settings, names) {
  const missing = names.filter(name => !settings[name]);
  if (missing.length) throw Error(`Fill in these settings first: ${missing.join(', ')}`);
}

function smtpUrl(settings) {
  const port = Number(settings.SMTP_PORT || 465);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('SMTP_PORT must be a number.');
  if (!/^[A-Za-z0-9.-]+$/.test(settings.SMTP_HOST)) throw Error('SMTP_HOST must be a server name such as smtp.example.com.');
  const scheme = port === 465 ? 'smtps' : 'smtp';
  return `${scheme}://${encodeURIComponent(settings.SMTP_USER)}:${encodeURIComponent(settings.SMTP_PASSWORD)}@${settings.SMTP_HOST}:${port}`;
}

// The last entry for a person decides. An unfinished or uncertain send is never repeated.
function blockedByLog(text) {
  const last = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    last.set(entry.uid, entry);
  }
  const uids = new Set();
  const emails = new Set();
  const uncertain = [];
  for (const entry of last.values()) {
    if (['retry', 'rejected'].includes(entry.state)) continue;
    uids.add(entry.uid);
    emails.add(entry.email.toLowerCase());
    if (entry.state !== 'accepted') uncertain.push(entry.email);
  }
  return { uids, emails, uncertain };
}

function classify(users, config, log, now) {
  const result = { ready: [], unfinished: [], check: [], alreadySent: 0 };
  const before = Math.min(now, config.end);
  const inWindow = time => Number.isSafeInteger(time) && time >= config.start && time < before;
  const chosen = new Set();
  for (const user of users) {
    const email = user.email?.toLowerCase();
    if (!email || user.disabled) continue;
    const createdAt = Number(user.createdAt);
    const passwordAt = Number(user.passwordUpdatedAt);
    const createdNow = inWindow(createdAt);
    if (!createdNow && !(createdAt < config.start && inWindow(passwordAt))) continue;
    if (log.uids.has(user.localId) || log.emails.has(email) || chosen.has(email)) { result.alreadySent++; continue; }
    const row = { uid: user.localId, email: user.email };
    // Signed up earlier; the later password date may only be a reset.
    if (!createdNow) { result.check.push(row); continue; }
    const linkedGoogle = user.providerUserInfo?.some(provider => provider.providerId === 'google.com');
    const finished = usableAccount(user, config) && (googleSignup(user) || linkedGoogle || passwordAt > createdAt);
    if (!finished) { result.unfinished.push(row); continue; }
    chosen.add(email);
    result.ready.push(row);
  }
  return result;
}

function buildMessage(link, to, key) {
  const sender = { name: 'Verseluft', address: 'info@verseluft.com' };
  const id = createHash('sha256').update(key).digest('hex');
  return { ...giftMessage(link), from: sender, replyTo: sender, to, messageId: `<${id}@verseluft.com>` };
}

async function deliver(rows, { send, record, link, pause = async () => {}, report = () => {} }) {
  const totals = { accepted: 0, retry: 0, rejected: 0, unknown: 0 };
  for (const [index, row] of rows.entries()) {
    if (index) await pause();
    // Written before sending, so a crash cannot cause a second email.
    record({ ...row, state: 'sending' });
    let status;
    try {
      status = (await send(buildMessage(link, row.email, `new-year-2027:${row.uid}`))).status;
    } catch {
      status = 'unknown';
    }
    record({ ...row, state: status });
    totals[status]++;
    report(row, status);
    // A failure usually affects everyone (wrong password, provider limit), so stop at once.
    if (status !== 'accepted') break;
  }
  return totals;
}

async function linkIsPublic(link) {
  const response = await fetch(link, { redirect: 'follow', signal: AbortSignal.timeout(15_000) });
  return response.ok && new URL(response.url).hostname === 'drive.google.com';
}

async function main() {
  const [action, ...extra] = process.argv.slice(2);
  if (!['setup', 'test', 'list', 'send'].includes(action) || extra.length) {
    throw Error('Usage: node functions/send-gifts.js setup | test | list | send');
  }
  const folder = path.join(os.homedir(), 'VerseluftPrivate');
  const settingsFile = path.join(folder, 'settings.txt');
  const keyFile = path.join(folder, 'firebase-key.json');
  const logFile = path.join(folder, 'sent-log.jsonl');
  if (action === 'setup') {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(settingsFile)) fs.writeFileSync(settingsFile, settingsTemplate, { mode: 0o600, flag: 'wx' });
    console.log(`Ready. Fill in ${settingsFile}\nSave the Firebase key as ${keyFile}`);
    return;
  }
  if (!fs.existsSync(settingsFile)) throw Error('Run setup first.');
  const settings = parseSettings(fs.readFileSync(settingsFile, 'utf8'));
  const { createSmtpSender } = require('./smtp');

  if (action === 'test') {
    requireSettings(settings, ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'GIFT_LINK', 'TEST_INBOX']);
    const message = buildMessage(settings.GIFT_LINK, settings.TEST_INBOX, `test:${Date.now()}`);
    if (/[\s,;<>]/.test(settings.TEST_INBOX)) throw Error('TEST_INBOX must be one email address.');
    if (!await linkIsPublic(settings.GIFT_LINK)) throw Error('The Drive link does not open without signing in. Set it to "Anyone with the link".');
    const { status } = await (await createSmtpSender(() => smtpUrl(settings)))(message);
    if (status !== 'accepted') throw Error(`The test was not confirmed as sent (${status}). Check the SMTP settings.`);
    console.log(`Test sent to ${settings.TEST_INBOX}. No one else was emailed.`);
    return;
  }

  if (!fs.existsSync(keyFile)) throw Error(`Save the Firebase key as ${keyFile}`);
  process.env.GOOGLE_APPLICATION_CREDENTIALS = keyFile;
  process.env.GOOGLE_CLOUD_PROJECT = projectId;
  delete process.env.GCLOUD_PROJECT;
  const { runtime } = require('./runtime');
  const config = configuration({});
  const users = [];
  for await (const user of runtime().listUsers()) users.push(user);

  let lock;
  const lockFile = path.join(folder, 'send.lock');
  if (action === 'send') {
    try { lock = fs.openSync(lockFile, 'wx'); }
    catch { throw Error(`Another send is running. If you are sure it is not, delete ${lockFile}`); }
  }
  try {
    const log = blockedByLog(fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '');
    const groups = classify(users, config, log, Date.now());
    const print = (title, rows) => { if (rows.length) console.log(`\n${title}\n${rows.map(row => `  ${row.email}`).join('\n')}`); };
    print(`Ready for the gift (${groups.ready.length}):`, groups.ready);
    print('Signup not finished, not sent:', groups.unfinished);
    print('Older account with a new password, not sent, check by hand:', groups.check);
    if (log.uncertain.length) console.log(`\nUnclear result earlier, will not be repeated:\n  ${log.uncertain.join('\n  ')}`);
    console.log(`\nAlready handled: ${groups.alreadySent}`);
    if (action === 'list' || !groups.ready.length) { console.log('Nothing was sent.'); return; }

    requireSettings(settings, ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'GIFT_LINK']);
    giftMessage(settings.GIFT_LINK);
    if (!await linkIsPublic(settings.GIFT_LINK)) throw Error('The Drive link does not open without signing in. Nothing was sent.');
    const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
    const phrase = `SEND ${groups.ready.length}`;
    const answer = await prompt.question(`\nType ${phrase} to email these people, or press Enter to cancel: `);
    prompt.close();
    if (answer.trim() !== phrase) { console.log('Cancelled. Nothing was sent.'); return; }
    const record = entry => {
      const file = fs.openSync(logFile, 'a', 0o600);
      try {
        fs.writeSync(file, JSON.stringify({ ...entry, at: new Date().toISOString() }) + '\n');
        fs.fsyncSync(file);
      } finally { fs.closeSync(file); }
    };
    const totals = await deliver(groups.ready, {
      record, link: settings.GIFT_LINK,
      send: await createSmtpSender(() => smtpUrl(settings)),
      pause: () => new Promise(resolve => setTimeout(resolve, 3000)),
      report: (row, status) => console.log(`  ${row.email}: ${status}`)
    });
    console.log(`Sent: ${totals.accepted} of ${groups.ready.length}.`);
    if (totals.accepted < groups.ready.length) console.log('Stopped early because one email was not confirmed. Check the problem before running send again.');
  } finally {
    if (lock !== undefined) { fs.closeSync(lock); fs.unlinkSync(lockFile); }
  }
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { parseSettings, smtpUrl, blockedByLog, classify, buildMessage, deliver };
