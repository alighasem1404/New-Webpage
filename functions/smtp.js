const { createTransport } = require('nodemailer');

async function createSmtpSender(smtpUrl) {
  const url = new URL(await smtpUrl());
  if (!['smtp:', 'smtps:'].includes(url.protocol) || !url.hostname || !url.username || !url.password) {
    throw Error('An authenticated SMTP URL is required.');
  }
  const secure = url.protocol === 'smtps:';
  const transport = createTransport({
    host: url.hostname,
    port: url.port ? Number(url.port) : (secure ? 465 : 587),
    secure,
    requireTLS: !secure,
    auth: { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000
  });
  return async message => {
    try {
      const info = await transport.sendMail(message);
      if (info.accepted?.length === 1 && !info.rejected?.length) {
        return { status: 'accepted', messageId: info.messageId || message.messageId };
      }
      return { status: 'unknown' };
    } catch (error) {
      // Only an explicit SMTP reply establishes that the server rejected the message.
      if (error.responseCode >= 400 && error.responseCode < 500) return { status: 'retry' };
      if (error.responseCode >= 500 && error.responseCode < 600) return { status: 'rejected' };
      return { status: 'unknown' };
    }
  };
}

module.exports = { createSmtpSender };
