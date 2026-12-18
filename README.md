# Live Market Charts

A self-hosted market dashboard that runs in your browser: live charts, drawings, Pine Script,
alerts, paper trading and portfolio tracking. You run it on your own computer or server, it keeps
your data there, and one password protects it. The app calls itself **Market Dashboard**.

![Three charts in one layout, with Bollinger Bands, RSI, MACD and Supertrend, a compared market, and a watchlist](.github/images/charts.png)

_The prices in this picture are made-up sample data._

## What it does

- **Charts.** Up to 16 in one layout, which can share their market, timeframe, crosshair and
  scrolling. Candles, hollow candles, bars, line, area, baseline, columns, Heikin Ashi, Renko and
  Line Break. Compare markets on one chart, and save as many layouts as you like.
- **Markets.** Binance, Coinbase, OKX, Kraken, Bybit, Gate.io, MEXC and Hyperliquid, Binance and
  Bybit perpetuals, CoinGecko, DEXScreener, currencies from Frankfurter, and prediction markets from
  Polymarket and Kalshi, all without an account. Alpaca (US stocks) and CoinMarketCap work with your
  own API key.
- **Indicators and Pine Script.** 40 indicators included, and an editor to write and run your own
  Pine scripts.
- **Drawings.** Trend lines, channels, pitchforks, Fibonacci levels, long and short positions,
  shapes, brush, text and more, kept with the market you drew them on.
- **Alerts.** On a price or from a Pine script. They run on the server day and night, with the
  browser closed, and reach you by push notification or webhook.
- **Paper trading and portfolio.** Practice orders with simulated money, and a record of what you
  hold. The app never places a real order.
- **Everywhere.** Desktop, tablet and phone, where it installs like an app. 20 languages, dark and
  light.

## Run it on your platform

There are two ways to run it. Both open at <http://127.0.0.1:8080>, and the first time you open it
you choose your password:

| Way              | You need                       | Best for                                  |
| ---------------- | ------------------------------ | ----------------------------------------- |
| **Docker**       | Docker with the Compose plugin | A server, a Raspberry Pi, or any computer |
| **Start script** | Node.js 24 (24.11+) and git    | Your own Windows, macOS or Linux computer |

Jump to: [Docker](#docker-any-platform) · [Windows](#windows) · [macOS](#macos) ·
[Linux](#linux) · [Raspberry Pi](#raspberry-pi) · [Phones and tablets](#phones-and-tablets)

### Docker (any platform)

The repository has a [`compose.yaml`](compose.yaml) that builds the app and runs it. Install
[Docker Desktop](https://docs.docker.com/desktop/) on Windows or macOS, or
[Docker Engine](https://docs.docker.com/engine/install/) on Linux, then:

```sh
git clone https://github.com/jfariasf87/live-market-charts.git
cd live-market-charts
docker compose up -d --build
```

Open <http://127.0.0.1:8080>. The first time, the page asks for a **setup code**, so that nobody
else can claim your server before you. Read it in the app's log:

```sh
docker compose logs app
```

| To do this     | Run this                                        |
| -------------- | ----------------------------------------------- |
| Stop it        | `docker compose down`                           |
| Start it again | `docker compose up -d`                          |
| Update it      | `git pull`, then `docker compose up -d --build` |
| Follow its log | `docker compose logs -f app`                    |

Your data is in the Docker volume `md-data` and stays there when you stop or update the app.
`docker compose down -v` deletes it.

To change a setting, such as the port, copy [`.env.example`](.env.example) to `.env`, edit it, and
run `docker compose up -d` again. The file explains every setting.

### Windows

1. Install [Node.js 24](https://nodejs.org) and [Git](https://git-scm.com/download/win).
2. In a terminal:

   ```powershell
   git clone https://github.com/jfariasf87/live-market-charts.git
   ```

3. Open the `live-market-charts` folder and double-click **`start-dashboard.bat`**.

The script installs and builds what it needs, starts the app and opens your browser. Close its
window to stop the app. Your data is in `md-data` in your user folder.

### macOS

1. Install [Node.js 24](https://nodejs.org), and git with `xcode-select --install`.
2. In Terminal:

   ```sh
   git clone https://github.com/jfariasf87/live-market-charts.git
   cd live-market-charts
   sh start-dashboard.sh
   ```

The script installs and builds what it needs, starts the app and opens your browser. Press Ctrl+C
to stop it. Your data is in `~/md-data`.

### Linux

1. Install git from your distribution, and [Node.js 24](https://nodejs.org/en/download) (many
   distributions package an older one: check with `node --version`).
2. In a terminal:

   ```sh
   git clone https://github.com/jfariasf87/live-market-charts.git
   cd live-market-charts
   sh start-dashboard.sh
   ```

Press Ctrl+C to stop it. Your data is in `~/md-data`. To keep it running on a server, use
[Docker](#docker-any-platform): it starts again by itself after a restart.

### Raspberry Pi

A Raspberry Pi 4 or 5 with 2 GB of memory or more and a 64-bit system runs it with the
[Docker](#docker-any-platform) steps above. Building on the Pi takes a few minutes. The app writes
to its disk all the time, so an SSD lasts longer than an SD card.

### Phones and tablets

The app runs on your computer or server, and your phone opens it in the browser. It only listens to
its own computer until you give it an HTTPS address, which installing it and push notifications need
too. The easiest way is [Tailscale](https://tailscale.com), a private network between your own
devices, free for personal use:

1. Install Tailscale on your phone and sign in. In its
   [admin console](https://login.tailscale.com/admin/dns), turn on MagicDNS and HTTPS Certificates.
2. **With Docker:** create an auth key under Settings → Keys, put these lines in `.env`, and start
   the Tailscale service that comes in `compose.yaml`:

   ```sh
   MD_TRUST_PROXY=true
   TS_AUTHKEY=<your auth key>
   ```

   ```sh
   docker compose --profile tailscale up -d
   ```

   **With the start script:** install Tailscale on that computer too, run
   `tailscale serve --bg 8080`, and set `MD_TRUST_PROXY=true` before you start the app.
3. On your phone, open `https://market-dashboard.<your tailnet>.ts.net` (with the start script, your
   computer's own name in Tailscale) and sign in.
4. Install it. On an iPhone or iPad, in Safari: Share → Add to Home Screen. On Android, in Chrome:
   the menu → Install app.
5. Open the installed app, go to **Alerts**, and tap **Turn push on**.

If you have a domain of your own, the `caddy` profile in `compose.yaml` serves the app there
instead: [`.env.example`](.env.example) and [`docker/Caddyfile`](docker/Caddyfile) say how.

### Backups

The app copies its database once a day and keeps the last 14 copies: in `md-data/backups` with the
start script, and in the Docker volume with Docker. To copy them out of Docker, into a `backups`
folder that git ignores:

```sh
docker compose cp app:/data/backups .
```

Keep them on another computer, and apart from `md-data/keys/master.key` (`/data/keys/master.key` in
Docker), which unlocks the webhook secrets inside them. To restore one, stop the app, delete
`data.sqlite-wal` and `data.sqlite-shm` beside `data.sqlite`, and put the copy in the place of
`data.sqlite`. With Docker, from the folder that holds `backups`:

```sh
docker compose stop app
docker run --rm -v md-data:/data -v "$PWD/backups:/backups:ro" node:24-slim sh -c \
  'rm -f /data/data.sqlite-wal /data/data.sqlite-shm &&
   cp /backups/<the copy> /data/data.sqlite && chown 1000:1000 /data/data.sqlite'
docker compose start app
```

### If something goes wrong

- **It says `corepack` is missing.** Newer Node.js releases leave it out:
  `npm install --global corepack`.
- **Port 8080 is taken.** Set `MD_PORT=9090` before the start script
  (`MD_PORT=9090 sh start-dashboard.sh`, or `set MD_PORT=9090` in the Windows command prompt), or
  `MD_BIND=127.0.0.1:9090` in `.env` for Docker.
- **You forgot the password.** Reset it on the server's computer; your data stays. With Docker:
  `docker compose exec app node reset-password.mjs`. With the start script, in its folder:
  `MD_DATA_DIR="$HOME/md-data" node apps/server/src/reset-password.ts` (in PowerShell,
  `$env:MD_DATA_DIR = "$HOME/md-data"; node apps/server/src/reset-password.ts`).
- **An exchange shows no prices.** Some refuse connections from certain countries. Turn it off in
  Settings and use another.

## Development

```sh
corepack enable pnpm
pnpm install
pnpm check
```

`pnpm check` runs the linter, the type checker and every test; run it before you send a change. The
browser tests are in `e2e/` (`pnpm e2e`). The code is TypeScript throughout, and Node.js runs it as
it is, without a build step for the server:

| Folder                                       | What is in it                                           |
| -------------------------------------------- | ------------------------------------------------------- |
| `apps/server`, `apps/web`                    | The app: its server and its web page                    |
| `packages/chart`, `packages/drawings`        | The chart and what you draw on it                       |
| `packages/pine-bridge`, `packages/pine-lang` | Running Pine scripts, and the editor's Pine support     |
| `packages/indicators`                        | The included indicators, in Pine                        |
| `packages/providers`                         | The exchanges and other sources of prices               |
| `packages/core`, `packages/protocol`         | Calculations, and what the server and the page exchange |

Which of them may use which is checked by `tools/layering.test.ts`. The online demo is a site of its
own, built on these packages; its code is not part of this repository, nor are the design notes that
some comments cite.

## Donations

The app is free, with no ads and nothing to pay for. If it is useful to you and you want to give
something back:

| Network                                | Address                                                    |
| -------------------------------------- | ---------------------------------------------------------- |
| Ethereum, Arbitrum, BNB Chain, Polygon | `0xeAba10667b8214a41E0878d0DfeA20c140a0D9Fa`               |
| Bitcoin                                | `bc1qur2tgll87z35dxh3wm69asr3mh2v3xxa5ug9ge`               |
| Solana                                 | `APGTz8TVSCCrVuRYNkoKoeiaJTbETdH24zVSpTP9zM28`             |
| Tron                                   | `TJu7QW9CrL1iw8EtPZ2cBN957egbbzJJtm`                       |
| Stellar                                | `GB72WZFEEJDQMN3TFBOKM6MCE4AK5LKBGPQWMO47KAR6HJY3ZOOMBECC` |

Send only on a network named beside the address. The same addresses are on
[chartrooms.tech/donate](https://chartrooms.tech/donate), the online demo, so you can compare them.

## License and credits

Live Market Charts is free software under the [GNU GPL v3.0 only](LICENSE).

- **[DegenView](https://github.com/degenview/degenview)** (GPL-3.0-only), a desktop app written in
  Rust, is where much of this app's logic, and the tests that check it, was ported from.
- **[PineTS](https://github.com/LuxAlgo/PineTS)** by LuxAlgo (AGPL-3.0-only) runs the Pine scripts,
  with [changes of ours](https://github.com/jfariasf87/PineTS).

Because of PineTS, anyone who can use your copy over a network must be able to get its source. The
app takes care of that: every copy offers the source it was built from, your own changes included,
on its About page (`/source.tgz`).

[NOTICE.md](NOTICE.md) lists every third-party part. This project is not affiliated with TradingView,
DegenView, LuxAlgo or any exchange, and nothing in it is financial advice.
