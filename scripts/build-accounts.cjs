// Firebase Hosting serves just the reader account surface on its own origin.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'firebase-account-public');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const files = new Set([
  'login/index.html', 'login/account.css', 'login/account.js',
  'login/new-year-gift.js',
  'login/firebase-auth.js', 'login/firebase-config.js', 'login/firebase-data.js', 'signup/index.html',
  'dashboard/index.html', 'profile/index.html', 'profile/profile.css',
  'profile/profile.js', 'profile/favorite-sync.js', 'profile/reader-storage.js',
  'profile/avatar.js', 'profile/book-covers.js',
  'styles.css', 'responsive.css', 'typography.css', 'buttons.css', 'layout.css',
  'library/book.css', 'library/fireflies.js', 'hero-carousel.js',
  'assets/images/Verseluft logo.webp', 'favicon.png', 'index.html'
]);
for (const [, asset] of read('hero-carousel.js').matchAll(/'\/(assets\/covers\/[^'/]+\.webp)'/g)) files.add(asset);
for (const [, font] of read('styles.css').matchAll(/url\('(assets\/fonts\/[^']+\.woff2?)'\)/g)) files.add(font);

// Reject unexpected files instead of uploading stale output or private site data.
function inspect(folder) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const item = path.join(folder, entry.name);
    const relative = path.relative(out, item).split(path.sep).join('/');
    if (entry.isDirectory()) inspect(item);
    else if (!entry.isFile() || !files.has(relative)) throw Error('Unexpected Hosting file: ' + relative);
  }
}
if (fs.existsSync(out)) {
  if (!fs.lstatSync(out).isDirectory()) throw Error('Expected a Hosting output directory');
  inspect(out);
}
for (const name of files) {
  if (name.split('/').includes('..')) throw Error('Invalid asset path');
  const target = path.join(out, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (name === 'index.html') {
    // Serve a small entry page even when the host doesn't apply the root redirect.
    fs.writeFileSync(target, '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<meta http-equiv="refresh" content="0;url=/login/"><title>Verseluft account</title>' +
      '</head><body><a href="/login/">Open your Verseluft account</a></body></html>');
  } else if (name.endsWith('/index.html')) {
    let html = read(name)
      .replace('href="/" aria-label="Verseluft home"', 'href="https://verseluft.com/" aria-label="Verseluft home"')
      .replace(/href="\/library\/(?:#catalog)?"/g, 'href="https://www.drivethrurpg.com/en/publisher/30061/verseluft"');
    if (name === 'login/index.html') {
      html = html.replace('<head>', '<head>\n  <meta name="verseluft-account-hosting">');
    }
    fs.writeFileSync(target, html);
  } else {
    fs.copyFileSync(path.join(root, name), target);
  }
}
console.log('Prepared ' + files.size + ' reader account files for Firebase Hosting.');
