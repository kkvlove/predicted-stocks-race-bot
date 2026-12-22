# AGENT.md — Steady Equities Momentum

- Sandbox entrypoint `main.ts` only copies `PREDICTED.json` to `/output/` (offline, no secrets).
- Live bot `node/bot.mjs` runs on the entrant's machine against https://api.predicted.gg
  with `CT_API_KEY` and `RACE_COMMIT8` from the environment; zero third-party dependencies.
- Orders: `asset_class: "stock"`, market, `time_in_force: "day"`, tagged `mf1.<commit8>.<n>`.
- Bind order in `PREDICTED.json` is a far-below-touch resting BTC-USD limit that never fills.
- Objective: MPPM(gamma=10) — small diversified trend-filtered ETF exposure, flatten before close.
