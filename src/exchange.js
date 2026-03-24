'use strict';

const Mexc = require('mexc-sdk');

class Exchange {
  constructor(apiKey, apiSecret) {
    this.client = new Mexc.Spot(apiKey, apiSecret);
  }

  getPrice(symbol) {
    const result = this.client.tickerPrice(symbol);
    const data = JSON.parse(result);
    return parseFloat(data.price);
  }

  getOrderBook(symbol, limit = 10) {
    const result = this.client.depth(symbol, { limit });
    return JSON.parse(result);
  }

  getSymbolInfo(symbol) {
    const result = this.client.exchangeInfo({ symbol });
    const data = JSON.parse(result);
    const info = data.symbols && data.symbols[0];
    if (!info) throw new Error(`Symbol ${symbol} not found`);
    return info;
  }

  getBalances() {
    const result = this.client.accountInfo();
    const data = JSON.parse(result);
    const balances = {};
    if (data.balances) {
      for (const b of data.balances) {
        const free = parseFloat(b.free);
        const locked = parseFloat(b.locked);
        if (free > 0 || locked > 0) {
          balances[b.asset] = { free, locked, total: free + locked };
        }
      }
    }
    return balances;
  }

  placeLimitOrder(symbol, side, quantity, price) {
    const result = this.client.newOrder(symbol, side, 'LIMIT', {
      quantity: String(quantity),
      price: String(price),
      timeInForce: 'GTC',
      newOrderRespType: 'RESULT',
    });
    return JSON.parse(result);
  }

  placeTestOrder(symbol, side, quantity, price) {
    const result = this.client.newOrderTest(symbol, side, 'LIMIT', {
      quantity: String(quantity),
      price: String(price),
      timeInForce: 'GTC',
    });
    return JSON.parse(result);
  }

  cancelOrder(symbol, orderId) {
    const result = this.client.cancelOrder(symbol, { orderId: String(orderId) });
    return JSON.parse(result);
  }

  cancelAllOrders(symbol) {
    try {
      const result = this.client.cancelOpenOrders(symbol);
      return JSON.parse(result);
    } catch (err) {
      if (err.message.includes('Unknown order') || err.message.includes('no order')) {
        return [];
      }
      throw err;
    }
  }

  getOpenOrders(symbol) {
    const result = this.client.openOrders(symbol);
    return JSON.parse(result);
  }

  queryOrder(symbol, orderId) {
    const result = this.client.queryOrder(symbol, { orderId: String(orderId) });
    return JSON.parse(result);
  }

  getRecentTrades(symbol, limit = 20) {
    const result = this.client.trades(symbol, { limit });
    return JSON.parse(result);
  }
}

module.exports = Exchange;
