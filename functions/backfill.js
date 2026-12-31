const { createHash } = require('node:crypto');
const { readFile, realpath, writeFile } = require('node:fs/promises');
const { dirname, basename, join, relative, isAbsolute, resolve } = require('node:path');
const { configuration, createCampaign, googleSignup, usableAccount, utc } = require('./new-year-gift');

function candidate(user, config, before) {
  if (!usableAccount(user, config)) return null;
  const createdAt = Number(user.createdAt);
  if (!Number.isSafeInteger(createdAt) || createdAt <= 0 || createdAt >= before) return null;
  const inWindow = time => Number.isSafeInteger(time) && time >= config.start && time < before;
  if (googleSignup(user)) {
    return inWindow(createdAt) ? { source: 'google-account-created', completedAt: createdAt } : null;
  }
  const passwordUpdatedAt = Number(user.passwordUpdatedAt);
  const passwordProvider = user.providerUserInfo?.some(provider => provider.providerId === 'password');
  if (!passwordProvider) return null;
  if (inWindow(passwordUpdatedAt) && passwordUpdatedAt > createdAt) {
    return { source: 'password-update-needs-confirmation', completedAt: passwordUpdatedAt };
  }
  if (inWindow(createdAt)) return { source: 'signup-time-unconfirmed', completedAt: null };
  return null;
}

function fingerprint(content) {
  return createHash('sha256').update(content).digest('hex');
}

async function preview(services, config, database, before, now = Date.now()) {
  if (config.mode !== 'disabled' || config.start === null || config.end === null
    || !/^[a-z0-9-]{1,60}$/.test(config.id) || !Number.isSafeInteger(before)
    || before <= config.start || before > config.end || before > now) {
    throw Error('Use disabled mode and an exclusive UTC cutoff after opening and at or before now and closing.');
  }
  const rows = [];
  for await (const user of services.listUsers()) {
    const result = candidate(user, config, before);
    if (result) rows.push({ uid: user.localId, email: user.email, ...result, approved: false });
  }
  rows.sort((a, b) => (a.completedAt ?? Infinity) - (b.completedAt ?? Infinity) || a.uid.localeCompare(b.uid));
  return { version: 1, projectId: services.projectId, database, campaignId: config.id,
    start: config.start, end: config.end, before, generatedAt: now, rows };
}

async function applyApproved(services, config, database, content, approvedDigest, now = Date.now()) {
  if (config.mode !== 'disabled' || !/^[a-f0-9]{64}$/.test(approvedDigest ?? '')
    || fingerprint(content) !== approvedDigest) throw Error('Use disabled mode and the SHA-256 digest of the approved file.');
  const manifest = JSON.parse(content);
  if (manifest.version !== 1 || manifest.projectId !== services.projectId || manifest.database !== database
    || manifest.campaignId !== config.id || manifest.start !== config.start || manifest.end !== config.end
    || !Number.isSafeInteger(manifest.before) || manifest.before <= config.start
    || manifest.before > config.end || manifest.before > now || !Array.isArray(manifest.rows)) {
    throw Error('The review file does not match this project, database, or campaign window.');
  }
  const campaign = createCampaign({ ...services, config, now: () => now });
  const approved = manifest.rows.filter(row => row.approved === true);
  const seen = new Set();
  for (const row of approved) {
    if (typeof row.uid !== 'string' || !row.uid || row.uid.includes('/') || seen.has(row.uid)
      || !Number.isSafeInteger(row.completedAt) || row.completedAt < config.start
      || row.completedAt >= manifest.before || typeof row.evidence !== 'string' || !row.evidence.trim()) {
      throw Error('Every approved row needs a unique UID, a qualifying Auth timestamp and a reviewer evidence note.');
    }
    seen.add(row.uid);
  }
  const totals = { queued: 0, alreadyQueued: 0, changedSinceReview: 0 };
  for (const row of approved) {
    const user = await services.lookupUser(row.uid);
    const current = candidate(user, config, manifest.before);
    if (!current || user.email !== row.email || current.source !== row.source || current.completedAt !== row.completedAt) {
      totals.changedSinceReview++;
      continue;
    }
    if (await campaign.queueOnce(row.uid, row.email, row.completedAt, now, approvedDigest)) totals.queued++;
    else totals.alreadyQueued++;
  }
  return totals;
}

async function privatePath(file, reading) {
  const absolute = resolve(file);
  const target = reading ? await realpath(absolute) : join(await realpath(dirname(absolute)), basename(absolute));
  const repo = await realpath(join(__dirname, '..'));
  const inside = relative(repo, target);
  if (!inside || (!inside.startsWith('../') && !isAbsolute(inside))) {
    throw Error('Keep the private review file outside the public repository.');
  }
  return target;
}

async function main() {
  const [action, file, value, ...extra] = process.argv.slice(2);
  if (!['preview', 'apply'].includes(action) || !file || !value || extra.length) {
    throw Error('Usage: node backfill.js preview /private/path/review.json END_EXCLUSIVE_UTC | apply /private/path/review.json APPROVED_SHA256');
  }
  const { runtime, campaignDatabase } = require('./runtime');
  const config = configuration(process.env);
  const path = await privatePath(file, action === 'apply');
  const services = runtime();
  if (action === 'preview') {
    const manifest = await preview(services, config, campaignDatabase, utc(value));
    await writeFile(path, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    console.log(`Read-only preview saved privately with ${manifest.rows.length} rows.`);
    return;
  }
  const totals = await applyApproved(services, config, campaignDatabase, await readFile(path), value);
  console.log(JSON.stringify(totals));
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { candidate, preview, applyApproved, fingerprint };
