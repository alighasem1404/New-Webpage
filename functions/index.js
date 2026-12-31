const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { logger } = require('firebase-functions');
const { configuration, createCampaign } = require('./new-year-gift');
const { runtime } = require('./runtime');
const { createSmtpSender } = require('./smtp');
const { giftMessage } = require('./new-year-gift-template');

exports.newYearGiftSignup = onCall({ timeoutSeconds: 30, maxInstances: 5 }, async request => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required.');
  const config = configuration(process.env);
  if (!config.tracking) return {};
  const { action } = request.data ?? {};
  const token = request.auth.token;
  if (token.firebase?.sign_in_provider !== (action === 'google' ? 'google.com' : 'password')
    || (action === 'reserve' ? token.email_verified === true : token.email_verified !== true)) return {};
  const campaign = createCampaign({ ...runtime(), config });
  try {
    return await campaign.track(request.auth.uid, request.data);
  } catch {
    logger.warn('New Year gift signup tracking did not finish.');
    throw new HttpsError('unavailable', 'Campaign tracking is temporarily unavailable.');
  }
});

exports.newYearGiftWorker = onSchedule({
  schedule: 'every 2 minutes',
  timeZone: 'Etc/UTC',
  timeoutSeconds: 120,
  maxInstances: 1
}, async () => {
  const config = configuration(process.env);
  if (!config.tracking) return;
  const services = runtime();
  const campaign = createCampaign({ ...services, config });
  const time = Date.now();
  const signups = await campaign.signups.where('checkAt', '>=', 0).where('checkAt', '<=', time).orderBy('checkAt').limit(20).get();
  // A single unavailable account must not stop other signups from being reconciled.
  const recoveries = await Promise.allSettled(signups.docs.map(doc => campaign.reconcile(doc)));
  if (recoveries.some(result => result.status === 'rejected')) logger.warn('Some gift signup checks did not finish.');
  if (!config.delivery || time < config.start) return;

  const jobs = await campaign.deliveries.where('nextActionAt', '>=', 0).where('nextActionAt', '<=', time).orderBy('nextActionAt').limit(10).get();
  if (jobs.empty) return;
  let send;
  let link;
  try {
    link = await services.readSecret(config.giftSecret);
    giftMessage(link);
    send = await createSmtpSender(() => services.readSecret(config.smtpSecret));
  } catch {
    logger.error('Gift delivery is paused because the gift link or SMTP secret is unavailable.');
    return;
  }
  const sends = await Promise.allSettled(jobs.docs.map(doc => campaign.dispatch(doc, send, link)));
  if (sends.some(result => result.status === 'rejected')) logger.warn('Some gift deliveries did not finish.');
});
