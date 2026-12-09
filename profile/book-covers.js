let coversById;

export async function addBookCover(link, bookId) {
  coversById ??= fetch('/library/data/books.json')
    .then(response => {
      if (!response.ok) throw new Error('Could not load the Library catalog.');
      return response.json();
    })
    .then(({ books }) => new Map(books.map(book => [String(book.id ?? book.slug), book.coverImage])))
    .catch(() => new Map());

  const source = (await coversById).get(bookId);
  if (typeof source !== 'string' || !source.startsWith('/assets/') || !link.isConnected) return;

  const cover = document.createElement('img');
  cover.className = 'reader-saved-cover';
  cover.alt = '';
  cover.width = 52;
  cover.height = 68;
  cover.loading = 'lazy';
  cover.addEventListener('error', () => cover.remove(), { once: true });
  cover.src = source;
  link.prepend(cover);
}
