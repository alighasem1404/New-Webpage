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

## Adult-rated books

DriveThruRPG hides adult-rated products from visitors and from accounts that have
not turned on **Show adult content**. To read their prices:

1. Sign in to DriveThruRPG, open the account settings, and turn on
   **Show adult content**.
2. In the account area, create an **Application Key**.
3. On each computer or server that runs the job, save the key on one line in
   `~/.config/verseluft/drivethrurpg.key`, readable only by you (`chmod 600`).
   On cPanel this is `/home/ACCOUNT/.config/verseluft/`, outside `public_html`.
   Never put the key in this repository.

## What the page shows

- Prices are for the digital edition, in US dollars, as DriveThruRPG reports them.
- During a sale the regular price is crossed out beside the sale price. The regular
  price is the one last recorded outside a sale. DriveThruRPG's own "msrp" value is
  not used, because for some titles it is higher than the price they normally sell at.
- A sale price that has not been confirmed for three days is replaced by the regular
  price, so an ended sale is not advertised if the job stops.
- Adult-rated books need the key described below. Without it they keep the list
  price in `books.json`, and the job names them in its output each time.
- If a refresh fails, the last good prices are kept.

DriveThruRPG does not document this price service, so it can change without notice.
If prices stop updating, check the cron output first.

## Verification

```sh
python -m unittest discover -s tests -p "test_book_price_sync.py"
node --test tests/book-price.test.cjs
```
