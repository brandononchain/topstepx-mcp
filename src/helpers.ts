/**
 * Helpers — enum labels, formatters, and error utilities
 */

// ─── Enum Maps ────────────────────────────────────────────────────────────────

export const ORDER_TYPES: Record<number, string> = {
  0: 'Unknown',
  1: 'Limit',
  2: 'Market',
  3: 'StopLimit',
  4: 'Stop',
  5: 'TrailingStop',
  6: 'JoinBid',
  7: 'JoinAsk',
};

export const ORDER_SIDES: Record<number, string> = {
  0: 'Bid (Buy)',
  1: 'Ask (Sell)',
};

export const ORDER_STATUSES: Record<number, string> = {
  0: 'None',
  1: 'Open',
  2: 'Filled',
  3: 'Cancelled',
  4: 'Expired',
  5: 'Rejected',
  6: 'Pending',
};

export const POSITION_TYPES: Record<number, string> = {
  0: 'Undefined',
  1: 'Long',
  2: 'Short',
};

export const BAR_UNITS: Record<string, number> = {
  second: 1,
  minute: 2,
  hour: 3,
  day: 4,
  week: 5,
  month: 6,
};

export const BAR_UNIT_LABELS: Record<number, string> = {
  1: 'Second',
  2: 'Minute',
  3: 'Hour',
  4: 'Day',
  5: 'Week',
  6: 'Month',
};

// ─── Formatters ───────────────────────────────────────────────────────────────

export function formatPrice(price: number | null | undefined): string {
  if (price == null) return 'N/A';
  return price.toFixed(4).replace(/\.?0+$/, '');
}

export function formatPnl(pnl: number | null | undefined): string {
  if (pnl == null) return 'N/A';
  const sign = pnl >= 0 ? '+' : '';
  return `${sign}$${pnl.toFixed(2)}`;
}

export function formatTimestamp(ts: string | null | undefined): string {
  if (!ts) return 'N/A';
  return new Date(ts).toLocaleString('en-US', { timeZone: 'America/Chicago' }) + ' CT';
}

export function formatOrder(order: {
  id: number;
  contractId: string;
  type: number;
  side: number;
  size: number;
  status: number;
  limitPrice: number | null;
  stopPrice: number | null;
  fillVolume: number;
  filledPrice: number | null;
  creationTimestamp: string;
  customTag: string | null;
}): string {
  const lines = [
    `Order #${order.id} — ${order.contractId}`,
    `  Type:    ${ORDER_TYPES[order.type] ?? order.type} | Side: ${ORDER_SIDES[order.side] ?? order.side}`,
    `  Size:    ${order.size} contract(s)`,
    `  Status:  ${ORDER_STATUSES[order.status] ?? order.status}`,
  ];
  if (order.limitPrice != null) lines.push(`  Limit:   ${formatPrice(order.limitPrice)}`);
  if (order.stopPrice != null) lines.push(`  Stop:    ${formatPrice(order.stopPrice)}`);
  if (order.fillVolume > 0) {
    lines.push(`  Filled:  ${order.fillVolume} @ ${formatPrice(order.filledPrice)}`);
  }
  if (order.customTag) lines.push(`  Tag:     ${order.customTag}`);
  lines.push(`  Created: ${formatTimestamp(order.creationTimestamp)}`);
  return lines.join('\n');
}

export function formatPosition(pos: {
  id: number;
  contractId: string;
  type: number;
  size: number;
  averagePrice: number;
  creationTimestamp: string;
}): string {
  return [
    `Position #${pos.id} — ${pos.contractId}`,
    `  Side:    ${POSITION_TYPES[pos.type] ?? pos.type}`,
    `  Size:    ${pos.size} contract(s)`,
    `  Avg Px:  ${formatPrice(pos.averagePrice)}`,
    `  Opened:  ${formatTimestamp(pos.creationTimestamp)}`,
  ].join('\n');
}

export function formatAccount(acct: {
  id: number;
  name: string;
  balance: number;
  canTrade: boolean;
  isVisible: boolean;
  simulated: boolean;
}): string {
  return [
    `Account #${acct.id} — ${acct.name}`,
    `  Balance:   $${acct.balance.toFixed(2)}`,
    `  Can Trade: ${acct.canTrade ? '✅ Yes' : '❌ No'}`,
    `  Type:      ${acct.simulated ? '🟡 Demo/Simulated' : '🟢 Live'}`,
    `  Visible:   ${acct.isVisible ? 'Yes' : 'No'}`,
  ].join('\n');
}

export function formatBar(bar: { t: string; o: number; h: number; l: number; c: number; v: number }): string {
  return `${bar.t} | O:${formatPrice(bar.o)} H:${formatPrice(bar.h)} L:${formatPrice(bar.l)} C:${formatPrice(bar.c)} V:${bar.v}`;
}

export function formatContract(c: {
  id: string;
  name: string;
  description: string;
  tickSize: number;
  tickValue: number;
  activeContract: boolean;
}): string {
  return [
    `${c.id} — ${c.name}`,
    `  Description: ${c.description}`,
    `  Tick Size:   ${c.tickSize} | Tick Value: $${c.tickValue}`,
    `  Active:      ${c.activeContract ? '✅ Yes' : '❌ No'}`,
  ].join('\n');
}

// ─── Error Helpers ────────────────────────────────────────────────────────────

export function buildError(context: string, err: unknown): string {
  if (err instanceof Error) return `❌ ${context}: ${err.message}`;
  return `❌ ${context}: ${String(err)}`;
}

export function resolveBarUnit(unitStr: string): number {
  const lower = unitStr.toLowerCase();
  if (BAR_UNITS[lower] != null) return BAR_UNITS[lower];
  const num = parseInt(unitStr, 10);
  if (BAR_UNIT_LABELS[num]) return num;
  throw new Error(`Invalid bar unit "${unitStr}". Valid: second, minute, hour, day, week, month (or 1-6)`);
}

export function resolveOrderType(typeStr: string): number {
  const lower = typeStr.toLowerCase();
  const map: Record<string, number> = {
    limit: 1, market: 2, stoplimit: 3, stop: 4, trailingstop: 5, joinbid: 6, joinask: 7,
  };
  if (map[lower] != null) return map[lower];
  const num = parseInt(typeStr, 10);
  if (ORDER_TYPES[num]) return num;
  throw new Error(`Invalid order type "${typeStr}". Valid: limit, market, stop, trailingstop, stoplimit, joinbid, joinask`);
}

export function resolveOrderSide(sideStr: string): number {
  const lower = sideStr.toLowerCase();
  if (lower === 'buy' || lower === 'bid' || lower === '0') return 0;
  if (lower === 'sell' || lower === 'ask' || lower === '1') return 1;
  throw new Error(`Invalid order side "${sideStr}". Valid: buy/bid (0) or sell/ask (1)`);
}
