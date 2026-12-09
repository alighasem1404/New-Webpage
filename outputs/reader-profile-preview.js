import { bindAvatarPicker, displayAvatar } from '/profile/avatar.js';
import { addBookCover } from '/profile/book-covers.js';

const byId = id => document.getElementById(id);
const demoKey = 'verseluft.profile-preview';
const avatarKey = () => demoKey + '.avatar';
const first = byId('reader-first');
const last = byId('reader-last');
const role = byId('reader-role');
const photo = byId('reader-photo');
const status = byId('reader-form-status');

function render() {
  byId('reader-identity').textContent = [first.value, last.value].filter(Boolean).join(' ');
  byId('reader-initials').textContent = [first.value, last.value].map(name => Array.from(name)[0] ?? '').join('').toUpperCase();
  displayAvatar(photo, avatarKey());
}

try {
  const saved = JSON.parse(localStorage.getItem(demoKey) || 'null');
  if (saved) {
    first.value = saved.first;
    last.value = saved.last;
    role.value = saved.role;
  }
} catch {
  // The sample fields remain available when storage is unavailable.
}

byId('reader-form').addEventListener('submit', event => {
  event.preventDefault();
  first.value = first.value.trim();
  last.value = last.value.trim();
  if (!first.reportValidity()) return;
  try {
    localStorage.setItem(demoKey, JSON.stringify({ first: first.value, last: last.value, role: role.value }));
    status.textContent = 'Sample profile saved in this browser.';
  } catch {
    status.textContent = 'Profile preview updated. This browser could not save it.';
  }
  render();
});
photo.addEventListener('error', () => { photo.hidden = true; });
bindAvatarPicker(avatarKey, render);
addBookCover(byId('reader-demo-book'), 'complete-town-1-backerton');
addBookCover(byId('reader-demo-purchase'), 'complete-town-5-tal-doluth');
render();
