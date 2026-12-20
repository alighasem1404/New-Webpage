# Reader account – AI Studio Firestore integration

The existing Firebase Auth app (`verseluft-517010`) connects to the named Firestore database supplied by the AI Studio panel:

`ai-studio-firebaseadmincon-ff83be65-8bc2-4103-b245-cdff9f69ca85`

The auth observer runs once per loaded account module, using the main reader session only. Completing an email/Google sign-in or restoring a session creates `site_users/{uid}` on first sync and refreshes identity fields and timestamps on subsequent syncs. The temporary verification app is not synced. The profile editor refreshes the identity fields after a name change or successful email verification.

The library Save book button, saves resumed after login, and dashboard removals write/delete `site_users/{uid}/saved_books/{bookId}`. The book ID is the catalog ID (URL-encoded to prevent invalid Firestore paths). Re-saving preserves the original date, progress and notes. The existing local saved-book shelf remains available when cloud sync fails; the UI reports the partial failure. This does not migrate older local bookmarks, reconcile cloud changes back to the shelf, or add reading-progress controls.

## Before deployment

1. Confirm the named database exists in **the same Firebase project** (`verseluft-517010`) that issues reader Auth tokens. The panel and website must use that exact project and database ID. The website must not receive a service-account key or admin credential.
2. Review the existing security rules on that specific database. Do not blindly replace the panel's rules, use public rules, or let any signed-in user list the users collection. The website needs owner-only document `get`, `create` and permitted `update` for `site_users/{uid}`; owner-only `get`, `create`, permitted `update` and `delete` for its saved-book documents. Transactions require reads as well as writes. On profile create, require `uid == request.auth.uid`, `role == 'Member'`, `status == 'Active'` and empty `notes`. On update, use a field allowlist so readers cannot change role, status, notes, UID, or creation date. Validate email and verified status against Firebase Auth claims if the panel treats them as trusted identity attributes. On book writes, require `ownerId == request.auth.uid`, preserve owner/creation date on update, validate status/field sizes, and scope access to the owning UID. The panel's broader access must be authorized by trusted admin claims or its server's IAM, not a client-editable role field. A stored status by itself does not disable Firebase Auth sign-in.
3. Run `node --test tests/*.test.cjs` and `node scripts/build-accounts.cjs`. The Firestore unit tests use a mock SDK; they do not verify the live database, rules or panel.
4. Deploy the account hosting and website through their existing deployment paths. Sign in with a test reader, check the UID document in the named database and panel, save/remove a book, and verify a second reader cannot read or change the first reader's documents or elevate a role. If the browser reports permission errors, inspect the named database's rules instead of weakening access globally.

Security references: https://firebase.google.com/docs/firestore/security/rules-fields and https://firebase.google.com/docs/firestore/manage-databases.
