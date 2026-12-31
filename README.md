# Pulse Charts

Forex charts in your browser, fed by the MetaTrader 5 terminal you already use. Everything runs on your
own computer. The charts and their MT5 bridge are read-only.

    npm start

That starts the service and opens http://127.0.0.1:8424. Leave the window open; Ctrl+C stops it. On a Mac you
can double-click `Pulse Charts.command` instead.

## Set up once

You need [Node.js](https://nodejs.org) 20.19 or newer and MetaTrader 5. The zip download already contains a
production build, so there is nothing to install. If you got the code from GitHub, or change it, run this once first:

    npm install
    npm run build

1. **Start Pulse Charts.** Open Terminal (Mac) or PowerShell (Windows) in this folder and run `npm start`.
2. **Copy the bridge.** In MT5 choose **File > Open Data Folder** and put `mt5/PulseBridge.mq5` in
   `MQL5/Experts`. If the menu does not open a folder on the Mac, use Finder's **Go > Go to Folder** with
   `~/Library/Application Support/net.metaquotes.wine.metatrader5/drive_c/Program Files/MetaTrader 5/MQL5/Experts`
3. **Compile it.** In MT5 press **F4** to open MetaEditor, open `Experts/PulseBridge.mq5` and press **F7**.
   The last line should report 0 errors.
4. **Allow the address.** In MT5 open **Tools > Options > Expert Advisors**, tick **Allow WebRequest for
   listed URL** and add exactly `http://127.0.0.1:8424`
5. **Attach it.** Back in MT5, drag **PulseBridge** from **Navigator > Expert Advisors** onto any one chart
   and press OK. One chart is enough for all pairs and timeframes. It does not need Algo Trading.

**When the first quote arrives:** the MT5 chart shows "Pulse Bridge: connected to Pulse Charts" in its top
left corner. In the browser the setup steps disappear and EUR/USD M15 opens. The footer shows a green
"Bridge connected" and, next to it, "Last quote" with a time that moves whenever your broker sends a tick.

The bridge adds the pairs you view to Market Watch, because MT5 only streams symbols listed there.

## Using it

- `/` opens search, `Esc` closes it. `EURUSD` and `EUR/USD` both work.
- **Layout** (the window icon) shows up to 16 charts, each with its own pair and timeframe. Click a chart to make
  it active; the header and the watchlist then act on that one. The switches beside the grid keep pair, timeframe,
  crosshair, scroll position or indicators the same in all charts.
- **Theme** (the moon icon) holds four built-in themes. "New theme from this one" makes your own, as many as you like.
- Click a drawing to select it, drag it or its ends to move it, press `Delete` to remove it. Drawings appear in
  every chart of that symbol.
- Click the pair name on a chart for the broker symbol, contract choice and broker clock.
- "Bridge connected" and "Last quote" are separate on purpose. Green with an old quote means the market is
  quiet or closed. Red means MT5 or the bridge stopped.
- Settings, themes and drawings are stored in this browser. Demo and live drawings are kept apart.

## Lazy Levels

A port of the "Night Sky + Lazy Levels" script (v4.6) with the same rules and defaults. It reads H1, H4, D1, W1 and
MN1 from MT5 and marks the bodies of their swings. The settings are under **Indicators**.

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
candles and converts them only when it writes a label: broker clock, then UTC, then Zagreb or UTC. Switching
the timezone therefore changes labels only. D1, W1 and MN1 candles always show the broker's own date.

The offset MT5 reports today says nothing about last summer, so a rule is needed for older candles. On
**Automatic**, Pulse Charts assumes the common "New York close" clock (UTC+2, UTC+3 during US summer time)
when that fits the current offset, then Eastern Europe, then a fixed offset. New York and Eastern Europe
differ only for a few weeks in March and around the end of October. If your broker follows EU dates, or
labels are an hour off in summer or winter, set **Broker clock** in the chart details once. A warning
appears there if the setting contradicts MT5.

## Trade copier (optional)

Two more Expert Advisors copy trades between any two MT5 **hedging** accounts, also with different brokers.
The copier is separate from the charts; the web page can only show its status.

| File | Attach to | What it does |
|---|---|---|
| `PulseLead.mq5` | the account you trade on | Read-only. Reports open positions. Works with the investor password. |
| `PulseFollower.mq5` | the account that receives copies | **Places trades** once `InpLive` is true. |

Both terminals must be open on this computer, with the service running. Install both files like the bridge
and allow the same address in both terminals.

1. Attach `PulseLead` in the Lead terminal, on a different chart than PulseBridge.
2. Attach `PulseFollower` in the other terminal. Set `InpLeadLogin` to the Lead account number.
3. Leave `InpLive` off at first. The **Experts** tab then says what it *would* open. Check lots and symbols.
4. When that looks right, set `InpLive` to true and turn on **Algo Trading**. Try it on a demo account first.

To stop copying, turn off Algo Trading or remove PulseFollower. Open copies stay open with their own stop loss.

- **Copied:** new market positions, filled pending orders, stop loss, take profit, partial and full closes.
- **Not copied:** positions that were already open, trades older than 10 seconds, trades whose price has
  moved more than 0.05% from the Lead's entry, and pending orders before they fill.
- **Lots** follow the balance ratio times `InpMultiplier`, rounded down, and never exceed `InpMaxLots` (1.0).
- **Symbols** match by name, then by currency pair (`EURUSD` to `EURUSD.a`). Set others in `InpSymbolMap`,
  for example `NDX100=US100.cash;XAUUSD=GOLD`.
- **If the Lead goes silent, nothing is closed.** A copy closes only when the Lead's trade history confirms it.

**FundingPips rules, read on 31 December 2026.** Check them again before you go live:
[copy trading](https://help.fundingpips.com/hc/en-us/articles/54055041999377-Copy-Trading-Policy),
[Expert Advisors](https://help.fundingpips.com/hc/en-us/articles/54055053504785),
[VPN and VPS](https://help.fundingpips.com/hc/en-us/articles/34505029138449).

- Allowed: between your own FundingPips accounts, and from FundingPips out to another account.
- **Not allowed: copying into a FundingPips account from anywhere else, or between different people.** It
  ends in account closure. The follower shows one warning in that case, but does not block it.
- Log in to a FundingPips Lead with the investor password. VPN and VPS connections are not allowed.
- An EA that trades must be your own, with source code and version history as proof. Ask their support
  whether this one qualifies. FundingPips also has its own Trade Copier (beta) in the dashboard.

**On a Mac**, the official MT5 app runs one terminal at a time, and MetaQuotes does not support a second. The
copier therefore needs a second terminal through CrossOver or similar, or a Windows computer. This has not
been tested.

## Troubleshooting

**Bridge connected, but no candles.** MT5 is probably still downloading history; the chart fills by itself.
If it does not within a minute: check that the MT5 status bar shows a connection to your broker, open the same
symbol and timeframe once in MT5, and see that candles appear there. Then look at the **Experts** tab for lines
starting with "Pulse Bridge". Also check **Tools > Options > Charts > Max bars in chart**, which limits history.

**"BLOCKED" on the MT5 chart.** The address in step 4 is missing or different. It must be
`http://127.0.0.1:8424`, without a slash at the end, not `localhost`.

**"waiting for the Pulse Charts service".** Start it with `npm start`.

**Port 8424 is taken.** Start with `PULSE_PORT=8500 npm start` (PowerShell: `$env:PULSE_PORT=8500; npm start`),
then use the new port in the MT5 option and in each EA's address input.

**A pair says Unavailable or Choose contract.** Your broker does not offer it, or offers several. Your choice is
remembered and can be changed in the chart details.

## Development

`npm test` runs the unit and protocol tests, and needs Node 22.18 or newer. With a C++ compiler present it also
compiles the `.mq5` sources against a small stand-in for MQL5 and runs them. `npm run fixture` plays the part of MT5
with made-up prices while the service runs. `npm run dev` serves the frontend with hot reload.

`shared/lazy.ts` holds the level rules. `test/pine-reference.ts` is a literal transcription of the script, and the
tests compare the two on random markets.

### Bridge protocol

The EA sends `POST /bridge` with the header `X-Pulse-Bridge: 1`; the service answers with work. Lines hold
tab-separated fields. The service holds an idle request for up to 0.9 s.

    PULSE version session server company connected broker_time ea_version build     EA, first line
    BEGIN id ... END id     result:  I digits synced | B time o h l c ticks | T symbol bid ask msc digits
                                     O W1|MN1 time open | S name base profit calc trade digits description path
    FAIL id code detail
    OK | WAIT | ERROR text                                                          service, first line
    id BARS symbol timeframe last|before|since time count tick opens
    id QUOTES symbol ...
    id SYMBOLS

The service listens on 127.0.0.1 only and refuses requests that come from other websites.

## Credits

Charts by [TradingView Lightweight Charts™](https://www.tradingview.com/), Apache License 2.0.
TradingView Lightweight Charts™ Copyright (с) 2025 TradingView, Inc. https://www.tradingview.com/
