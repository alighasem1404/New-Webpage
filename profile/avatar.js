const byId = id => document.getElementById(id);
const supportedTypes = ['image/jpeg', 'image/png', 'image/webp'];

async function resizeAvatar(file) {
  const image = await createImageBitmap(file);
  try {
    const size = Math.min(image.width, image.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const context = canvas.getContext('2d');
    context.fillStyle = '#332614';
    context.fillRect(0, 0, 256, 256);
    context.drawImage(image, (image.width - size) / 2, (image.height - size) / 2, size, size, 0, 0, 256, 256);
    return canvas.toDataURL('image/jpeg', .85);
  } finally {
    image.close();
  }
}

export function getStoredAvatar(key) {
  try {
    const avatar = key && localStorage.getItem(key);
    return avatar?.startsWith('data:image/jpeg;base64,') ? avatar : '';
  } catch {
    return '';
  }
}

export function displayAvatar(photo, key, fallback) {
  const custom = getStoredAvatar(key);
  const source = custom || (fallback?.startsWith('https://') ? fallback : '');
  photo.hidden = !source;
  if (source && photo.getAttribute('src') !== source) photo.src = source;
  if (!source) photo.removeAttribute('src');
  byId('reader-avatar-reset').hidden = !custom;
}

export function bindAvatarPicker(getKey, refresh) {
  const input = byId('reader-avatar-file');
  const choose = byId('reader-avatar-choose');
  const reset = byId('reader-avatar-reset');
  const status = byId('reader-avatar-status');
  choose.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const [file] = input.files;
    input.value = '';
    if (!file) return;
    const key = getKey();
    if (!key) return;
    if (!supportedTypes.includes(file.type) || file.size > 10 * 1024 * 1024) {
      status.textContent = 'Choose a JPG, PNG, or WebP image up to 10 MB.';
      return;
    }
    choose.disabled = reset.disabled = true;
    status.textContent = '';
    try {
      const avatar = await resizeAvatar(file);
      if (getKey() !== key) return;
      localStorage.setItem(key, avatar);
      refresh();
      status.textContent = 'Avatar saved in this browser.';
    } catch {
      status.textContent = 'Could not save the avatar. Try a different image.';
    } finally {
      choose.disabled = reset.disabled = false;
    }
  });
  reset.addEventListener('click', () => {
    const key = getKey();
    if (!key) return;
    try {
      localStorage.removeItem(key);
      refresh();
      status.textContent = 'Default avatar restored.';
      choose.focus();
    } catch {
      status.textContent = 'Could not restore the default avatar.';
    }
  });
}
