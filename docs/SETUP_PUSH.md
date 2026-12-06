# Push alerts on the website (xauusdterminal.com)

The chart's **Notifications** button (Levels tab, Alerts box) subscribes the signed-in browser to Web Push. Price-level,
BOS / CHoCH and sweep alerts then reach the device while the app is closed:

- The page sends its armed alerts, the chart's timeframe and time zone to `POST /api/push` with its push subscription,
  again after every change; `DELETE /api/push` stops it; `GET /api/push` gives the site's public key and what was pushed
  while the page was closed (the page lists it and disarms the levels that fired).
- A cron trigger every minute (`worker/alerts.mjs`, `pushRun` in `worker/index.mjs`) reads the subscriptions. Nothing is
  fetched or written unless a device has an alert armed. Levels are checked against biquote's minute candles (high for a
  level above the price, low for one below); BOS / CHoCH and sweeps against the closed candles of the chart's timeframe,
  with the page's own functions (`worker/engine.gen.mjs`, generated from `web/xau-live.html` by
  `web/tools/gen_engine.mjs`; the site build regenerates it and a test checks the committed copy).
- Messages are encrypted for the browser (RFC 8291) and signed with the site's VAPID key (RFC 8292) in
  `worker/webpush.mjs`, WebCrypto only. The service worker (`web/sw.js`) shows them and opens the chart on a tap.
- One device per account: a subscription belongs to the session that made it, so it stops when the account signs in
  elsewhere, signs out, expires or is disabled. Only the browsers' own push services are accepted as addresses.
- Setup alerts and the sound still need the page open.

**Key:** the Worker secret `VAPID_PRIVATE` holds the site's key pair as a JSON Web Key (EC P-256 with `d`, `x`, `y`). It
was generated inside Cloudflare and never shown. Without it push is off (the page says alerts need it open). A new key
makes every device subscribe again the next time its page opens.

**iPhone / iPad:** Web Push works only for the app added to the Home Screen (iOS 16.4 or later).

---

# Remote push notifications for the old Android app (optional)

AURUM XAU always shows **local** notifications for alerts received over the live WebSocket while the app is running.
To receive alerts while the app is closed, Android needs Firebase Cloud Messaging (FCM) via the Expo push service:

1. Create a free Expo account and run `npx eas-cli@latest init` inside `mobile/` — this adds `extra.eas.projectId` to the app config.
2. Create a Firebase project, add an Android app with package `com.aurumxau.goldintel`, download `google-services.json`
   into `mobile/` and add `"googleServicesFile": "./google-services.json"` under `expo.android` in `mobile/app.json`.
3. Upload the FCM V1 service-account key to Expo: `npx eas-cli@latest credentials` → Android → Push Notifications.
4. Rebuild the APK. On first launch the app registers its Expo push token with the backend (Health & Settings shows
   "Remote push: registered").
5. Optional: create an Expo access token and set `AURUM_EXPO_ACCESS_TOKEN` on the backend.

Android may still delay notifications under aggressive battery optimisation; exclude AURUM XAU from battery
optimisation if alerts arrive late. The backend, not the phone, monitors the market, so missed pushes never change
signal outcomes.
