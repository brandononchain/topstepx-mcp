# TopStepX MCP — Claude Code Decision Guide

This file tells Claude Code how to use the topstepx-mcp tools effectively.

## Setup Flow (first time)

```
1. tsx_authenticate       → get session token
2. tsx_get_accounts       → find your account ID (note: simulated=true = demo)
3. tsx_health_check       → confirm everything is live
```

## Decision Tree

| You say...                              | Claude uses...                                                                 |
|-----------------------------------------|--------------------------------------------------------------------------------|
| "What accounts do I have?"             | `tsx_get_accounts`                                                             |
| "Show my account status / balance"     | `tsx_get_account_status` with accountId                                        |
| "Find the NQ contract"                 | `tsx_search_contracts` query="NQ"                                              |
| "Get 5-min bars for NQ last week"      | `tsx_get_bars` unit=minute unitNumber=5                                        |
| "Buy 1 MNQ at market"                  | `tsx_place_order` type=market side=buy                                         |
| "Buy 1 NQ limit at 21500 with 10-tick SL / 20-tick TP" | `tsx_place_order` with limitPrice + stopLossTicks + takeProfitTicks |
| "What orders are working?"             | `tsx_get_open_orders`                                                          |
| "Cancel order 9056"                    | `tsx_cancel_order`                                                             |
| "Move my limit to 21480"               | `tsx_modify_order` with limitPrice                                             |
| "What positions am I in?"              | `tsx_get_positions`                                                            |
| "Flatten my NQ position"               | `tsx_close_position`                                                           |
| "Cut my position in half"              | `tsx_partial_close_position` with size=half                                    |
| "Show my trades today / P&L"           | `tsx_get_trades` with today's timestamps                                       |
| "Stream live quotes for NQ"            | `tsx_stream_connect` → `tsx_stream_subscribe_quotes` → `tsx_stream_read_events` |
| "Watch my orders in real time"         | `tsx_stream_connect` → `tsx_stream_subscribe_account` → `tsx_stream_read_events` filter=GatewayUserOrder |
| "Show DOM for ES"                      | `tsx_stream_subscribe_dom` → `tsx_stream_read_events` filter=GatewayDepth      |
| "Is the stream connected?"             | `tsx_stream_status`                                                            |
| "What order types are there?"          | `tsx_order_types_reference`                                                    |

## Account Types

- `simulated: true` = **Demo / Combine account** — safe to test strategies
- `simulated: false` = **Live funded account** — real money, use with care

Always confirm `simulated` status before placing orders. Use demo accounts for strategy testing.

## Contract ID Format

```
CON.F.US.{SYMBOL}.{EXPIRY_CODE}

Examples:
  CON.F.US.NQ.M25    → NQ June 2025
  CON.F.US.EP.U25    → ES Sep 2025
  CON.F.US.ENQ.U25   → MNQ Sep 2025
  CON.F.US.RTY.H25   → RTY Mar 2025
  CON.F.US.CL.H25    → Crude Oil Mar 2025
  CON.F.US.GC.M25    → Gold Jun 2025
```

Use `tsx_search_contracts` to find the exact ID for any symbol.

## Streaming Pattern

```
tsx_stream_connect
  → tsx_stream_subscribe_account (accountId)   # for order fills, position changes
  → tsx_stream_subscribe_quotes (contractId)   # for live bid/ask/last
  → tsx_stream_subscribe_dom (contractId)      # for Level 2 book
  → tsx_stream_read_events (filter, limit)     # pull buffered events
  → tsx_stream_status                          # confirm connectivity
  → tsx_stream_disconnect                      # when done
```

Events buffer up to 500 entries. Call `tsx_stream_read_events` regularly to drain the buffer.
After reading, the buffer is cleared unless `peek=true`.

## Bracket Orders (SL/TP)

Set stop loss and take profit at order placement — no need for separate orders:

```
tsx_place_order
  type: "market"
  side: "buy"
  size: 1
  stopLossTicks: 10      → 10 ticks below fill → market stop
  takeProfitTicks: 20    → 20 ticks above fill → limit
```

## Environment Variables

```bash
TSX_USERNAME=your@email.com
TSX_API_KEY=your-api-key-here

# Optional overrides:
TSX_API_URL=https://api.topstepx.com/api
TSX_USER_HUB_URL=https://rtc.topstepx.com/hubs/user
TSX_MARKET_HUB_URL=https://rtc.topstepx.com/hubs/market
```

## Claude Code MCP Config

```json
{
  "mcpServers": {
    "topstepx": {
      "command": "node",
      "args": ["/path/to/topstepx-mcp/dist/server.js"],
      "env": {
        "TSX_USERNAME": "your@email.com",
        "TSX_API_KEY": "your-api-key"
      }
    }
  }
}
```

Or with tsx (dev mode):

```json
{
  "mcpServers": {
    "topstepx": {
      "command": "npx",
      "args": ["tsx", "/path/to/topstepx-mcp/src/server.ts"],
      "env": {
        "TSX_USERNAME": "your@email.com",
        "TSX_API_KEY": "your-api-key"
      }
    }
  }
}
```

## Important Notes

- **VPS/cloud is prohibited** by TopStepX ToS. Run this MCP server on your local machine only.
- **Demo first.** Always test strategies on simulated accounts before going live.
- **No order reversals.** TopStepX does not review or reverse API-placed orders.
- Token expires every 24h — the client auto-refreshes, but call `tsx_authenticate` if you get 401s.
