# MEXC Market Maker Bot

A Node.js market-making bot for the [MEXC](https://www.mexc.com/) exchange. It continuously quotes bid and ask orders around the mid price, earns the spread on round-trip fills, and manages inventory risk with automatic quote skewing.

## How Market Making Works

A market maker provides liquidity by always having both buy and sell orders on the book. Profit comes from the **spread** — the gap between the buy and sell prices.

```
              Order Book Snapshot
  ┌─────────────────────────────────────┐
  │  ASK[2]   0.003 @ 65,195           │  ← widest ask (layer 2)
  │  ASK[1]   0.002 @ 65,163           │
  │  ASK[0]   0.001 @ 65,130           │  ← tightest ask
  │  ─────── mid: 65,065 ───────       │
  │  BID[0]   0.001 @ 65,000           │  ← tightest bid
  │  BID[1]   0.002 @ 64,935           │
  │  BID[2]   0.003 @ 64,870           │  ← widest bid (layer 2)
  └─────────────────────────────────────┘

  Spread = ASK[0] - BID[0] = 65,130 - 65,000 = $130 (0.2%)
  If both BID[0] and ASK[0] fill → profit = $0.13 on 0.001 BTC
```

**The cycle:**
1. Quote bids and asks around the current mid price
2. When a bid fills → you buy cheap. When an ask fills → you sell high.
3. Each round-trip (buy + sell) captures the spread as profit
4. Refresh quotes as the market moves so you're always near the top of the book

## Key Features

- **Multi-layer quoting** — Place multiple orders at increasing distances from mid price, with configurable size scaling per layer
- **Inventory skew** — When you accumulate too much of the base asset, the bot shifts quotes to favor selling (and vice versa), keeping inventory balanced
- **Volatility guard** — If price moves sharply, the bot cancels and requotes to avoid stale orders getting picked off
- **Smart requoting** — Only refreshes orders when the price moves beyond a threshold, saving API calls
- **Auto error recovery** — Tolerates transient API errors; shuts down after a configurable consecutive error limit
- **State persistence** — Saves stats and inventory to disk for session continuity
- **Dry run mode** — Simulate with live prices but no real orders

## Installation

```bash
git clone https://github.com/mexcbotguy/mexc-market-maker.git
cd mexc-market-maker
npm install
```

## Configuration

```bash
cp .env.example .env
# Edit .env with your API keys and settings
```

### Spread & Pricing

| Variable | Description | Default |
|---|---|---|
| `SPREAD_PCT` | Base spread as % of mid price. Your tightest bid/ask will be this far apart. | `0.2` |
| `NUM_LAYERS` | Number of order levels on each side | `3` |
| `LAYER_SPACING_PCT` | Additional spread % added per layer | `0.1` |

With defaults: layer 0 = 0.2% spread, layer 1 = 0.3%, layer 2 = 0.4%.

### Order Sizing

| Variable | Description | Default |
|---|---|---|
| `ORDER_QTY` | Base order quantity per layer (in base currency) | `0.001` |
| `LAYER_QTY_MULTIPLIER` | Multiply qty for each successive layer (1.0 = flat, 1.5 = 50% more each layer) | `1.0` |

### Inventory Management

| Variable | Description | Default |
|---|---|---|
| `MAX_INVENTORY` | Max base asset position before full skew kicks in | `0.05` |
| `INVENTORY_SKEW` | Skew aggressiveness: 0 = disabled, 1 = aggressive | `0.5` |

**How skew works:** If you're long 50% of `MAX_INVENTORY` with `INVENTORY_SKEW=0.5`, the bot shifts the mid price down by 12.5% of the half-spread. This makes your asks tighter (easier to sell) and bids wider (harder to buy), naturally reducing inventory.

```
  Normal (no inventory):        Long inventory:
  ASK ──── mid ──── BID         ASK ── mid ──────── BID
  (symmetric)                   (asks tighter, bids wider → favors selling)
```

### Volatility & Timing

| Variable | Description | Default |
|---|---|---|
| `VOLATILITY_THRESHOLD` | If price moves this % since last quote, log a warning | `0.5` |
| `REQUOTE_THRESHOLD` | Price must move this % before refreshing quotes | `0.1` |
| `REFRESH_INTERVAL` | Milliseconds between each cycle | `5000` |

### Safety

| Variable | Description | Default |
|---|---|---|
| `DRY_RUN` | Simulate without real orders | `true` |
| `MAX_ERRORS` | Consecutive API errors before auto-shutdown | `10` |

## Usage

### Dry Run

```bash
npm run dry-run
```

Simulates the full quoting cycle with live price data. Orders are faked, fills are simulated when price crosses your levels. Great for tuning your spread and layer settings.

### Live Trading

```bash
npm start
```

### Live Output

```
  Mid: 65065.00 (skew: -3.25) | Inventory: 0.002 BTC
  ASK[2]  0.001 @ 65195.00
  ASK[1]  0.001 @ 65163.00
  ASK[0]  0.001 @ 65130.00
  ---- mid: 65065.00 ----
  BID[0]  0.001 @ 65000.00
  BID[1]  0.001 @ 64935.00
  BID[2]  0.001 @ 64870.00
[2:34:15 PM] Cycle: 42 | Spread: 0.200% | Fills: 5B/4S | Vol: 0.005/0.004 | PnL: 0.52 | Inv: 0.001 | 12m
```

| Field | Meaning |
|---|---|
| **Cycle** | Number of quote refresh cycles |
| **Spread** | Current best bid-ask spread % |
| **Fills** | Total buy/sell fills this session |
| **Vol** | Total base currency volume bought/sold |
| **PnL** | Realized profit (sell value minus buy value) |
| **Inv** | Current net inventory in base currency |

### Stopping

Press `Ctrl+C`. The bot will cancel all open orders, save state, and print a session summary.

## Project Structure

```
mexc-market-maker/
├── index.js              Entry point, banner, signal handling
├── src/
│   ├── config.js         Loads and validates .env
│   ├── exchange.js       MEXC SDK wrapper
│   └── market-maker.js   Core MM logic: quoting, skew, fills, state
├── .env.example          Configuration template
├── .gitignore
└── package.json
```

## Grid Bot vs Market Maker

| | Grid Bot | Market Maker |
|---|---|---|
| **Strategy** | Fixed price levels, wait for fills | Continuously quote around mid price |
| **Best for** | Ranging/sideways markets | Any liquid market |
| **Profit source** | Grid step between buy/sell | Bid-ask spread |
| **Order refresh** | Only on fill | Every cycle (time-based) |
| **Inventory mgmt** | Implicit (grid structure) | Explicit skew mechanism |

## Risks and Disclaimers

- **Not financial advice.** Trading bots can lose money. You are responsible for your own risk.
- **Adverse selection.** Market makers get filled most often when the price is moving against them. A sharp move can leave you holding a losing position.
- **Inventory risk.** Despite skewing, inventory can build up in fast markets. Monitor the bot and set `MAX_INVENTORY` conservatively.
- **API risk.** Rate limits, outages, or exchange maintenance can prevent order management.
- **No guaranteed profit.** Spreads earned may not cover trading fees, slippage, or adverse price moves.
- **Test first.** Always start with `DRY_RUN=true` and small quantities.

## License

ISC
