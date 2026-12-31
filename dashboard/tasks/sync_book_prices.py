"""Refresh the Library's book prices from DriveThruRPG.

Each book's "Buy this book" link (storeUrl in library/data/books.json) names a
DriveThruRPG product. This task reads those products' public prices and writes
library/data/book-prices.json, which the book pages display. Run it from cPanel
cron. books.json is never changed.

DriveThruRPG shows adult-rated products only to accounts that turned on "Show
adult content". For those, save an Application Key from such an account in
~/.config/verseluft/drivethrurpg.key (outside the website). The key is optional
and is used only for products that are not listed publicly.
"""
from __future__ import annotations

import json
from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sync_campaigns import atomic_write, exclusive_lock, utc_now

ROOT = Path(__file__).resolve().parents[2]
BOOKS_PATH = ROOT / 'library/data/books.json'
PRICES_PATH = ROOT / 'library/data/book-prices.json'
LOCK_PATH = Path(__file__).with_suffix('.lock')
API_ROOT = 'https://api.drivethrurpg.com/api/vBeta/'
KEY_PATH = Path.home() / '.config/verseluft/drivethrurpg.key'
MAX_BYTES = 5_000_000
BATCH_SIZE = 20


def product_id(value):
    """Return the DriveThruRPG product number in a store link, or None."""
    try:
        parts = urlsplit(str(value))
        if parts.scheme != 'https' or parts.netloc not in ('drivethrurpg.com', 'www.drivethrurpg.com'):
            return None
    except ValueError:
        return None
    match = re.match(r'/(?:[a-z]{2}/)?product/(\d+)(?:/|$)', parts.path)
    return match.group(1) if match else None


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, file_pointer, code, message, headers, new_url):
        raise ValueError('The price service redirected unexpectedly.')


def request_json(path, params, token=None, method='GET'):
    headers = {'User-Agent': 'VerseluftPriceSync/1.0 (+https://verseluft.com/)',
               'Accept': 'application/vnd.api+json' if method == 'GET' else 'application/json'}
    if token:
        headers['Authorization'] = token
    request = Request(f'{API_ROOT}{path}?{urlencode(params)}', headers=headers, method=method)
    with build_opener(NoRedirects()).open(request, timeout=30) as response:
        body = response.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise ValueError('The price response is unexpectedly large.')
    return json.loads(body)


def fetch_products(ids, token=None):
    return request_json('products', [('siteId', 10), ('page', 1), ('pageSize', len(ids))]
                        + [('productId[]', value) for value in ids], token)


def fetch_with_key(ids):
    """Read products as the key's account, or return None when no key is saved."""
    if not KEY_PATH.exists():
        return None
    key = KEY_PATH.read_text(encoding='utf-8').strip()
    token = request_json('auth_key', {'applicationKey': key}, method='POST')['token']
    items = fetch_products(ids, token)['data']
    listed = {str(item['attributes']['productId']) for item in items}
    for value in ids:
        if value not in listed:
            try:
                items.append(request_json(f'products/{value}', {'siteId': 10}, token)['data'])
            except HTTPError:
                pass  # Reported below as a product this account cannot see.
    return {'data': items}


def money(value):
    if type(value) not in (int, float) or not 0 <= value <= 10_000:
        raise ValueError('The product has an invalid price.')
    return round(float(value), 2)


def parse_product(attributes, previous=None, checked_at=None):
    """Read the lowest digital price; the service always reports US dollars."""
    amounts = [money(option['price']) for option in attributes['options']
               if option.get('type') == 'digital' and option.get('enabled')]
    if not amounts:
        raise ValueError('The product has no digital edition for sale.')
    on_sale = attributes['onSale']
    if type(on_sale) is not bool:
        raise ValueError('The product has an invalid sale state.')
    record = {'amount': min(amounts), 'currency': 'USD', 'onSale': on_sale,
              'checkedAt': checked_at or utc_now()}
    if on_sale:
        # The service's "msrp" is a suggested price, not always what the book
        # sold for. Only repeat a regular price recorded outside the sale.
        regular = (previous or {}).get('regularAmount')
        if type(regular) in (int, float) and regular > record['amount']:
            record['regularAmount'] = regular
    else:
        record['regularAmount'] = record['amount']
    return record


def sync(books_path=BOOKS_PATH, prices_path=PRICES_PATH, fetcher=fetch_products,
         key_fetcher=fetch_with_key):
    catalog = json.loads(Path(books_path).read_text(encoding='utf-8-sig'))
    if catalog.get('schemaVersion') != 1 or not isinstance(catalog.get('books'), list):
        raise ValueError('The book list has an unsupported format.')
    ids = list(dict.fromkeys(value for book in catalog['books']
                             if (value := product_id(book.get('storeUrl')))))
    if len(ids) > 1000:
        raise ValueError('The book list is too large.')
    previous = {}
    if Path(prices_path).exists():
        cache = json.loads(Path(prices_path).read_text(encoding='utf-8-sig'))
        if cache.get('schemaVersion') != 1 or not isinstance(cache.get('prices'), dict):
            raise ValueError('The price cache has an unsupported format; it was not overwritten.')
        previous = cache['prices']
    prices = {value: previous[value] for value in ids if value in previous}
    successes, errors, unlisted = [], [], []

    def record(batch, response):
        """Save the returned prices and give back the products that were left out."""
        found = {str(item['attributes']['productId']): item['attributes'] for item in response['data']}
        for value in batch:
            if value in found:
                try:
                    prices[value] = parse_product(found[value], previous.get(value))
                    successes.append(value)
                except Exception as error:
                    errors.append((value, str(error)))
        return [value for value in batch if value not in found]

    for start in range(0, len(ids), BATCH_SIZE):
        batch = ids[start:start + BATCH_SIZE]
        try:
            unlisted.extend(record(batch, fetcher(batch)))
        except Exception as error:
            errors.extend((value, str(error)) for value in batch)
    if unlisted:
        reason = 'Not listed publicly (usually adult content), and no DriveThruRPG key is saved.'
        try:
            response = key_fetcher(unlisted)
            if response is not None:
                reason = 'The DriveThruRPG key\'s account cannot see it. Turn on "Show adult content" there.'
                unlisted = record(unlisted, response)
        except Exception as error:
            reason = f'The DriveThruRPG key did not work: {error}'
        errors.extend((value, reason) for value in unlisted)
    # A failed refresh keeps the last good prices and their timestamps.
    if successes:
        atomic_write(prices_path, {'schemaVersion': 1, 'updatedAt': utc_now(), 'prices': prices})
    return successes, errors


def main():
    try:
        with exclusive_lock(LOCK_PATH):
            successes, errors = sync()
    except Exception as error:
        print(f'Price sync failed: {error}', file=sys.stderr)
        return 1
    print(f'{utc_now()}: refreshed {len(successes)} book price(s); {len(errors)} not available.')
    for value, error in errors:
        print(f'Product {value}: {error}', file=sys.stderr)
    return 0 if successes else 1


if __name__ == '__main__':
    sys.exit(main())
