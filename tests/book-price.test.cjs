const test = require('node:test');
const assert = require('node:assert/strict');
const { choosePrice, productId } = require('../library/book-price.js');

const now = Date.parse('2026-12-31T12:00:00Z');
const book = { storeUrl: 'https://www.drivethrurpg.com/en/product/7', price: { amount: 13, display: '£13.00' } };
const snap = (record) => ({ schemaVersion: 1, prices: { 7: { currency: 'USD', checkedAt: '2026-12-31T06:00:00Z', ...record } } });

test('shows the store price for the linked product', () => {
  assert.deepEqual(choosePrice(book, snap({ amount: 16.5, regularAmount: 16.5, onSale: false }), now), { display: '$16.50', regular: '' });
  assert.deepEqual(choosePrice(book, snap({ amount: 8.25, regularAmount: 16.5, onSale: true }), now), { display: '$8.25', regular: '$16.50' });
});

test('stops showing an unconfirmed sale price', () => {
  const old = '2026-12-20T06:00:00Z';
  assert.deepEqual(choosePrice(book, snap({ amount: 8.25, regularAmount: 16.5, onSale: true, checkedAt: old }), now), { display: '$16.50', regular: '' });
  assert.equal(choosePrice(book, snap({ amount: 8.25, onSale: true, checkedAt: old }), now).display, '£13.00');
  assert.equal(choosePrice(book, snap({ amount: 9, regularAmount: 9, onSale: false, checkedAt: old }), now).display, '$9.00');
});

test('falls back to the catalog price', () => {
  for (const value of [null, {}, snap({ amount: 'x' }), { schemaVersion: 1, prices: {} }]) {
    assert.equal(choosePrice(book, value, now).display, '£13.00');
  }
  assert.equal(choosePrice({ storeUrl: null, price: null }, null, now), null);
});

test('reads only DriveThruRPG product links', () => {
  assert.equal(productId('https://www.drivethrurpg.com/en/product/513234'), '513234');
  assert.equal(productId('https://evil.test/en/product/1'), null);
});
