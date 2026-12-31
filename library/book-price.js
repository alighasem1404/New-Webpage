/* Chooses the price a book page shows from the DriveThruRPG snapshot. */
(function (root) {
  const STALE_AFTER = 3 * 24 * 60 * 60 * 1000;

  function productId(storeUrl) {
    try {
      const url = new URL(storeUrl);
      if (url.protocol !== 'https:' || !['drivethrurpg.com', 'www.drivethrurpg.com'].includes(url.host)) return null;
      return url.pathname.match(/^\/(?:[a-z]{2}\/)?product\/(\d+)(?:\/|$)/)?.[1] || null;
    } catch { return null; }
  }

  const format = (amount, currency) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);

  function fromCatalog(price) {
    const display = typeof price?.display === 'string' ? price.display.trim() : '';
    if (!display) return null;
    const regular = typeof price.regularDisplay === 'string' ? price.regularDisplay.trim() : '';
    const discounted = Boolean(regular) && Number.isFinite(price.regularAmount) && Number.isFinite(price.amount)
      && price.regularAmount > price.amount;
    return { display, regular: discounted ? regular : '' };
  }

  function choosePrice(book, snapshot, now = Date.now()) {
    const id = productId(book.storeUrl);
    const record = id && snapshot?.schemaVersion === 1 ? snapshot.prices?.[id] : null;
    const checked = Date.parse(record?.checkedAt);
    if (!record || !Number.isFinite(record.amount) || record.currency !== 'USD' || !Number.isFinite(checked)) {
      return fromCatalog(book.price);
    }
    const hasRegular = Number.isFinite(record.regularAmount);
    // An old sale price may have ended, so stop advertising it.
    if (now - checked > STALE_AFTER && record.onSale) {
      return hasRegular ? { display: format(record.regularAmount, record.currency), regular: '' } : fromCatalog(book.price);
    }
    const discounted = record.onSale && hasRegular && record.regularAmount > record.amount;
    return {
      display: format(record.amount, record.currency),
      regular: discounted ? format(record.regularAmount, record.currency) : ''
    };
  }

  const api = { productId, choosePrice };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VerseluftBookPrice = api;
}(globalThis));
