const title = 'The Night of Hearths';
const copy = [
  'Hi, adventurer!',
  "As promised, here's your free solo-play adventure, The Night of Hearths! 🎁",
  title,
  'We hope you enjoy playing it and have a wonderful time exploring this little adventure.',
  "Thank you so much for signing up to our website and supporting Verseluft. We're happy to have you with us, and we can't wait to share more adventures with you in 2027!",
  'Happy New Year!',
  'The Verseluft Team'
];

function giftLink(value) {
  const url = new URL(value);
  if (url.origin !== 'https://drive.google.com' || url.username || url.password || url.hash
    || !/^\/file\/d\/[A-Za-z0-9_-]+\/view$/.test(url.pathname)
    || !['', '?usp=sharing'].includes(url.search)) throw Error('The gift URL secret is invalid.');
  return url.href;
}

function giftMessage(value) {
  const link = giftLink(value);
  const paragraphs = copy.map((paragraph, index) => {
    const content = index === 2 ? `<a href="${link}" style="color:#713c28">${title}</a>` : paragraph;
    return `<p style="margin:0 0 16px">${content}</p>`;
  });
  return {
    subject: 'Your New Year Gift – The Night of Hearths',
    text: copy.map((paragraph, index) => index === 2 ? `${title}\n${link}` : paragraph).join('\n\n'),
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:24px;color:#26211f;font:16px/1.6 Arial,sans-serif"><div style="max-width:560px;margin:0 auto">${paragraphs.join('')}</div></body></html>`
  };
}

module.exports = { giftMessage };
