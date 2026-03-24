'use strict';

const config = {
  apiKey:              process.env.MEXC_API_KEY || '',
  apiSecret:           process.env.MEXC_API_SECRET || '',
  symbol:              (process.env.SYMBOL || 'BTCUSDT').toUpperCase(),

  // Spread & pricing
  spreadPct:           parseFloat(process.env.SPREAD_PCT || '0.2'),
  numLayers:           parseInt(process.env.NUM_LAYERS || '3', 10),
  layerSpacingPct:     parseFloat(process.env.LAYER_SPACING_PCT || '0.1'),

  // Order sizing
  orderQty:            parseFloat(process.env.ORDER_QTY || '0.001'),
  layerQtyMultiplier:  parseFloat(process.env.LAYER_QTY_MULTIPLIER || '1.0'),

  // Inventory management
  maxInventory:        parseFloat(process.env.MAX_INVENTORY || '0.05'),
  inventorySkew:       parseFloat(process.env.INVENTORY_SKEW || '0.5'),

  // Volatility guard
  volatilityThreshold: parseFloat(process.env.VOLATILITY_THRESHOLD || '0.5'),

  // Timing
  refreshInterval:     parseInt(process.env.REFRESH_INTERVAL || '5000', 10),
  requoteThreshold:    parseFloat(process.env.REQUOTE_THRESHOLD || '0.1'),

  // Safety
  dryRun:              (process.env.DRY_RUN || 'true').toLowerCase() === 'true',
  maxErrors:           parseInt(process.env.MAX_ERRORS || '10', 10),
};

// --- Validation ---
if (!config.apiKey || !config.apiSecret) {
  console.error('Error: MEXC_API_KEY and MEXC_API_SECRET must be set in .env');
  process.exit(1);
}
if (config.spreadPct <= 0) {
  console.error('Error: SPREAD_PCT must be positive');
  process.exit(1);
}
if (config.numLayers < 1) {
  console.error('Error: NUM_LAYERS must be at least 1');
  process.exit(1);
}
if (config.orderQty <= 0) {
  console.error('Error: ORDER_QTY must be positive');
  process.exit(1);
}

module.exports = config;
