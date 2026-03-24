'use strict';

const fs = require('fs');
const path = require('path');
const Exchange = require('./exchange');

const STATE_FILE = path.join(__dirname, '..', 'mm-state.json');

class MarketMaker {
  constructor(config) {
    this.config = config;
    this.exchange = new Exchange(config.apiKey, config.apiSecret);
    this.running = false;

    // Symbol precision
    this.pricePrecision = 2;
    this.quantityPrecision = 6;
    this.minQuantity = 0;
    this.minNotional = 0;

    // Current state
    this.activeOrders = [];        // [{ orderId, side, price, quantity }]
    this.lastMidPrice = null;
    this.inventory = 0;            // Net base asset position relative to start

    // Stats
    this.stats = {
      startTime: null,
      quoteCycles: 0,              // Number of times we refreshed quotes
      totalBuyFills: 0,
      totalSellFills: 0,
      buyVolume: 0,                // Total base bought
      sellVolume: 0,               // Total base sold
      buyValue: 0,                 // Total quote spent buying
      sellValue: 0,                // Total quote received selling
      realizedPnl: 0,
      consecutiveErrors: 0,
    };

    // For dry run simulation
    this.dryRunIdCounter = 0;
  }

  // ─── Initialization ────────────────────────────────────────

  initSymbolInfo() {
    console.log(`Fetching exchange info for ${this.config.symbol}...`);
    const info = this.exchange.getSymbolInfo(this.config.symbol);

    if (info.quotePrecision) this.pricePrecision = info.quotePrecision;
    if (info.baseAssetPrecision) this.quantityPrecision = info.baseAssetPrecision;

    if (info.filters) {
      for (const f of info.filters) {
        if (f.filterType === 'LOT_SIZE') {
          this.minQuantity = parseFloat(f.minQty || '0');
          const step = String(f.stepSize || '0');
          if (step.includes('.')) {
            this.quantityPrecision = step.split('.')[1].replace(/0+$/, '').length;
          }
        }
        if (f.filterType === 'PRICE_FILTER') {
          const tick = String(f.tickSize || '0');
          if (tick.includes('.')) {
            this.pricePrecision = tick.split('.')[1].replace(/0+$/, '').length;
          }
        }
        if (f.filterType === 'MIN_NOTIONAL') {
          this.minNotional = parseFloat(f.minNotional || '0');
        }
      }
    }

    // Derive base/quote asset names from the symbol info
    this.baseAsset = info.baseAsset || this.config.symbol.replace(/USDT|USDC|BTC|ETH$/, '');
    this.quoteAsset = info.quoteAsset || 'USDT';

    console.log(`  Base: ${this.baseAsset}  Quote: ${this.quoteAsset}`);
    console.log(`  Price precision: ${this.pricePrecision}  Qty precision: ${this.quantityPrecision}`);
    console.log(`  Min qty: ${this.minQuantity}  Min notional: ${this.minNotional}`);
  }

  // ─── Mid Price ─────────────────────────────────────────────

  getMidPrice() {
    const book = this.exchange.getOrderBook(this.config.symbol, 5);
    if (!book.bids || !book.bids.length || !book.asks || !book.asks.length) {
      // Fallback to ticker
      return this.exchange.getPrice(this.config.symbol);
    }
    const bestBid = parseFloat(book.bids[0][0]);
    const bestAsk = parseFloat(book.asks[0][0]);
    return (bestBid + bestAsk) / 2;
  }

  // ─── Inventory Tracking ────────────────────────────────────

  getInventory() {
    if (this.config.dryRun) return this.inventory;

    try {
      const balances = this.exchange.getBalances();
      const base = balances[this.baseAsset];
      return base ? base.total : 0;
    } catch {
      return this.inventory;
    }
  }

  /**
   * Compute a skew offset that shifts the mid price based on inventory.
   * When long (positive inventory), shift mid DOWN so we quote:
   *   - tighter asks (more eager to sell)
   *   - wider bids (less eager to buy)
   * When short (negative inventory), shift mid UP — the reverse.
   */
  computeSkewOffset(midPrice, inventoryPosition) {
    if (this.config.inventorySkew === 0 || this.config.maxInventory === 0) return 0;

    // inventoryRatio: -1 (max short) to +1 (max long)
    const ratio = Math.max(-1, Math.min(1,
      inventoryPosition / this.config.maxInventory
    ));

    // Skew shifts mid price by up to (skewFactor * half-spread) in the opposite direction of inventory
    const halfSpread = midPrice * (this.config.spreadPct / 100) / 2;
    return -ratio * this.config.inventorySkew * halfSpread;
  }

  // ─── Quote Calculation ─────────────────────────────────────

  calculateQuotes(midPrice) {
    const inv = this.getInventory();
    const skew = this.computeSkewOffset(midPrice, inv);
    const skewedMid = midPrice + skew;

    const bids = [];
    const asks = [];

    for (let i = 0; i < this.config.numLayers; i++) {
      // Spread widens for each successive layer
      const layerSpread = (this.config.spreadPct + i * this.config.layerSpacingPct) / 100;
      const halfSpread = layerSpread / 2;

      // Quantity grows per layer
      const qty = this.roundQty(
        this.config.orderQty * Math.pow(this.config.layerQtyMultiplier, i)
      );

      const bidPrice = this.roundPrice(skewedMid * (1 - halfSpread));
      const askPrice = this.roundPrice(skewedMid * (1 + halfSpread));

      // Validate min notional
      if (this.minNotional > 0 && qty * bidPrice < this.minNotional) continue;

      bids.push({ price: bidPrice, quantity: qty, side: 'BUY' });
      asks.push({ price: askPrice, quantity: qty, side: 'SELL' });
    }

    return { bids, asks, skewedMid, skew, inventory: inv };
  }

  // ─── Order Management ──────────────────────────────────────

  cancelActiveOrders() {
    if (this.activeOrders.length === 0) return;

    if (this.config.dryRun) {
      this.activeOrders = [];
      return;
    }

    // Cancel individually so we can handle partial failures
    for (const order of this.activeOrders) {
      try {
        this.exchange.cancelOrder(this.config.symbol, order.orderId);
      } catch (err) {
        // Order may have already filled or been canceled
        if (!err.message.includes('Unknown order')) {
          console.error(`  Cancel failed for ${order.orderId}: ${err.message}`);
        }
      }
    }
    this.activeOrders = [];
  }

  /**
   * Check if any active orders have filled before canceling.
   * Returns array of filled orders.
   */
  checkFills() {
    const filled = [];

    for (const order of this.activeOrders) {
      if (this.config.dryRun) {
        // Simulate: check if price crossed our order
        try {
          const price = this.exchange.getPrice(this.config.symbol);
          const isFilled =
            (order.side === 'BUY' && price <= order.price) ||
            (order.side === 'SELL' && price >= order.price);
          if (isFilled) filled.push(order);
        } catch { /* ignore */ }
      } else {
        try {
          const status = this.exchange.queryOrder(this.config.symbol, order.orderId);
          if (status.status === 'FILLED' || status.status === 'PARTIALLY_FILLED') {
            const filledQty = parseFloat(status.executedQty || order.quantity);
            filled.push({ ...order, filledQty });
          }
        } catch { /* ignore query errors */ }
      }
    }

    return filled;
  }

  processFills(fills) {
    for (const fill of fills) {
      const qty = fill.filledQty || fill.quantity;
      const value = qty * fill.price;

      if (fill.side === 'BUY') {
        this.stats.totalBuyFills++;
        this.stats.buyVolume += qty;
        this.stats.buyValue += value;
        this.inventory += qty;
      } else {
        this.stats.totalSellFills++;
        this.stats.sellVolume += qty;
        this.stats.sellValue += value;
        this.inventory -= qty;
      }

      console.log(`  FILL ${fill.side} ${qty} @ ${fill.price}`);
    }

    // Realized PnL = total sell value - total buy value (simple)
    this.stats.realizedPnl = this.stats.sellValue - this.stats.buyValue;
  }

  placeQuotes(bids, asks) {
    const placed = [];

    for (const order of [...bids, ...asks]) {
      try {
        if (this.config.dryRun) {
          const fakeId = `DRY-${++this.dryRunIdCounter}`;
          placed.push({ orderId: fakeId, ...order });
        } else {
          const result = this.exchange.placeLimitOrder(
            this.config.symbol, order.side, order.quantity, order.price
          );
          placed.push({ orderId: result.orderId, ...order });
        }
      } catch (err) {
        console.error(`  Place ${order.side} ${order.quantity} @ ${order.price} failed: ${err.message}`);
      }
    }

    this.activeOrders = placed;
    return placed;
  }

  // ─── Volatility Guard ──────────────────────────────────────

  priceMovedTooFar(currentMid) {
    if (!this.lastMidPrice) return false;
    const pctMove = Math.abs(currentMid - this.lastMidPrice) / this.lastMidPrice * 100;
    return pctMove >= this.config.volatilityThreshold;
  }

  needsRequote(currentMid) {
    if (!this.lastMidPrice) return true;
    const pctMove = Math.abs(currentMid - this.lastMidPrice) / this.lastMidPrice * 100;
    return pctMove >= this.config.requoteThreshold;
  }

  // ─── Display ───────────────────────────────────────────────

  printQuotes(bids, asks, skewedMid, skew, inventory) {
    const skewDir = skew > 0 ? '+' : '';
    console.log(
      `  Mid: ${this.roundPrice(skewedMid)} (skew: ${skewDir}${this.roundPrice(skew)}) | ` +
      `Inventory: ${this.roundQty(inventory)} ${this.baseAsset}`
    );

    for (let i = asks.length - 1; i >= 0; i--) {
      console.log(`  ASK[${i}]  ${asks[i].quantity} @ ${asks[i].price}`);
    }
    console.log(`  ---- mid: ${this.roundPrice(skewedMid)} ----`);
    for (let i = 0; i < bids.length; i++) {
      console.log(`  BID[${i}]  ${bids[i].quantity} @ ${bids[i].price}`);
    }
  }

  printStatus() {
    const elapsed = this.stats.startTime
      ? Math.floor((Date.now() - this.stats.startTime) / 1000 / 60)
      : 0;
    const spread = this.activeOrders.length >= 2
      ? (() => {
          const askOrders = this.activeOrders.filter(o => o.side === 'SELL');
          const bidOrders = this.activeOrders.filter(o => o.side === 'BUY');
          if (askOrders.length && bidOrders.length) {
            const bestAsk = Math.min(...askOrders.map(o => o.price));
            const bestBid = Math.max(...bidOrders.map(o => o.price));
            return ((bestAsk - bestBid) / bestBid * 100).toFixed(3) + '%';
          }
          return '?';
        })()
      : '?';

    console.log(
      `[${new Date().toLocaleTimeString()}] ` +
      `Cycle: ${this.stats.quoteCycles} | ` +
      `Spread: ${spread} | ` +
      `Fills: ${this.stats.totalBuyFills}B/${this.stats.totalSellFills}S | ` +
      `Vol: ${this.roundQty(this.stats.buyVolume)}/${this.roundQty(this.stats.sellVolume)} | ` +
      `PnL: ${this.roundPrice(this.stats.realizedPnl)} | ` +
      `Inv: ${this.roundQty(this.inventory)} | ` +
      `${elapsed}m`
    );
  }

  // ─── State Persistence ─────────────────────────────────────

  saveState() {
    const state = {
      stats: this.stats,
      inventory: this.inventory,
      lastMidPrice: this.lastMidPrice,
      activeOrders: this.activeOrders,
      savedAt: new Date().toISOString(),
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  }

  loadState() {
    if (!fs.existsSync(STATE_FILE)) return false;
    try {
      const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      this.stats = { ...this.stats, ...state.stats };
      this.inventory = state.inventory || 0;
      this.lastMidPrice = state.lastMidPrice || null;
      // Don't restore active orders — they may have filled or been canceled
      console.log(`Restored state from ${state.savedAt}`);
      console.log(`  Inventory: ${this.inventory}, PnL: ${this.stats.realizedPnl}`);
      return true;
    } catch (err) {
      console.error('Failed to load state:', err.message);
      return false;
    }
  }

  // ─── Main Loop ─────────────────────────────────────────────

  async start() {
    this.running = true;
    this.stats.startTime = Date.now();

    // 1. Init
    this.initSymbolInfo();
    this.loadState();

    // 2. Get initial mid price
    const initialMid = this.getMidPrice();
    console.log(`\nInitial mid price: ${this.roundPrice(initialMid)}`);

    // 3. Volatility guard check
    if (this.lastMidPrice && this.priceMovedTooFar(initialMid)) {
      console.log(
        `\n*** VOLATILITY GUARD: Price moved ${((Math.abs(initialMid - this.lastMidPrice) / this.lastMidPrice) * 100).toFixed(2)}% ` +
        `since last run. Proceeding with caution. ***`
      );
    }

    console.log('\n--- Market maker running. Press Ctrl+C to stop ---\n');

    // 4. Main loop
    while (this.running) {
      try {
        await this.cycle();
        this.stats.consecutiveErrors = 0;
      } catch (err) {
        this.stats.consecutiveErrors++;
        console.error(`Error in cycle: ${err.message}`);

        if (this.stats.consecutiveErrors >= this.config.maxErrors) {
          console.error(`\nMax consecutive errors (${this.config.maxErrors}) reached. Shutting down.`);
          break;
        }
      }

      await this.sleep(this.config.refreshInterval);
    }

    await this.stop();
  }

  async cycle() {
    // 1. Get current mid price
    const midPrice = this.getMidPrice();

    // 2. Check fills on existing orders before canceling
    const fills = this.checkFills();
    if (fills.length > 0) {
      this.processFills(fills);
    }

    // 3. Skip requote if price hasn't moved enough (saves API calls)
    if (!this.needsRequote(midPrice) && fills.length === 0 && this.activeOrders.length > 0) {
      return;
    }

    // 4. Cancel stale orders
    this.cancelActiveOrders();

    // 5. Calculate new quotes
    const { bids, asks, skewedMid, skew, inventory } = this.calculateQuotes(midPrice);

    // 6. Place new orders
    this.placeQuotes(bids, asks);

    // 7. Update state
    this.lastMidPrice = midPrice;
    this.stats.quoteCycles++;

    // 8. Display
    this.printQuotes(bids, asks, skewedMid, skew, inventory);
    this.printStatus();
    console.log('');

    // 9. Persist
    this.saveState();
  }

  async stop() {
    this.running = false;

    console.log('\nShutting down...');

    // Cancel all orders
    if (!this.config.dryRun) {
      console.log('Cancelling all open orders...');
      try {
        this.exchange.cancelAllOrders(this.config.symbol);
        console.log('All orders cancelled.');
      } catch (err) {
        console.error('Error cancelling orders:', err.message);
      }
    }

    this.saveState();

    // Final report
    console.log('\n╔══════════════════════════════════════╗');
    console.log('║         Session Summary              ║');
    console.log('╚══════════════════════════════════════╝');
    console.log(`  Quote cycles:  ${this.stats.quoteCycles}`);
    console.log(`  Buy fills:     ${this.stats.totalBuyFills} (${this.roundQty(this.stats.buyVolume)} ${this.baseAsset})`);
    console.log(`  Sell fills:    ${this.stats.totalSellFills} (${this.roundQty(this.stats.sellVolume)} ${this.baseAsset})`);
    console.log(`  Buy value:     ${this.roundPrice(this.stats.buyValue)} ${this.quoteAsset}`);
    console.log(`  Sell value:    ${this.roundPrice(this.stats.sellValue)} ${this.quoteAsset}`);
    console.log(`  Realized PnL:  ${this.roundPrice(this.stats.realizedPnl)} ${this.quoteAsset}`);
    console.log(`  Net inventory: ${this.roundQty(this.inventory)} ${this.baseAsset}`);
    const elapsed = Math.floor((Date.now() - this.stats.startTime) / 1000 / 60);
    console.log(`  Runtime:       ${elapsed} minutes`);
  }

  // ─── Utility ───────────────────────────────────────────────

  roundPrice(v) {
    const f = Math.pow(10, this.pricePrecision);
    return Math.round(v * f) / f;
  }

  roundQty(v) {
    const f = Math.pow(10, this.quantityPrecision);
    return Math.round(v * f) / f;
  }

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

module.exports = MarketMaker;
