# Deployed Cloudflare workers (live proxies)

Source of the Oref live proxies as deployed on 2026-11-03.
- `redmap-live-api` serves api2.redmap.me. The deployed script is named `redmap-live-api2`
  (there is no script called `redmap-live-api` on the account); `redmap-live-api3` and
  `redmap-live-api-dev` run the same source.
- `redmap-live-backup` serves api.redmap.me, deployed as `redmap-live-backup2`;
  `redmap-live-backup3` runs the same source. This is the client's first failover, so it
  carries the same INFLIGHT_UPSTREAM code and the same exposure.

History upstream path is case-sensitive. `/WarningMessages/alert/History/AlertsHistory.json`
returns 404 on oref.org.il; the documented `/warningMessages/alert/History/AlertsHistory.json` works.
The worker tries the documented path first and falls through only on an upstream 404.
All other statuses pass through unchanged. No empty fallback. `X-Upstream-Target` reports which path answered.
