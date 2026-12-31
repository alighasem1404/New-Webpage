# Automatic DriveThruRPG book prices

Book pages show the price in `library/data/book-prices.json`.
`dashboard/tasks/sync_book_prices.py` refreshes that file by reading each book's
**Buy this book** link (`storeUrl` in `books.json`) and asking DriveThruRPG for
that product's price. To change which product a book uses, change its `storeUrl`.

## Enable on cPanel hosting

1. Upload `library/` and `dashboard/tasks/`. Python 3.9 or newer is needed, and the
   host must allow HTTPS requests to `api.drivethrurpg.com` and writing to
   `library/data/`.
2. Run this once in cPanel Terminal, replacing `ACCOUNT`:

   ```sh
   /usr/bin/python3 /home/ACCOUNT/public_html/dashboard/tasks/sync_book_prices.py
   ```

3. Add the same command in **Cron Jobs**, for example every six hours
   (`17 */6 * * *`).

## What the page shows

- Prices are for the digital edition, in US dollars, as DriveThruRPG reports them.
- During a sale the regular price is crossed out beside the sale price. The regular
  price is the one last recorded outside a sale. DriveThruRPG's own "msrp" value is
  not used, because for some titles it is higher than the price they normally sell at.
- A sale price that has not been confirmed for three days is replaced by the regular
  price, so an ended sale is not advertised if the job stops.
- Books DriveThruRPG does not list publicly keep the list price in `books.json`.
  The job names them in its output each time.
- If a refresh fails, the last good prices are kept.

DriveThruRPG does not document this price service, so it can change without notice.
If prices stop updating, check the cron output first.

## Verification

```sh
python -m unittest discover -s tests -p "test_book_price_sync.py"
node --test tests/book-price.test.cjs
```
