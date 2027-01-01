# Pulse Charts

Forex charts on your own computer, fed by the MetaTrader 5 terminal you already use. The charts, the assistant and the
MT5 bridge are read-only: practice trades never leave Pulse Charts. Copying trades between your accounts is a separate
part that stays off until you switch it on.

**On a Mac** it is an app with a window of its own. Make it once, drag it into Applications, and open it from there:

    npm install
    npm run app

This needs Apple's command line tools (`xcode-select --install`). The app is `build/Pulse Charts.app`.

**On Windows**, or without the app, it runs in your browser:

    npm start

That opens http://127.0.0.1:8424. Leave the window open; Ctrl+C stops it. On a Mac, `Pulse Charts.command` does the same.

## Set up once

You need [Node.js](https://nodejs.org) 20.19 or newer and MetaTrader 5. The zip download already contains a
production build, so there is nothing to install. If you got the code from GitHub, or change it, run this once first:

    npm install
    npm run build

1. **Start Pulse Charts.** Open the Mac app, or run `npm start` in this folder.
2. **Copy the bridge.** In MT5 choose **File > Open Data Folder** and put `mt5/PulseBridge.mq5` in
   `MQL5/Experts`. In the Mac app, click `PulseBridge.mq5` on the first screen and press **Save**: if MT5 is installed the
   usual way, that folder is already chosen. If the menu does not open a folder on the Mac, use Finder's **Go > Go to Folder** with
   `~/Library/Application Support/net.metaquotes.wine.metatrader5/drive_c/Program Files/MetaTrader 5/MQL5/Experts`
3. **Compile it.** In MT5 press **F4** to open MetaEditor, open `Experts/PulseBridge.mq5` and press **F7**.
   The last line should report 0 errors.
4. **Attach it.** Back in MT5, drag **PulseBridge** from **Navigator > Expert Advisors** onto any one chart
   and press OK. One chart is enough for all pairs and timeframes. It does not need Algo Trading, and
   nothing has to be allowed in the MT5 options.

**Have an older PulseBridge?** Repeat steps 2 to 4 with the new `PulseBridge.mq5` (1.32). Version 1.20 keeps working
through the address you allowed. 1.0 and 1.1 draw candles, but cannot send the order book, ticks for the footprint, or
past trades for the journal. Your themes,
contract choices and broker clock are kept. Drawings and layouts from version 1 are not carried over.

**When the first quote arrives:** the MT5 chart shows "Pulse Bridge: connected to Pulse Charts" in its top
left corner. In Pulse Charts the setup steps disappear and EUR/USD M15 opens. The footer shows a green
"MT5 connected" and, next to it, "Last quote" with a time that moves whenever your broker sends a tick.

The bridge adds the pairs you view to Market Watch, because MT5 only streams symbols listed there.

## What is in it

- **Charts.** `/` finds a market (`EURUSD` and `EUR/USD` both work), `Esc` closes it. Up to 16 charts, each with its own
  market and timeframe. Candles, bars, line, area, Heikin Ashi, footprint, TPO and more. Compare markets, scroll left
  for older candles, replay the past candle by candle.
- **Drawing.** 79 tools. Hold `Alt` for the ring of favorites, `Delete` removes what is selected. Drawings belong to a
  market, so they stay when you change timeframe, and every chart of that market shows them.
- **Indicators.** More than 100, with templates. Lazy Levels, period opens, CVD, volume delta, volume profiles and
  volume bubbles are among them.
- **Pine editor.** Write, save and backtest your own scripts. It needs one more download, see below.
- **Practice trading.** Orders, stops and targets that you drag on the chart, size by risk, in a pretend account of
  100,000. It also works in replay. Nothing is ever sent to MetaTrader 5.
- **Journal.** Practice trades and the past trades of the MT5 account: results, equity curve, notes, CSV.
- **Accounts.** All your MT5 accounts with their profit targets and loss limits, and a trade copier between them, see below.
- **Alerts** on a price, a line or an indicator, **watchlist**, **order book** (if your broker sends one),
  **workspaces**, and **themes**, as many of your own as you like.
- **Quant**, an assistant that sees your charts, draws on them and writes Pine scripts.

Alerts and practice trades are watched while Pulse Charts is open. The Mac app keeps watching when you close its window;
**Quit Pulse Charts** (Cmd+Q) ends everything, including its service. "MT5 connected" and "Last quote" are
separate on purpose: green with an old quote means the market is quiet or closed, red means MT5 or the bridge stopped.
Demo and live are kept apart.

Settings, drawings, workspaces and practice trades are stored in the app, or in the browser you use. To move them from one
to the other, open **Workspaces**, choose **Back up everything**, and open that file under **Workspaces** in the other.

Forex has no central exchange, so volume, footprint, delta and TPO count price changes from your broker, not lots.

### Pine scripts

    npm install
    npm run pine

This adds the [PineTS](https://github.com/LuxAlgo/PineTS) runtime and builds again. It is a separate step because
that runtime has a stricter licence (AGPL 3.0) than the rest: using it yourself is free, but passing on a copy that
includes it has conditions. It is an independent implementation, so a few Pine features are missing and backtests can
differ from TradingView. Run the command again after every `npm install`.

### Quant

Quant uses Claude through your own Anthropic account, and Anthropic charges you for what you use. Connect it once:

    ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart

You can also paste an API key into the Quant panel. It is stored in `~/.pulse-charts/anthropic-key`, readable only by
you, and never goes back to the page. Your messages, attached pictures and what Quant reads from the charts and the
journal are sent to Anthropic. The default model, Claude Opus 5.6, needs 30-day data retention in that account.

Without a key, an assistant you already have can do the same. Open Quant, choose **Connect an agent** and tick **Let
agents use the charts**. Then, for example:

    claude mcp add --transport http --scope user pulse-charts http://127.0.0.1:8424/mcp
    codex mcp add pulse-charts --url http://127.0.0.1:8424/mcp

Neither Quant nor an agent can place trades, not even practice ones.

## Lazy Levels

A port of the "Night Sky + Lazy Levels" script (v4.6) with the same rules and defaults. It reads H1, H4, D1, W1 and
MN1 from MT5 and marks the bodies of their swings. Point at its name on the chart and press the gear for the settings.

A label such as `4H 1.08469 TS ◆ ↻2 T3 ▼FT +1H` means: timeframe and price, trend origin (TS), swing degree (◆ or
◆◆), role reversals (↻), tests (T), waiting for its first test after a reversal (FT), and lower timeframes merged into
this level (+). Point at a label to read it in words. Labels are shortened in small charts and while you look at
older candles.

Three things differ from TradingView on purpose:

- Labels that would overlap move by a line or a column instead of a fixed 26 candles.
- Levels come from your broker's candles, so prices and counts can differ slightly from TradingView's own feed.
- The stars avoid the candles' real position on screen, so the script's margin settings are not needed. The sky
  belongs to the theme, not to the indicator.

## How times are converted

MT5 stamps candles with the broker's clock, not UTC. Pulse Charts keeps those times unchanged for the
candles and converts them only for the time axis: broker clock, then UTC, then the timezone you picked. Switching
the timezone therefore changes labels only. D1, W1 and MN1 candles always show the broker's own date.

The offset MT5 reports today says nothing about last summer, so a rule is needed for older candles. On
**Automatic**, Pulse Charts assumes the common "New York close" clock (UTC+2, UTC+3 during US summer time)
when that fits the current offset, then Eastern Europe, then a fixed offset. New York and Eastern Europe
differ only for a few weeks in March and around the end of October. If your broker follows EU dates, or
labels are an hour off in summer or winter, set **Broker clock** in the chart details once. A warning
appears there if the setting contradicts MT5.

## Accounts and trade copier

**Accounts** (the wallet on the right) shows every MT5 account in one list: equity, today's result and, once you choose the
program, how far it is from the profit target, the daily loss and the total loss. The limits of the FundingPips programs
are built in. Press **Add accounts**, select the whole account list on the FundingPips dashboard, copy it and paste it; numbers,
phases and sizes are read from the text. Passwords are never entered in Pulse Charts.

One MT5 holds one signed-in account, so each account needs its own.

- **On a Mac** press **Sign in with MT5** on an account. Pulse Charts makes a copy of your MT5 for it (a few hundred MB that mostly
  share their space with the original), without your sign-ins, history or other Expert Advisors, puts `PulseCopier` on its
  chart and opens it. Type the password there and tick **Save password**. From then on **Open all in MT5** is enough. Each
  open MT5 uses about 400 MB of memory. If MT5 does not know the server, choose **File > Open an Account** and search for
  the company once. The copies are in `Program Files/Pulse Accounts` beside your MT5.
- **On Windows** install MT5 once more for each account, in a folder of its own, or start a copied folder with
  `terminal64.exe /portable`. Put `mt5/PulseCopier.mq5` into its `MQL5/Experts`, compile it with F7 and drag it onto one
  chart. The account then appears in the list by itself. Set `PULSE_MT5` to the data folder of a portable copy.

**Copying is off until you switch it on.** `PulseCopier` is the only part of Pulse Charts that can place orders, and does so only
when three things are true: a leading account is chosen, this account is on **Live**, and **Algo Trading** is pressed in its
MT5. The assistant cannot change any of them.

1. Choose the account you trade on under **Copy trades from**.
2. Set the others to **Test**. The **Experts** tab of their MT5 then says what they *would* open. Check lots and symbols.
3. Set them to **Live** and press **Algo Trading** in each MT5. Choosing another leading account puts them back on Test.

- **Copied:** new market positions, filled pending orders, stop loss, take profit, partial and full closes.
- **Not copied:** positions that were already open, trades older than 10 seconds, trades whose price has moved more than
  0.05% from the leading entry, and pending orders before they fill. Both accounts must be **hedging** accounts.
- **Lots** follow the balance, rounded down, and never exceed 1.0. **How much to copy** in the menu of an account changes
  this, and can stop new copies for the day after a loss you choose.
- **Symbols** match by name, then by currency pair (`EURUSD` to `EURUSD.a`). Others go into **Copier settings**, for
  example `NDX100=US100.cash;XAUUSD=GOLD`.
- **If the leading account goes silent, nothing is closed.** A copy closes only when its trade history confirms it. When you
  switch copying off, open copies stay open with their stop loss and take profit.

**Loss limits.** Today's loss is measured from the higher of balance and equity at midnight broker time. The equity at midnight is
only known if the account was connected then; otherwise the day starts from the balance. The dashboard of your firm always has the last word,
and nothing here closes a trade to protect a limit.

**FundingPips rules, read on 1 January 2027.** Check them again before you go live:
[copy trading](https://help.fundingpips.com/hc/en-us/articles/54055041999377-Copy-Trading-Policy),
[Expert Advisors](https://help.fundingpips.com/hc/en-us/articles/54055053504785),
[VPN and VPS](https://help.fundingpips.com/hc/en-us/articles/34505029138449).

- Allowed: between your own FundingPips accounts, and from FundingPips out to another account.
- **Not allowed: copying into a FundingPips account from anywhere else, or between different people.** It ends in account
  closure. Pulse Charts warns in that case, but does not block it.
- **Not allowed: opposite trades** in the same market on different accounts.
- An EA that trades must be your own, with source code and version history as proof. Ask their support whether this one
  qualifies. FundingPips also has its own Trade Copier (beta) in the dashboard.

## Troubleshooting

**MT5 (the bridge) is connected, but there are no candles.** MT5 is probably still downloading history; the chart fills by itself.
If it does not within a minute: check that the MT5 status bar shows a connection to your broker, open the same
symbol and timeframe once in MT5, and see that candles appear there. Then look at the **Experts** tab for lines
starting with "Pulse Bridge". Also check **Tools > Options > Charts > Max bars in chart**, which limits history.

**"MT5 is not signed in to your broker".** Sign in with **File > Login to Trade Account** in MT5. Until then Pulse Charts
shows the candles MT5 has stored. In the first two minutes after MT5 opens signed out, charts can take long to appear,
because MT5 first waits for the broker.

**"waiting for Pulse Charts" on the MT5 chart.** Open the Mac app, or run `npm start`. If it is open, MT5 keeps its data
in an unusual place: start with `PULSE_MT5` set to the folder that **File > Open Data Folder** shows, or use the web address
instead. For that, allow `http://127.0.0.1:8424` in **Tools > Options > Expert Advisors > Allow WebRequest for listed
URL** and type the same address into the input of PulseBridge.

**"BLOCKED" on the MT5 chart.** An Expert Advisor uses a web address that is not allowed in the MT5 options. It must be
`http://127.0.0.1:8424`, without a slash at the end, not `localhost`.

**The Mac app says port 8424 is in use.** An older Pulse Charts still runs in a Terminal window. Close that window and
press **Try Again**. For anything else, **Help > Show Log** has the messages of the service.

**Port 8424 is taken.** Start with `PULSE_PORT=8500 npm start` (PowerShell: `$env:PULSE_PORT=8500; npm start`),
and nothing has to change in MT5.

**An account says "Waiting for sign-in".** Its MT5 is open without a connection. Sign in there, or check that `PulseCopier` is on a
chart. **"Needs attention"** shows the reason under the account, most often that Algo Trading is off in its MT5. In the
Dock the extra terminals can appear as "wine".

**A pair says Unavailable or Choose contract.** Your broker does not offer it, or offers several. Your choice is
remembered and can be changed in the chart details.

## Development

`npm test` runs the unit and protocol tests, and needs Node 22.18 or newer. With a C++ compiler present it also
compiles the `.mq5` sources against a small stand-in for MQL5 and runs them. `npm run fixture` plays the part of MT5
with made-up prices while the service runs. `node mt5/measure.mjs`
shows how fast candles come from your own MT5. `npm run dev` serves the frontend with hot reload.

The Mac app is `mac/main.swift`: a WebKit window that starts the service and stops it on quit. It carries a copy of the
Node it was made with. `node mac/build.mjs --check` makes a separate test copy that runs the steps in `mac/check.js`
(`PULSE_NO_MT5` keeps it from taking the requests MT5 sends to the real one):

    PULSE_NO_MT5=1 PULSE_PORT=8425 PULSE_CHECK=mac/check.js PULSE_CHECK_OUT=/tmp "build/Pulse Charts Check.app/Contents/MacOS/Pulse Charts"

The versions of the Vela packages are pinned, because `src/series.ts` and `src/history.ts` read internal fields.
`shared/lazy.ts` holds the level rules. `test/pine-reference.ts` is a literal transcription of the script, and the
tests compare the two on random markets.

### Bridge protocol

The EA writes its request to `MQL5/Files/PulseCharts/NAME.ask`; the service takes it away and answers with work in
`NAME.reply`. Each file is written under another name first, so it appears complete. The same text can go through
`POST /bridge` with the header `X-Pulse-Bridge: 1`. Lines hold tab-separated fields. The service holds an idle request
for up to 0.9 s, and answers at once when a chart asks for something.

    PULSE version session server company connected broker_time ea_version build     EA, first line
    BEGIN id ... END id     result:  I digits synced | B time o h l c ticks | T symbol bid ask msc digits
                                     O W1|MN1 time open | S name base profit calc trade digits description path
                                     K buy|sell price lots | X msc bid ask last volume flags
                                     A login currency name | D past deal
    FAIL id code detail
    OK | WAIT | ERROR text                                                          service, first line
    id BARS symbol timeframe last|before|since time count tick opens
    id QUOTES symbol ...
    id SYMBOLS
    id BOOK symbol
    id TICKS symbol from_msc to_msc
    id DEALS from to

### Copier protocol

`PulseCopier` uses the same files, and sends its account once a second and whenever a position changes:

    ACCOUNT version session login server company connected balance equity currency trade hedging broker_time
            closed_today ea_version copies note                        trade: three digits, terminal program account
    P id symbol side volume initial price sl tp contract pair age_ms   open position
    C id                                                               position closed a moment ago
    OK none | OK lead | WAIT | ERROR text                              service
    OK follow live sizing multiplier max_lots max_gap max_age lead_login pause symbols
    LEAD age_ms balance equity, then the P and C lines of the leading account      or NONE

The service only passes on what the leading account reports. Lots, prices and orders are decided in the EA. Settings are in
`accounts.json` under `~/.pulse-charts`.

The service listens on 127.0.0.1 only and refuses requests that come from other websites.

## Credits

Charts by [Vela](https://velacharts.dev), Copyright (c) 2026 LuxAlgo, Apache License 2.0. Its mark on the charts has to stay
visible. Notices and licences of everything included are in `licenses/`. Pulse Charts is not made by or connected with
LuxAlgo, TradingView or MetaQuotes.
