#!/usr/bin/env node
'use strict';

require('dotenv').config();

const MarketMaker = require('./src/market-maker');
const config = require('./src/config');

console.log(`
╔══════════════════════════════════════════╗
║        MEXC Market Maker Bot             ║
╚══════════════════════════════════════════╝
`);

console.log('Configuration:');
console.log(`  Symbol:            ${config.symbol}`);
console.log(`  Spread:            ${config.spreadPct}%`);
console.log(`  Layers:            ${config.numLayers} (spacing: ${config.layerSpacingPct}%)`);
console.log(`  Order Qty:         ${config.orderQty} (multiplier: ${config.layerQtyMultiplier}x)`);
console.log(`  Max Inventory:     ${config.maxInventory}`);
console.log(`  Inventory Skew:    ${config.inventorySkew}`);
console.log(`  Volatility Guard:  ${config.volatilityThreshold}%`);
console.log(`  Requote Threshold: ${config.requoteThreshold}%`);
console.log(`  Refresh Interval:  ${config.refreshInterval}ms`);
console.log(`  Dry Run:           ${config.dryRun}`);
console.log('');

const bot = new MarketMaker(config);

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[${signal}] Shutting down gracefully...`);
  bot.stop().then(() => {
    process.exit(0);
  }).catch((err) => {
    console.error('Error during shutdown:', err.message);
    process.exit(1);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

bot.start().catch((err) => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
