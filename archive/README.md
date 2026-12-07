# Archived features

Donna (voice assistant) and Money (budgets, Plaid) were taken out of the app
on 2026-12-06. Their front-end code is kept here, at the same paths it had
under `src/`, so it can be restored by moving it back.

Still live on purpose:
- `api/donna.js` stays deployed. The calendar's Google sync (`gcal-sync`,
  `gcal-push`, `gcal-delete`), Google connect/disconnect, notes and PDF
  extraction all go through it.
- `api/plaid/*` and the money Firestore collections are untouched.

Turned off:
- The `morning` and `evening` briefing crons (push + email) and the daily
  `plaid-sync` cron were removed from `vercel.json`. Only `gcal-sync` runs.
  The handlers are still in `api/ingest.js`.

To restore:
1. `git mv archive/src/pages/Donna.jsx archive/src/pages/Money.jsx src/pages/`
   and `git mv archive/src/components/donna archive/src/components/money src/components/`
2. Re-add them to `src/pages.config.js`, `src/components/navItems.js`
   and `isFullHeight` in `src/Layout.jsx`.
3. Put `<PushSettings />` back in the Notifications section of `src/pages/Settings.jsx`.
4. Point the OAuth callback (`api/google/oauth-callback.js`) back to `/Donna`
   if you want the result shown there instead of Settings.
5. Add the crons back to `vercel.json`:
   `/api/ingest?job=morning` at `0 11 * * *`, `/api/ingest?job=evening` at
   `0 23 * * *`, `/api/ingest?job=plaid-sync` at `0 8 * * *`.
