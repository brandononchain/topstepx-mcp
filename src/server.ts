#!/usr/bin/env node
/**
 * TopStepX MCP Server
 * AI-assisted futures trading — connects Claude Code to TopStepX for demo/live order management
 *
 * Architecture:
 *   Claude Code ←→ MCP Server (stdio) ←→ REST/SignalR ←→ TopStepX API
 *
 * Tools:
 *   Auth       — tsx_authenticate, tsx_validate_session
 *   Accounts   — tsx_get_accounts, tsx_get_account_status
 *   Contracts  — tsx_search_contracts, tsx_get_contract, tsx_list_contracts
 *   Market     — tsx_get_bars
 *   Orders     — tsx_place_order, tsx_cancel_order, tsx_modify_order,
 *                tsx_get_open_orders, tsx_get_order_history
 *   Positions  — tsx_get_positions, tsx_close_position, tsx_partial_close_position
 *   Trades     — tsx_get_trades
 *   Streaming  — tsx_stream_connect, tsx_stream_subscribe_account,
 *                tsx_stream_subscribe_quotes, tsx_stream_subscribe_dom,
 *                tsx_stream_unsubscribe, tsx_stream_read_events,
 *                tsx_stream_status, tsx_stream_disconnect
 *   Info       — tsx_health_check, tsx_order_types_reference
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { getClient, setClient } from './client.js';
import { realtimeManager } from './realtime.js';
import {
  formatAccount,
  formatOrder,
  formatPosition,
  formatBar,
  formatContract,
  formatPnl,
  formatTimestamp,
  buildError,
  resolveBarUnit,
  resolveOrderType,
  resolveOrderSide,
  ORDER_TYPES,
  ORDER_SIDES,
  ORDER_STATUSES,
  POSITION_TYPES,
  BAR_UNIT_LABELS,
} from './helpers.js';

const server = new McpServer({
  name: 'topstepx-mcp',
  version: '1.0.0',
});

// ═══════════════════════════════════════════════════════════════════════════════
// AUTH TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

server.registerTool(
  'tsx_authenticate',
  {
    description:
      'Authenticate with TopStepX using your username and API key. Returns a JWT session token valid for 24 hours. Required before any other tool call unless TSX_USERNAME and TSX_API_KEY env vars are set.',
    inputSchema: z.object({
      username: z.string().describe('Your TopStepX username / email'),
      apiKey: z.string().describe('Your TopStepX API key from dashboard.projectx.com'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  async ({ username, apiKey }) => {
    try {
      const client = setClient(username, apiKey);
      const token = await client.authenticate();
      return {
        content: [
          {
            type: 'text',
            text: `✅ Authenticated successfully.\nToken acquired (expires in 24h).\nYou can now call any tsx_* tool.`,
          },
        ],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Authentication', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_validate_session',
  {
    description: 'Validate the current session token is still active. Returns token status and expiry info.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async () => {
    try {
      const client = getClient();
      const valid = await client.validateSession();
      const token = client.getToken();
      return {
        content: [
          {
            type: 'text',
            text: valid
              ? `✅ Session is valid.\nToken: ${token?.slice(0, 20)}...`
              : `⚠️ Session invalid or expired. Call tsx_authenticate to re-authenticate.`,
          },
        ],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Validate session', err) }], isError: true };
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// ACCOUNT TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

server.registerTool(
  'tsx_get_accounts',
  {
    description:
      'List all TopStepX accounts (demo/simulated and live). Shows balance, trading eligibility, and account type. Use this first to get account IDs needed for order/position tools.',
    inputSchema: z.object({
      onlyActive: z.boolean().default(true).describe('Only return active accounts (default true)'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ onlyActive }) => {
    try {
      const accounts = await getClient().searchAccounts(onlyActive);
      if (!accounts.length) {
        return { content: [{ type: 'text', text: 'No accounts found.' }] };
      }
      const text = accounts.map(formatAccount).join('\n\n');
      return { content: [{ type: 'text', text }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Get accounts', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_get_account_status',
  {
    description:
      'Get detailed status for a specific account: balance, open positions count, open orders count, and P&L summary. Good for a quick dashboard view before placing trades.',
    inputSchema: z.object({
      accountId: z.number().int().describe('Account ID from tsx_get_accounts'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ accountId }) => {
    try {
      const client = getClient();
      const [accounts, positions, openOrders] = await Promise.all([
        client.searchAccounts(false),
        client.searchPositions(accountId),
        client.searchOpenOrders(accountId),
      ]);

      const account = accounts.find((a) => a.id === accountId);
      if (!account) {
        return { content: [{ type: 'text', text: `❌ Account #${accountId} not found.` }], isError: true };
      }

      const lines = [
        formatAccount(account),
        `\n📊 Open Positions: ${positions.length}`,
        `📋 Open Orders:    ${openOrders.length}`,
      ];

      if (positions.length > 0) {
        lines.push('\nPositions:');
        for (const pos of positions) lines.push('  ' + formatPosition(pos).replace(/\n/g, '\n  '));
      }

      return { content: [{ type: 'text', text: lines.join('\n') }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Get account status', err) }], isError: true };
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// CONTRACT / MARKET DATA TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

server.registerTool(
  'tsx_search_contracts',
  {
    description:
      'Search for tradeable futures contracts by symbol or name (e.g. "NQ", "ES", "CL", "GC"). Returns contract IDs in CON.F.US.NQ.M25 format needed for placing orders.',
    inputSchema: z.object({
      query: z.string().describe('Symbol or name to search (e.g. "NQ", "MES", "crude oil")'),
      live: z
        .boolean()
        .default(false)
        .describe('Search live contracts (true) or simulated/demo contracts (false)'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ query, live }) => {
    try {
      const contracts = await getClient().searchContracts(query, live);
      if (!contracts.length) {
        return { content: [{ type: 'text', text: `No contracts found for "${query}".` }] };
      }
      const text = contracts.map(formatContract).join('\n\n');
      return { content: [{ type: 'text', text }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Search contracts', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_get_contract',
  {
    description: 'Get details for a specific contract by its ID (e.g. "CON.F.US.NQ.M25").',
    inputSchema: z.object({
      contractId: z.string().describe('Contract ID in CON.F.US.SYMBOL.EXPIRY format'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ contractId }) => {
    try {
      const contract = await getClient().searchContractById(contractId);
      if (!contract) {
        return { content: [{ type: 'text', text: `Contract "${contractId}" not found.` }] };
      }
      return { content: [{ type: 'text', text: formatContract(contract) }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Get contract', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_list_contracts',
  {
    description: 'List all available contracts on the platform.',
    inputSchema: z.object({
      live: z.boolean().default(false).describe('List live contracts (true) or demo/sim contracts (false)'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ live }) => {
    try {
      const contracts = await getClient().listContracts(live);
      if (!contracts.length) {
        return { content: [{ type: 'text', text: 'No contracts available.' }] };
      }
      const text = contracts.map((c) => `${c.id} — ${c.name} (${c.description})`).join('\n');
      return { content: [{ type: 'text', text }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('List contracts', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_get_bars',
  {
    description:
      'Retrieve OHLCV historical bars for a contract. Max 20,000 bars per request. Use for chart analysis, strategy backtesting, or feeding indicators.',
    inputSchema: z.object({
      contractId: z.string().describe('Contract ID (e.g. "CON.F.US.NQ.M25")'),
      startTime: z.string().describe('Start time in ISO 8601 format (e.g. "2025-01-01T00:00:00Z")'),
      endTime: z.string().describe('End time in ISO 8601 format'),
      unit: z
        .string()
        .default('minute')
        .describe('Bar unit: second, minute, hour, day, week, month (or 1-6)'),
      unitNumber: z.number().int().default(5).describe('Number of units per bar (e.g. 5 for 5-minute bars)'),
      limit: z.number().int().default(100).describe('Max bars to return (max 20000)'),
      live: z.boolean().default(false).describe('Use live data subscription (true) or sim (false)'),
      includePartialBar: z.boolean().default(false).describe('Include the current partial/incomplete bar'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ contractId, startTime, endTime, unit, unitNumber, limit, live, includePartialBar }) => {
    try {
      const unitNum = resolveBarUnit(unit);
      const bars = await getClient().retrieveBars({
        contractId,
        live,
        startTime,
        endTime,
        unit: unitNum,
        unitNumber,
        limit,
        includePartialBar,
      });

      if (!bars.length) {
        return { content: [{ type: 'text', text: 'No bars returned for the specified range.' }] };
      }

      const header = `${bars.length} bars | ${contractId} | ${unitNumber}${BAR_UNIT_LABELS[unitNum]}`;
      const rows = bars.map(formatBar).join('\n');
      return { content: [{ type: 'text', text: `${header}\n\n${rows}` }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Get bars', err) }], isError: true };
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// ORDER TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

server.registerTool(
  'tsx_place_order',
  {
    description:
      'Place a futures order on TopStepX. Supports market, limit, stop, trailing stop, JoinBid, JoinAsk. Optional bracket orders (stop loss + take profit) can be attached in one call. Works on demo and live accounts.',
    inputSchema: z.object({
      accountId: z.number().int().describe('Account ID from tsx_get_accounts'),
      contractId: z.string().describe('Contract ID (e.g. "CON.F.US.NQ.M25")'),
      type: z
        .string()
        .describe('Order type: market, limit, stop, trailingstop, stoplimit, joinbid, joinask'),
      side: z.string().describe('Order side: buy/bid or sell/ask'),
      size: z.number().int().positive().describe('Number of contracts'),
      limitPrice: z.number().optional().nullable().describe('Limit price (required for Limit orders)'),
      stopPrice: z.number().optional().nullable().describe('Stop price (required for Stop orders)'),
      trailPrice: z.number().optional().nullable().describe('Trail amount (required for TrailingStop orders)'),
      customTag: z
        .string()
        .optional()
        .nullable()
        .describe('Optional unique tag for this order (must be unique per account)'),
      stopLossTicks: z
        .number()
        .int()
        .optional()
        .describe('Attach a stop loss bracket X ticks from fill price'),
      stopLossType: z
        .string()
        .optional()
        .default('market')
        .describe('Stop loss bracket order type (default: market)'),
      takeProfitTicks: z
        .number()
        .int()
        .optional()
        .describe('Attach a take profit bracket X ticks from fill price'),
      takeProfitType: z
        .string()
        .optional()
        .default('limit')
        .describe('Take profit bracket order type (default: limit)'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  async ({
    accountId,
    contractId,
    type,
    side,
    size,
    limitPrice,
    stopPrice,
    trailPrice,
    customTag,
    stopLossTicks,
    stopLossType,
    takeProfitTicks,
    takeProfitType,
  }) => {
    try {
      const orderType = resolveOrderType(type);
      const orderSide = resolveOrderSide(side);

      const params = {
        accountId,
        contractId,
        type: orderType,
        side: orderSide,
        size,
        limitPrice: limitPrice ?? null,
        stopPrice: stopPrice ?? null,
        trailPrice: trailPrice ?? null,
        customTag: customTag ?? null,
        stopLossBracket: stopLossTicks != null
          ? { ticks: stopLossTicks, type: resolveOrderType(stopLossType ?? 'market') }
          : null,
        takeProfitBracket: takeProfitTicks != null
          ? { ticks: takeProfitTicks, type: resolveOrderType(takeProfitType ?? 'limit') }
          : null,
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const result = await getClient().placeOrder(params as any);

      const lines = [
        `✅ Order placed successfully!`,
        `Order ID: ${result.orderId}`,
        `Account:  #${accountId}`,
        `Contract: ${contractId}`,
        `Type:     ${ORDER_TYPES[orderType]} | Side: ${ORDER_SIDES[orderSide]}`,
        `Size:     ${size} contract(s)`,
      ];
      if (limitPrice != null) lines.push(`Limit:    ${limitPrice}`);
      if (stopPrice != null) lines.push(`Stop:     ${stopPrice}`);
      if (stopLossTicks != null) lines.push(`SL Bkt:   ${stopLossTicks} ticks (${stopLossType})`);
      if (takeProfitTicks != null) lines.push(`TP Bkt:   ${takeProfitTicks} ticks (${takeProfitType})`);
      if (customTag) lines.push(`Tag:      ${customTag}`);

      return { content: [{ type: 'text', text: lines.join('\n') }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Place order', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_cancel_order',
  {
    description: 'Cancel an open order by order ID.',
    inputSchema: z.object({
      orderId: z.number().int().describe('Order ID to cancel'),
      accountId: z.number().int().describe('Account ID the order belongs to'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  async ({ orderId, accountId }) => {
    try {
      await getClient().cancelOrder(orderId, accountId);
      return {
        content: [{ type: 'text', text: `✅ Order #${orderId} cancelled successfully.` }],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Cancel order', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_modify_order',
  {
    description: 'Modify an open order — change size, limit price, stop price, or trail price.',
    inputSchema: z.object({
      orderId: z.number().int().describe('Order ID to modify'),
      accountId: z.number().int().describe('Account ID the order belongs to'),
      size: z.number().int().positive().optional().describe('New size (contracts)'),
      limitPrice: z.number().optional().nullable().describe('New limit price'),
      stopPrice: z.number().optional().nullable().describe('New stop price'),
      trailPrice: z.number().optional().nullable().describe('New trail price'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  async ({ orderId, accountId, size, limitPrice, stopPrice, trailPrice }) => {
    try {
      await getClient().modifyOrder({ orderId, accountId, size, limitPrice, stopPrice, trailPrice });
      return {
        content: [{ type: 'text', text: `✅ Order #${orderId} modified successfully.` }],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Modify order', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_get_open_orders',
  {
    description: 'Get all currently open (working) orders for an account.',
    inputSchema: z.object({
      accountId: z.number().int().describe('Account ID'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ accountId }) => {
    try {
      const orders = await getClient().searchOpenOrders(accountId);
      if (!orders.length) {
        return { content: [{ type: 'text', text: 'No open orders.' }] };
      }
      const text = orders.map(formatOrder).join('\n\n');
      return { content: [{ type: 'text', text: `${orders.length} open order(s):\n\n${text}` }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Get open orders', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_get_order_history',
  {
    description: 'Search historical orders for an account within a date range.',
    inputSchema: z.object({
      accountId: z.number().int().describe('Account ID'),
      startTimestamp: z
        .string()
        .optional()
        .describe('Start time ISO 8601 (e.g. "2025-01-01T00:00:00Z")'),
      endTimestamp: z.string().optional().describe('End time ISO 8601'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ accountId, startTimestamp, endTimestamp }) => {
    try {
      const orders = await getClient().searchOrders({ accountId, startTimestamp, endTimestamp });
      if (!orders.length) {
        return { content: [{ type: 'text', text: 'No orders found in this range.' }] };
      }
      const text = orders.map(formatOrder).join('\n\n');
      return { content: [{ type: 'text', text: `${orders.length} order(s):\n\n${text}` }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Get order history', err) }], isError: true };
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// POSITION TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

server.registerTool(
  'tsx_get_positions',
  {
    description: 'Get all open positions for an account.',
    inputSchema: z.object({
      accountId: z.number().int().describe('Account ID'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ accountId }) => {
    try {
      const positions = await getClient().searchPositions(accountId);
      if (!positions.length) {
        return { content: [{ type: 'text', text: 'No open positions.' }] };
      }
      const text = positions.map(formatPosition).join('\n\n');
      return { content: [{ type: 'text', text: `${positions.length} open position(s):\n\n${text}` }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Get positions', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_close_position',
  {
    description:
      'Close an entire open position for a contract (market order to flatten). This is a destructive trading action — confirm intent before calling.',
    inputSchema: z.object({
      accountId: z.number().int().describe('Account ID'),
      contractId: z.string().describe('Contract ID of the position to close'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  async ({ accountId, contractId }) => {
    try {
      await getClient().closePosition(accountId, contractId);
      return {
        content: [
          {
            type: 'text',
            text: `✅ Position closed: ${contractId} on account #${accountId}.\nA market order has been submitted to flatten the position.`,
          },
        ],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Close position', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_partial_close_position',
  {
    description: 'Partially close an open position by reducing size.',
    inputSchema: z.object({
      accountId: z.number().int().describe('Account ID'),
      contractId: z.string().describe('Contract ID of the position'),
      size: z.number().int().positive().describe('Number of contracts to close (must be < current position size)'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  async ({ accountId, contractId, size }) => {
    try {
      await getClient().partialClosePosition(accountId, contractId, size);
      return {
        content: [
          {
            type: 'text',
            text: `✅ Partial close submitted: ${size} contract(s) of ${contractId} on account #${accountId}.`,
          },
        ],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Partial close position', err) }], isError: true };
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// TRADE HISTORY TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

server.registerTool(
  'tsx_get_trades',
  {
    description:
      'Get trade execution history for an account. Shows fills, P&L per trade, and fees. Use for performance analysis.',
    inputSchema: z.object({
      accountId: z.number().int().describe('Account ID'),
      startTimestamp: z.string().optional().describe('Start time ISO 8601'),
      endTimestamp: z.string().optional().describe('End time ISO 8601'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ accountId, startTimestamp, endTimestamp }) => {
    try {
      const trades = await getClient().searchTrades({ accountId, startTimestamp, endTimestamp });
      if (!trades.length) {
        return { content: [{ type: 'text', text: 'No trades found in this range.' }] };
      }

      let totalPnl = 0;
      let totalFees = 0;
      let totalCommissions = 0;
      const lines = trades.map((t) => {
        if (t.profitAndLoss != null) totalPnl += t.profitAndLoss;
        totalFees += t.fees;
        totalCommissions += t.commissions ?? 0;
        return [
          `Trade #${t.id} — ${t.contractId}`,
          `  Side:  ${t.side === 0 ? 'Buy' : 'Sell'} | Size: ${t.size}`,
          `  Price: ${t.price}`,
          `  P&L:   ${formatPnl(t.profitAndLoss)} | Comm: $${(t.commissions ?? 0).toFixed(2)} | Fees: $${t.fees.toFixed(2)}`,
          `  Time:  ${formatTimestamp(t.creationTimestamp)}`,
          t.voided ? '  ⚠️ VOIDED' : '',
        ]
          .filter(Boolean)
          .join('\n');
      });

      const summary = [
        `${trades.length} trade(s)`,
        `Total P&L: ${formatPnl(totalPnl)}`,
        `Total Comm: $${totalCommissions.toFixed(2)}`,
        `Total Fees: $${totalFees.toFixed(2)}`,
        `Net: ${formatPnl(totalPnl - totalFees - totalCommissions)}`,
      ].join(' | ');

      return {
        content: [{ type: 'text', text: `${summary}\n\n${lines.join('\n\n')}` }],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Get trades', err) }], isError: true };
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// STREAMING TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

server.registerTool(
  'tsx_stream_connect',
  {
    description:
      'Connect to TopStepX real-time SignalR hubs (user hub for account/orders/positions, market hub for quotes). Must be called before subscribe tools. Automatically reconnects on disconnect.',
    inputSchema: z.object({
      connectUserHub: z
        .boolean()
        .default(true)
        .describe('Connect to user hub (account/order/position/trade events)'),
      connectMarketHub: z
        .boolean()
        .default(true)
        .describe('Connect to market hub (quotes/trades/DOM)'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  async ({ connectUserHub, connectMarketHub }) => {
    try {
      const token = await getClient().ensureAuthenticated();
      const results: string[] = [];

      if (connectUserHub) {
        await realtimeManager.connectUserHub(token);
        results.push('✅ User hub connected (accounts, orders, positions, trades)');
      }
      if (connectMarketHub) {
        await realtimeManager.connectMarketHub(token);
        results.push('✅ Market hub connected (quotes, trades, DOM)');
      }

      results.push('\nCall tsx_stream_subscribe_account or tsx_stream_subscribe_quotes to start receiving data.');
      return { content: [{ type: 'text', text: results.join('\n') }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Stream connect', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_stream_subscribe_account',
  {
    description:
      'Subscribe to real-time account updates: orders, positions, trades, and account balance changes for a specific account.',
    inputSchema: z.object({
      accountId: z.number().int().describe('Account ID to subscribe to'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  async ({ accountId }) => {
    try {
      await realtimeManager.subscribeAccount(accountId);
      return {
        content: [
          {
            type: 'text',
            text: `✅ Subscribed to account #${accountId} events.\nCall tsx_stream_read_events to read buffered events.`,
          },
        ],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Subscribe account', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_stream_subscribe_quotes',
  {
    description:
      'Subscribe to real-time market quotes and trade prints for a contract. Buffers events for tsx_stream_read_events.',
    inputSchema: z.object({
      contractId: z.string().describe('Contract ID to subscribe quotes for (e.g. "CON.F.US.NQ.M25")'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  async ({ contractId }) => {
    try {
      await realtimeManager.subscribeQuotes(contractId);
      return {
        content: [
          {
            type: 'text',
            text: `✅ Subscribed to quotes for ${contractId}.\nCall tsx_stream_read_events to read buffered quotes.`,
          },
        ],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Subscribe quotes', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_stream_subscribe_dom',
  {
    description:
      'Subscribe to real-time Level 2 / Depth of Market (DOM) data for a contract. Streams bid/ask ladder updates.',
    inputSchema: z.object({
      contractId: z.string().describe('Contract ID (e.g. "CON.F.US.NQ.M25")'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  async ({ contractId }) => {
    try {
      await realtimeManager.subscribeDom(contractId);
      return {
        content: [
          {
            type: 'text',
            text: `✅ Subscribed to DOM for ${contractId}.\nCall tsx_stream_read_events with filter "GatewayDepth" to read.`,
          },
        ],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Subscribe DOM', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_stream_unsubscribe',
  {
    description: 'Unsubscribe from a contract or account stream.',
    inputSchema: z.object({
      contractId: z
        .string()
        .optional()
        .describe('Contract ID to unsubscribe market data for'),
      accountId: z
        .number()
        .int()
        .optional()
        .describe('Account ID to unsubscribe user events for'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  async ({ contractId, accountId }) => {
    try {
      const results: string[] = [];
      if (contractId) {
        await realtimeManager.unsubscribeContract(contractId);
        results.push(`✅ Unsubscribed market data for ${contractId}`);
      }
      if (accountId != null) {
        await realtimeManager.unsubscribeAccount(accountId);
        results.push(`✅ Unsubscribed account events for #${accountId}`);
      }
      if (!results.length) results.push('Nothing to unsubscribe — provide contractId or accountId');
      return { content: [{ type: 'text', text: results.join('\n') }] };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Unsubscribe', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_stream_read_events',
  {
    description:
      'Read and drain buffered real-time events. Returns recent events from the stream buffer. Use filter to focus on specific event types. After reading, the buffer is cleared.',
    inputSchema: z.object({
      filter: z
        .enum([
          'GatewayUserAccount',
          'GatewayUserOrder',
          'GatewayUserPosition',
          'GatewayUserTrade',
          'GatewayQuote',
          'GatewayTrade',
          'GatewayDepth',
        ])
        .optional()
        .describe('Filter events by type (omit to read all)'),
      limit: z.number().int().default(50).describe('Max events to return (default 50)'),
      peek: z
        .boolean()
        .default(false)
        .describe('If true, read without clearing the buffer (default: drain/clear)'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async ({ filter, limit, peek }) => {
    try {
      const events = peek
        ? realtimeManager.peekEvents(filter, limit)
        : realtimeManager.drainEvents(filter, limit);

      if (!events.length) {
        return {
          content: [
            {
              type: 'text',
              text: `No buffered events${filter ? ` of type ${filter}` : ''}. Make sure tsx_stream_connect and tsx_stream_subscribe_* were called.`,
            },
          ],
        };
      }

      const lines = events.map(
        (e) => `[${e.timestamp}] ${e.event}\n${JSON.stringify(e.data, null, 2)}`
      );
      return {
        content: [
          {
            type: 'text',
            text: `${events.length} event(s) ${peek ? '(peek — buffer not cleared)' : '(buffer cleared)'}:\n\n${lines.join('\n\n')}`,
          },
        ],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Read events', err) }], isError: true };
    }
  }
);

server.registerTool(
  'tsx_stream_status',
  {
    description:
      'Check the current status of SignalR connections — whether user hub and market hub are connected, what accounts/contracts are subscribed, and how many events are buffered.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async () => {
    const status = realtimeManager.getStatus();
    const lines = [
      `User Hub:           ${status.userHub}`,
      `Market Hub:         ${status.marketHub}`,
      `Subscribed Accounts: ${status.subscribedAccounts.join(', ') || 'none'}`,
      `Subscribed Contracts: ${status.subscribedContracts.join(', ') || 'none'}`,
      `Buffered Events:     ${status.bufferedEvents}`,
    ];
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }
);

server.registerTool(
  'tsx_stream_disconnect',
  {
    description: 'Disconnect all SignalR hub connections and clear the event buffer.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  async () => {
    try {
      await realtimeManager.disconnect();
      return {
        content: [{ type: 'text', text: '✅ All stream connections closed and buffer cleared.' }],
      };
    } catch (err) {
      return { content: [{ type: 'text', text: buildError('Disconnect streams', err) }], isError: true };
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// INFO / UTILITY TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

server.registerTool(
  'tsx_health_check',
  {
    description:
      'Verify TopStepX API connectivity and current session status. Good first call to confirm everything is wired up.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async () => {
    const lines: string[] = ['TopStepX MCP Health Check\n'];

    // Auth check
    try {
      const client = getClient();
      const valid = await client.validateSession();
      lines.push(`Auth:     ${valid ? '✅ Session valid' : '⚠️ No valid session — call tsx_authenticate'}`);
    } catch {
      lines.push('Auth:     ❌ Not configured — set TSX_USERNAME + TSX_API_KEY or call tsx_authenticate');
    }

    // Stream status
    const streamStatus = realtimeManager.getStatus();
    lines.push(`User Hub: ${streamStatus.userHub === 'Connected' ? '✅' : '⚪'} ${streamStatus.userHub}`);
    lines.push(`Mkt Hub:  ${streamStatus.marketHub === 'Connected' ? '✅' : '⚪'} ${streamStatus.marketHub}`);

    // API reachability
    try {
      const res = await fetch('https://api.topstepx.com/api');
      lines.push(`API URL:  ✅ Reachable (${res.status})`);
    } catch {
      lines.push('API URL:  ❌ Unreachable — check network');
    }

    lines.push('\nRequired env vars: TSX_USERNAME, TSX_API_KEY');
    lines.push('Optional env vars: TSX_API_URL, TSX_USER_HUB_URL, TSX_MARKET_HUB_URL');

    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }
);

server.registerTool(
  'tsx_order_types_reference',
  {
    description:
      'Reference guide for all order types, sides, statuses, position types, and bar units supported by TopStepX. Useful when building strategies.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  async () => {
    const lines = [
      '── Order Types ──────────────────────────────',
      ...Object.entries(ORDER_TYPES).map(([k, v]) => `  ${k} = ${v}`),
      '',
      '── Order Sides ──────────────────────────────',
      ...Object.entries(ORDER_SIDES).map(([k, v]) => `  ${k} = ${v}`),
      '',
      '── Order Statuses ───────────────────────────',
      ...Object.entries(ORDER_STATUSES).map(([k, v]) => `  ${k} = ${v}`),
      '',
      '── Position Types ───────────────────────────',
      ...Object.entries(POSITION_TYPES).map(([k, v]) => `  ${k} = ${v}`),
      '',
      '── Bar Units (tsx_get_bars) ─────────────────',
      '  1 = second   2 = minute   3 = hour',
      '  4 = day      5 = week     6 = month',
      '',
      '── Contract ID Format ───────────────────────',
      '  CON.F.US.{SYMBOL}.{EXPIRY}',
      '  e.g. CON.F.US.NQ.M25  (NQ June 2025)',
      '       CON.F.US.EP.U25  (ES Sep 2025)',
      '       CON.F.US.ENQ.U25 (MNQ Sep 2025)',
      '',
      '── Stream Events ────────────────────────────',
      '  User Hub:   GatewayUserAccount, GatewayUserOrder',
      '              GatewayUserPosition, GatewayUserTrade',
      '  Market Hub: GatewayQuote, GatewayTrade, GatewayDepth',
    ];
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// BOOT
// ═══════════════════════════════════════════════════════════════════════════════

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('TopStepX MCP server running on stdio');
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
