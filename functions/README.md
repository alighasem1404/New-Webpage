# New Year gift campaign

The code defaults to tracking off and delivery disabled. Campaign records use the named Firestore database `ai-studio-firebaseadmincon-ff83be65-8bc2-4103-b245-cdff9f69ca85`. The browser never accesses campaign records. It calls a Firebase Function using its signed-in account. The callable and worker use the Admin SDK for the campaign database.

## Launch in this order

1. **Owner:** Sign in to Firebase/Google Cloud with access to `verseluft-517010`, choose the one test inbox, and confirm the provider authorized to send as `info@verseluft.com`. Confirm the project can already deploy Cloud Functions, Cloud Scheduler and use Secret Manager. If a billing upgrade is required, stop for the owner’s decision.
2. **Operator with read access:** Review the published rules on the named Firestore database. Simulate anonymous and ordinary signed-in users attempting get, list, create, update and delete on the campaign root, signups and deliveries. Check every overlapping wildcard. No client rule should allow access to `new_year_gift_campaigns/{campaignId}` or its descendants. If a change is needed, edit a copy and show the owner the diff against the published rules. Adding a deny cannot override an overlapping allow. This repository does not deploy Firestore rules.
3. **Project owner or IAM admin:** In Secret Manager, create `NEW_YEAR_GIFT_DRIVE_URL` using the Drive URL from the private campaign brief. Create an SMTP secret holding the authorized provider’s authenticated `smtp:` (STARTTLS) or `smtps:` URL. Set the SMTP secret **name** in `NEW_YEAR_GIFT_SMTP_SECRET`. Keep both values out of the public repository, shell history, and local environment files. Give only the worker access to the two secrets. Give the runtime identities only the campaign database and Firebase user lookup permissions they need. The default From and Reply-To both use `Verseluft <info@verseluft.com>`, configurable through the three sender fields in [.env.example](.env.example).
4. **With the owner’s explicit approval to deploy and send a test:** Use a test Firebase project with the same named database ID and appropriate test rules. Set `NEW_YEAR_GIFT_TRACKING=true`, `NEW_YEAR_GIFT_DELIVERY=test`, `NEW_YEAR_GIFT_TEST_INBOX` to the chosen address and a test window covering the test. The test account must use that address. The backend accepts only that inbox and uses separate `-test` records. Test new email/password and Google signups, and a returning Google login. Verify the Firebase Auth provider and password timestamp, one delivery per account, both MIME versions, From/Reply-To, domain authentication, and that the link works when signed out. A real email/password signup also sends Firebase’s confirmation email. Keep live delivery disabled.
5. **With the owner’s explicit approval to push and deploy:** In production enable tracking with `NEW_YEAR_GIFT_DELIVERY=disabled`. Set `NEW_YEAR_GIFT_AUTOMATIC_FROM_UTC` to a planned cutoff at or after both signup surfaces are ready. Deploy the Functions first, then publish the updated login on both the Firebase account origin and the public site through their existing paths. The callable uses `us-central1`. If rollout finishes after the planned cutoff, extend the backfill cutoff through the actual rollout. The queue deduplicates overlaps.
6. **Operator previews, owner approves:** Once the cutoff has passed, run the read-only backfill below for the time from January 1 up to the cutoff. Review Google and email/password candidates. Only after the owner approves the exact review file, queue the approved rows with production delivery still disabled. Any row whose Auth evidence changed must be reviewed again.
7. **Only with the owner’s explicit go-ahead to send to real users:** Switch the production worker to `live` and deploy that worker configuration. Use the same campaign ID, named database and UTC dates. Monitor accepted, failed and held records. To stop dispatch, set the worker back to `disabled` and redeploy it. While live delivery is enabled, gifts already queued for in-window registrations can go out after January 10.

## Private backfill

Use operator Application Default Credentials and Node 22. Confirm the deployed worker is disabled before applying. Run from `functions/` with an environment file for production that sets `NEW_YEAR_GIFT_DELIVERY=disabled`.

```sh
export GOOGLE_CLOUD_PROJECT=verseluft-517010
review_dir=$(mktemp -d)
node --env-file=.env.verseluft-517010 backfill.js preview "$review_dir/review.json" "$cutoff_utc"
```

Set `cutoff_utc` to the exclusive rollout cutoff in ISO UTC format before running the preview. The file stays outside the repository and contains private email addresses. Preview only reads Firebase Auth data. For verified Google-only accounts, use the Auth creation timestamp. For verified email/password accounts, Auth exposes the most recent password update, which may be a reset. Confirm that the reported timestamp represents registration before approving. Leave rows with missing or inconclusive evidence unapproved.

Set `approved` to `true` only for confirmed rows and add an `evidence` note to each. Keep the approved file and digest private. Queue only after the owner approves that exact file.

```sh
shasum -a 256 "$review_dir/review.json"
node --env-file=.env.verseluft-517010 backfill.js apply "$review_dir/review.json" "$approved_sha256"
```

Set `approved_sha256` to the approved digest. The apply command rechecks each approved account and writes only the campaign’s delivery queue. It does not contact SMTP. Re-running the same approval cannot add another gift for an already queued UID.

## Review

Review `signups` with status `review` beneath the campaign document. Verify the account, signup evidence and actual first password-save time. Do not treat the latest password timestamp alone as proof. Set `GOOGLE_CLOUD_PROJECT` explicitly. With operator ADC and the same campaign configuration, run `node --env-file=.env.PROJECT review-signup.js UID COMPLETED_AT_UTC "Evidence and reviewer identifier"` from the Functions directory. This queues the same one-per-user delivery record. Include no passwords, links, or credentials in the review note.

Deliveries in state `review` with `acceptance-unknown` require provider investigation using the stable message ID formed from the delivery document ID and sender domain. Leave uncertain messages paused. SMTP has no idempotency guarantee across submissions. Automatic retries are limited to explicit temporary rejections or failures before the send was attempted.
