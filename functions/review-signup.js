const { configuration, createCampaign, utc } = require('./new-year-gift');
const { runtime } = require('./runtime');

async function main() {
  const [uid, timestamp, reason, ...unexpected] = process.argv.slice(2);
  const completedAt = utc(timestamp);
  if (!uid || completedAt === null || !reason?.trim() || unexpected.length) {
    throw Error('Usage: node review-signup.js UID COMPLETED_AT_UTC "Evidence and reviewer identifier"');
  }
  const campaign = createCampaign({ ...runtime(), config: configuration(process.env) });
  await campaign.approveSignup(uid, completedAt, reason);
  console.log('Signup reviewed and gift queued. Delivery follows the configured mode.');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
