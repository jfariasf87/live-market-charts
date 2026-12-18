# Notices

Live Market Charts, Copyright © 2026 jfariasf87, is licensed under the GNU General Public License v3.0
only (`GPL-3.0-only`); see [LICENSE](LICENSE).

## DegenView

Live Market Charts was built with knowledge of DegenView, an independent GPL-3.0-only project,
<https://github.com/degenview/degenview>, Copyright the DegenView authors (its repository names no
other copyright holder). Logic was ported from DegenView into TypeScript, and changed for this app,
from 2026-11-21 on, reading DegenView as of 2026-11-20, commit
[`f3b55525`](https://github.com/degenview/degenview/tree/f3b55525); each file that holds some
carries a `Ported from DegenView` note naming the source file. Until 2026-11-24 the app also ran
DegenView's Pine engine, copied unchanged and compiled to WebAssembly; PineTS replaced it, and no
DegenView code is copied here any more.

The bundled indicator scripts in `packages/indicators/pine` and the demo scripts in
`packages/indicators/src/demos` are this project's own Pine; no script is DegenView's code. What
DegenView contributed to them:

- 20 of the indicators and the 9 demos were DegenView's scripts, copied unchanged on 2026-11-21
  and rewritten as originals on 2026-11-23. The rewrites keep the names, aliases, settings
  (inputs, defaults, bounds) and output titles of the scripts they replaced, so that saved charts
  still open with their settings.
- EMA, RSI, Bollinger Bands and Supertrend take DegenView's defaults, and their catalog
  descriptions are DegenView's words (`src/model/indicators/catalog.rs`).

Live Market Charts is not affiliated with DegenView or with TradingView.

## Trademarks

Bollinger Bands® is a registered trademark of John Bollinger. Other indicator names are used only
to say what an indicator computes.

## PineTS

Pine scripts are run by **PineTS** (npm `pinets`), <https://github.com/LuxAlgo/PineTS>, Copyright
LuxAlgo, licensed under the GNU Affero General Public License v3.0 only (`AGPL-3.0-only`). It is a
dependency of `@md/pine-bridge`, and it is **modified**: the app runs PineTS 0.14.0 with fixes of
ours, built from the fork <https://github.com/jfariasf87/PineTS> at the tag
[`v0.14.0-md.3`](https://github.com/jfariasf87/PineTS/tree/v0.14.0-md.3), which is its complete
source under the same license. The changes, with their dates and what each is for, are that
tag's commits after `v0.14.0`. Section 13 of the
GPL-3.0 and of the AGPL-3.0 allows combining it with this GPL-3.0-only program; the AGPL's terms,
including its network clause, apply to the PineTS part of the combined work. Live Market Charts is not
affiliated with LuxAlgo.

## Fonts

- **Inter** (`@fontsource-variable/inter`), SIL Open Font License 1.1, Copyright 2016 The Inter
  Project Authors, <https://github.com/rsms/inter>.

## Distribution

Running Live Market Charts for yourself is not distribution. Anyone who distributes the image or the
code must provide the complete corresponding source, which this repository holds whole. Because
PineTS is AGPL-3.0-only, anyone who lets others use the app over a network must offer them that
source too; the app's About page offers it.
