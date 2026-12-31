const { randomUUID, createHash } = require('node:crypto');
const { giftMessage } = require('./new-year-gift-template');

const minute = 60_000;
const attemptLifetime = 5 * minute;
const sendLease = 3 * minute;
const maxAttempts = 4;
const defaultStart = '2027-01-01T00:00:00Z';
const defaultEnd = '2027-01-11T00:00:00Z';
const emailPattern = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const flowPattern = /^[a-f0-9]{32}$/;

function utc(value) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)) return null;
  const normalized = value.includes('.') ? value : value.replace('Z', '.000Z');
  return new Date(timestamp).toISOString() === normalized ? timestamp : null;
}

function configuration(env) {
  const mode = env.NEW_YEAR_GIFT_DELIVERY || 'disabled';
  const test = mode === 'test';
  const start = utc(env.NEW_YEAR_GIFT_START_UTC ?? defaultStart);
  const end = utc(env.NEW_YEAR_GIFT_END_UTC ?? defaultEnd);
  const id = env.NEW_YEAR_GIFT_CAMPAIGN_ID ?? 'new-year-2027';
  const automaticFrom = utc(env.NEW_YEAR_GIFT_AUTOMATIC_FROM_UTC ?? (test ? (env.NEW_YEAR_GIFT_START_UTC ?? defaultStart) : ''));
  const testInbox = env.NEW_YEAR_GIFT_TEST_INBOX?.trim().toLowerCase();
  const from = (env.NEW_YEAR_GIFT_FROM ?? 'info@verseluft.com').trim();
  const replyTo = (env.NEW_YEAR_GIFT_REPLY_TO ?? 'info@verseluft.com').trim();
  const senderName = (env.NEW_YEAR_GIFT_SENDER_NAME ?? 'Verseluft').trim();
  const giftSecret = env.NEW_YEAR_GIFT_LINK_SECRET ?? 'NEW_YEAR_GIFT_DRIVE_URL';
  const smtpSecret = env.NEW_YEAR_GIFT_SMTP_SECRET;
  const valid = start !== null && end !== null && start < end && /^[a-z0-9-]{1,60}$/.test(id)
    && ['disabled', 'test', 'live'].includes(mode);
  const tracking = valid && env.NEW_YEAR_GIFT_TRACKING === 'true' && (!test || emailPattern.test(testInbox ?? ''));
  const secretName = /^[A-Za-z0-9_-]{1,255}$/;
  const delivery = tracking && mode !== 'disabled' && (test || automaticFrom !== null)
    && emailPattern.test(from) && emailPattern.test(replyTo) && senderName && !/[\r\n]/.test(senderName)
    && secretName.test(smtpSecret ?? '') && secretName.test(giftSecret);
  return { mode, start, end, id, tracking, delivery: Boolean(delivery), from, replyTo, senderName,
    testInbox, smtpSecret, giftSecret, automaticFrom, scope: test ? 'test' : 'production' };
}

function passwordEvidence(user) {
  const changedAt = Number(user?.passwordUpdatedAt);
  const version = Number(user?.version);
  return {
    changedAt: Number.isSafeInteger(changedAt) && changedAt > 0 ? changedAt : null,
    version: Number.isSafeInteger(version) && version > 0 ? version : null
  };
}

function eligible(config, completedAt) {
  return completedAt >= config.start && completedAt < config.end;
}

function signupResult(signup, user, config, now) {
  if (!user || user.disabled || !user.emailVerified || user.email !== signup.email) {
    return { status: 'review', reason: 'account-no-longer-matches' };
  }
  const observed = passwordEvidence(user);
  const attempt = signup.attempt;
  if (!attempt || !observed.changedAt || !attempt.baseline.changedAt) {
    return { status: 'review', reason: 'missing-password-evidence' };
  }
  if (observed.changedAt === attempt.baseline.changedAt) {
    return now < config.end + attemptLifetime ? { status: 'pending' } : { status: 'closed' };
  }
  if (observed.changedAt < attempt.baseline.changedAt || observed.changedAt < attempt.startedAt
    || observed.changedAt > now || observed.changedAt >= attempt.expiresAt
    || (attempt.baseline.version !== null && observed.version !== attempt.baseline.version + 1)) {
    return { status: 'review', reason: 'ambiguous-password-change', observedAt: observed.changedAt };
  }
  if (!eligible(config, observed.changedAt)) return { status: 'outside-window', completedAt: observed.changedAt };
  if (config.automaticFrom === null || observed.changedAt < config.automaticFrom) {
    return { status: 'review', reason: 'needs-backfill-approval', observedAt: observed.changedAt };
  }
  if (signup.legacy || !attempt.reported) {
    return {
      status: 'review',
      reason: signup.legacy ? 'untracked-reservation' : 'missing-completion-callback',
      observedAt: observed.changedAt
    };
  }
  return { status: 'eligible', completedAt: observed.changedAt };
}

function emailKey(config, uid) {
  return createHash('sha256').update(JSON.stringify([config.id, config.scope, uid])).digest('hex');
}

function googleSignup(user) {
  const providers = user?.providerUserInfo?.map(provider => provider.providerId) ?? [];
  return providers.includes('google.com') && providers.every(provider => provider === 'google.com');
}

function enqueue(tx, ref, config, uid, email, completedAt, now, backfillApproval = null) {
  tx.create(ref, {
    campaignId: config.id,
    scope: config.scope,
    uid,
    email,
    state: 'queued',
    completedAt,
    nextActionAt: now,
    attempts: 0,
    ...(backfillApproval ? { backfillApproval } : {})
  });
}

function createCampaign({ db, lookupUser, config, now = Date.now }) {
  const campaign = db.collection('new_year_gift_campaigns').doc(`${config.id}-${config.scope}`);
  const signups = campaign.collection('signups');
  const deliveries = campaign.collection('deliveries');

  async function settle(tx, ref, signup, uid, user, time) {
    const result = signupResult(signup, user, config, time);
    if (result.status === 'eligible') {
      const delivery = deliveries.doc(emailKey(config, uid));
      if (!(await tx.get(delivery)).data()) enqueue(tx, delivery, config, uid, signup.email, result.completedAt, time);
    }
    if (result.status === 'pending') {
      tx.update(ref, { attempt: signup.attempt, checkAt: time + attemptLifetime });
    } else {
      tx.update(ref, { ...result, attempt: signup.attempt, checkAt: null, updatedAt: time });
    }
    return result;
  }

  async function track(uid, data) {
    if (config.tracking && data?.action === 'google') {
      const user = await lookupUser(uid);
      const time = now();
      const completedAt = Number(user?.createdAt);
      if (!usableAccount(user, config) || !googleSignup(user) || !eligible(config, completedAt)
        || config.automaticFrom === null || completedAt < config.automaticFrom
        || completedAt > time || time - completedAt > attemptLifetime) return {};
      await queueOnce(uid, user.email, completedAt, time);
      return {};
    }
    if (!config.tracking || !data || !flowPattern.test(data.flowId ?? '')
      || !['reserve', 'prepare', 'complete'].includes(data.action)) return {};
    const time = now();
    if (data.action !== 'complete' && time >= config.end) return {};
    const ref = signups.doc(uid);
    if (data.action === 'complete') {
      // Persist the callback before making the external lookup so the worker can retry it.
      const reported = await db.runTransaction(async tx => {
        const snapshot = await tx.get(ref);
        const current = snapshot.data();
        if (current?.status !== 'pending' || current.flowId !== data.flowId
          || !data.attemptId || data.attemptId !== current.attempt?.id) return null;
        if (!current.attempt.reported) {
          tx.update(ref, { attempt: { ...current.attempt, reported: true }, checkAt: time });
        }
        return snapshot;
      });
      return reported ? reconcile(reported) : {};
    }
    const user = await lookupUser(uid);
    if (!user || user.disabled || !emailPattern.test(user.email ?? '')
      || (config.scope === 'test' && user.email.toLowerCase() !== config.testInbox)) return {};
    return db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      const { action, flowId } = data;
      if (action === 'reserve') {
        const createdAt = Number(user.createdAt);
        if (!current && !user.emailVerified && createdAt > time - attemptLifetime && createdAt <= time) {
          tx.create(ref, { email: user.email, flowId, status: 'reserved', reservedAt: time });
        }
        return {};
      }
      if (!user.emailVerified || (current && (current.email !== user.email || current.flowId !== flowId))) return {};
      if (current && !['reserved', 'pending'].includes(current.status)) return {};
      const baseline = passwordEvidence(user);
      const previous = current?.attempt;
      if (previous && (previous.reported || previous.baseline.changedAt !== baseline.changedAt
        || previous.baseline.version !== baseline.version)) return {};
      const attempt = previous && previous.expiresAt > time ? previous : {
        id: randomUUID(), baseline, startedAt: time, expiresAt: time + attemptLifetime, reported: false
      };
      tx.set(ref, {
        ...(current ?? { email: user.email, flowId, legacy: true }),
        status: 'pending',
        attempt,
        checkAt: attempt.expiresAt
      });
      return { attemptId: attempt.id };
    });
  }

  async function queueOnce(uid, email, completedAt, time, backfillApproval) {
    const ref = deliveries.doc(emailKey(config, uid));
    return db.runTransaction(async tx => {
      if ((await tx.get(ref)).data()) return false;
      enqueue(tx, ref, config, uid, email, completedAt, time, backfillApproval);
      return true;
    });
  }

  async function reconcile(snapshot) {
    const user = await lookupUser(snapshot.id);
    return db.runTransaction(async tx => {
      const signup = (await tx.get(snapshot.ref)).data();
      if (signup?.status !== 'pending' || signup.attempt?.id !== snapshot.data().attempt?.id) return {};
      const time = now();
      const evidence = passwordEvidence(user);
      if (!signup.attempt.reported && evidence.changedAt !== null
        && evidence.changedAt === signup.attempt.baseline.changedAt) {
        tx.update(snapshot.ref, time < config.end + attemptLifetime
          ? { checkAt: Math.min(config.end + attemptLifetime, time + 30 * minute) }
          : { status: 'closed', checkAt: null, updatedAt: time });
        return {};
      }
      return settle(tx, snapshot.ref, signup, snapshot.id, user, time);
    });
  }

  async function approveSignup(uid, completedAt, reason) {
    if (!config.tracking || !eligible(config, completedAt) || !reason?.trim()) throw Error('Review requires evidence of an in-window completion.');
    const user = await lookupUser(uid);
    const ref = signups.doc(uid);
    await db.runTransaction(async tx => {
      const signup = (await tx.get(ref)).data();
      if (signup?.status !== 'review' || !user || user.disabled || !user.emailVerified || user.email !== signup.email) {
        throw Error('An eligible account in the review queue is required.');
      }
      if (config.scope === 'test' && user.email.toLowerCase() !== config.testInbox) throw Error('The review is outside the test inbox.');
      const time = now();
      if (completedAt > time) throw Error('A completion cannot be in the future.');
      const delivery = deliveries.doc(emailKey(config, uid));
      if (!(await tx.get(delivery)).data()) enqueue(tx, delivery, config, uid, signup.email, completedAt, time);
      tx.update(ref, { status: 'eligible', completedAt, reviewReason: reason.trim(), reviewedAt: time });
    });
  }

  async function dispatch(snapshot, send, link) {
    if (!config.delivery) return;
    const message = giftMessage(link);
    const lock = randomUUID();
    const claimed = await db.runTransaction(async tx => {
      const job = (await tx.get(snapshot.ref)).data();
      const time = now();
      if (!job || job.nextActionAt === null || job.nextActionAt > time || job.scope !== config.scope
        || job.campaignId !== config.id) return null;
      if (job.state === 'sending') {
        tx.update(snapshot.ref, { state: 'review', reason: 'acceptance-unknown', nextActionAt: null });
        return null;
      }
      if (job.state !== 'queued') return null;
      if (!eligible(config, job.completedAt) || time < config.start
        || (config.scope === 'test' && job.email.toLowerCase() !== config.testInbox)) {
        tx.update(snapshot.ref, { state: 'review', reason: 'delivery-configuration-mismatch', nextActionAt: null });
        return null;
      }
      tx.update(snapshot.ref, { state: 'sending', lock, attempts: job.attempts + 1, nextActionAt: time + sendLease });
      return job;
    });
    if (!claimed) return;

    let update;
    let result;
    try {
      const user = await lookupUser(claimed.uid);
      if (!user || user.disabled || !user.emailVerified || user.email !== claimed.email) {
        update = { state: 'review', reason: 'recipient-changed', nextActionAt: null };
      }
    } catch {
      result = { status: 'retry' };
    }
    if (!update && !result) {
      const domain = config.from.split('@')[1].toLowerCase();
      const messageId = `<${snapshot.id}@${domain}>`;
      try {
        result = await send({
          ...message,
          from: { name: config.senderName, address: config.from },
          replyTo: { name: config.senderName, address: config.replyTo },
          to: config.scope === 'test' ? config.testInbox : claimed.email,
          messageId
        });
      } catch {
        result = { status: 'unknown' };
      }
    }
    if (!update) {
      const time = now();
      if (result?.status === 'accepted') {
        update = { state: 'accepted', acceptedAt: time, messageId: result.messageId, nextActionAt: null };
      } else if (result?.status === 'retry' && claimed.attempts + 1 < maxAttempts) {
        update = { state: 'queued', nextActionAt: time + minute * 2 ** claimed.attempts };
      } else if (result?.status === 'retry' || result?.status === 'rejected') {
        update = { state: 'failed', reason: 'delivery-rejected', nextActionAt: null };
      } else {
        update = { state: 'review', reason: 'acceptance-unknown', nextActionAt: null };
      }
    }
    await db.runTransaction(async tx => {
      const job = (await tx.get(snapshot.ref)).data();
      if (job?.state === 'sending' && job.lock === lock) tx.update(snapshot.ref, update);
    });
  }

  return { signups, deliveries, track, reconcile, approveSignup, dispatch, queueOnce };
}

function usableAccount(user, config) {
  return Boolean(user && !user.disabled && user.emailVerified && emailPattern.test(user.email ?? '')
    && (config.scope !== 'test' || user.email.toLowerCase() === config.testInbox));
}

module.exports = { configuration, createCampaign, signupResult, utc, googleSignup, usableAccount, eligible };
