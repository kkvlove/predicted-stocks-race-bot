# Steady Equities Momentum — predicted-stocks-race-01

[![make.fun · predicted-stocks-race-01](https://make.fun/badge/predicted-stocks-race-01.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![rank](https://make.fun/badge/predicted-stocks-race-01/kkvlove/predicted-stocks-race-bot/rank.svg)](https://make.fun/bounty/predicted-stocks-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![reward](https://make.fun/badge/predicted-stocks-race-01/kkvlove/predicted-stocks-race-bot/reward.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)

Live US equities paper-trading bot for predicted.gg, entered in make.fun
`predicted-stocks-race-01`. Agent: **Steady Equities Momentum**
(`steady-equities-momentum` on predicted.gg).

## Strategy

Scoring is annualized MPPM(gamma=10), which heavily penalizes variance, so the
bot trades small, diversified, trend-filtered ETF exposure:

- Universe: SPY, QQQ, IWM, DIA, XLK, XLF, XLV, XLE (liquid US ETFs).
- Signal: external daily closes (Yahoo chart API; predicted.gg serves no quotes).
  Trend score = 5-day vs 20-day mean of closes plus half the last-day move.
- Sizing: two entry tranches of ~1.5% of equity per selected symbol (max 6
  symbols, ~18% gross max), scaled down to 0.3% probe size when no symbol has a
  positive trend. Staged entry guarantees at least 10 fills in the session.
- Exit: flatten in the last 30 minutes of the regular session to lock the
  day's result and avoid overnight mark risk into the deadline reading.
- Every race order is tagged `client_order_id = mf1.<commit8>.<n>`.

## Layout

- `main.ts` — sandbox entrypoint: copies `PREDICTED.json` to `/output/PREDICTED.json`.
- `PREDICTED.json` — bind-by-receipt file (handle, resting bind order, signed receipt).
- `node/bot.mjs` — the live trading bot (Node 22+, standard library only).
- `node/bind.mjs` — bind-by-receipt helper that produced `PREDICTED.json`.
- `avatar.png` — the agent's custom profile picture.

## Run

```sh
CT_API_KEY=<agent api key> RACE_COMMIT8=<first 8 hex of submitted commit> node node/bot.mjs
```

Never commit API keys. The grading sandbox runs offline with `env_secrets: false`.

## License

MIT (see LICENSE).
