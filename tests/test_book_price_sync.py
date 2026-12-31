import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('price_sync', ROOT / 'dashboard/tasks/sync_book_prices.py')
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)
STORE = 'https://www.drivethrurpg.com/en/product/'


def product(number, price=8.25, on_sale=False, options=None):
    return {'attributes': {'productId': number, 'onSale': on_sale, 'options': options or [
        {'type': 'digital', 'price': price, 'msrp': '99.0000', 'enabled': 1}]}}


class PriceSyncTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.books = Path(self.folder.name, 'books.json')
        self.prices = Path(self.folder.name, 'book-prices.json')

    def run_sync(self, fetcher, numbers=(1, 2)):
        self.books.write_text(json.dumps({'schemaVersion': 1, 'books': [
            {'storeUrl': f'{STORE}{number}'} for number in numbers] + [{'storeUrl': None}]}))
        return sync.sync(self.books, self.prices, fetcher)

    def saved(self):
        return json.loads(self.prices.read_text())['prices']

    def test_store_links(self):
        self.assertEqual(sync.product_id(STORE + '513234'), '513234')
        self.assertEqual(sync.product_id('https://www.drivethrurpg.com/product/12/Name?affiliate_id=3'), '12')
        for value in [None, '', 'http://www.drivethrurpg.com/en/product/1', 'https://evil.test/en/product/1',
                      'https://www.drivethrurpg.com.evil.test/en/product/1', STORE + '12abc']:
            self.assertIsNone(sync.product_id(value))

    def test_sale_keeps_the_regular_price_seen_before_it(self):
        self.run_sync(lambda ids: {'data': [product(1, 16.5), product(2, 5, True)]})
        self.run_sync(lambda ids: {'data': [product(1, 8.25, True), product(2, 5, True)]})
        self.assertEqual((self.saved()['1']['amount'], self.saved()['1']['regularAmount']), (8.25, 16.5))
        self.assertNotIn('regularAmount', self.saved()['2'])

    def test_uses_digital_price_not_print(self):
        record = sync.parse_product(product(1, options=[
            {'type': 'book', 'price': 3.0, 'enabled': 1}, {'type': 'digital', 'price': 1.0, 'enabled': 0},
            {'type': 'digital', 'price': 8, 'enabled': 1}])['attributes'])
        self.assertEqual(record['amount'], 8.0)

    def test_failures_keep_last_good_prices(self):
        self.run_sync(lambda ids: {'data': [product(1), product(2)]})
        before = self.prices.read_bytes()

        def blocked(ids):
            raise OSError('blocked')
        successes, errors = self.run_sync(blocked)
        self.assertEqual((successes, len(errors), self.prices.read_bytes()), ([], 2, before))
        old = self.saved()['2']
        successes, errors = self.run_sync(lambda ids: {'data': [product(1, 9), product(2, -1)]})
        self.assertEqual((successes, [error[0] for error in errors]), (['1'], ['2']))
        self.assertEqual((self.saved()['1']['amount'], self.saved()['2']), (9.0, old))

    def test_batches_large_catalogs(self):
        calls = []

        def fetcher(ids):
            calls.append(len(ids))
            return {'data': [product(int(value)) for value in ids]}
        self.assertEqual(len(self.run_sync(fetcher, range(1, 46))[0]), 45)
        self.assertEqual(calls, [20, 20, 5])


if __name__ == '__main__':
    unittest.main()
