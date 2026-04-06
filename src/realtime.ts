/**
 * TopStepX Real-Time Streaming
 * SignalR connections to User Hub (orders/positions/accounts) and Market Hub (quotes/trades/DOM)
 * Uses @microsoft/signalr with WebSocket-only transport + skipNegotiation
 */

import * as signalR from '@microsoft/signalr';

const USER_HUB_URL = process.env.TSX_USER_HUB_URL || 'https://rtc.topstepx.com/hubs/user';
const MARKET_HUB_URL = process.env.TSX_MARKET_HUB_URL || 'https://rtc.topstepx.com/hubs/market';

type EventCallback = (data: unknown) => void;
type QuoteCallback = (contractId: string, data: unknown) => void;

interface StreamEvent {
  timestamp: string;
  event: string;
  data: unknown;
}

class RealtimeManager {
  private userConnection: signalR.HubConnection | null = null;
  private marketConnection: signalR.HubConnection | null = null;
  private eventBuffer: StreamEvent[] = [];
  private maxBufferSize = 500;
  private subscribedAccounts: Set<number> = new Set();
  private subscribedContracts: Set<string> = new Set();

  // ─── User Hub ─────────────────────────────────────────────────────────────

  async connectUserHub(token: string): Promise<void> {
    if (this.userConnection?.state === signalR.HubConnectionState.Connected) return;

    this.userConnection = new signalR.HubConnectionBuilder()
      .withUrl(`${USER_HUB_URL}?access_token=${token}`, {
        skipNegotiation: true,
        transport: signalR.HttpTransportType.WebSockets,
        accessTokenFactory: () => token,
      })
      .withAutomaticReconnect()
      .configureLogging(signalR.LogLevel.Warning)
      .build();

    this.userConnection.on('GatewayUserAccount', (data) => {
      this.buffer('GatewayUserAccount', data);
    });
    this.userConnection.on('GatewayUserOrder', (data) => {
      this.buffer('GatewayUserOrder', data);
    });
    this.userConnection.on('GatewayUserPosition', (data) => {
      this.buffer('GatewayUserPosition', data);
    });
    this.userConnection.on('GatewayUserTrade', (data) => {
      this.buffer('GatewayUserTrade', data);
    });

    this.userConnection.onreconnected(() => {
      // Re-subscribe all accounts on reconnect
      for (const accountId of this.subscribedAccounts) {
        this.subscribeAccount(accountId).catch(console.error);
      }
    });

    await this.userConnection.start();
  }

  async subscribeAccount(accountId: number): Promise<void> {
    if (!this.userConnection || this.userConnection.state !== signalR.HubConnectionState.Connected) {
      throw new Error('User hub not connected. Call tsx_stream_connect first.');
    }
    await this.userConnection.invoke('SubscribeAccounts');
    await this.userConnection.invoke('SubscribeOrders', accountId);
    await this.userConnection.invoke('SubscribePositions', accountId);
    await this.userConnection.invoke('SubscribeTrades', accountId);
    this.subscribedAccounts.add(accountId);
  }

  async unsubscribeAccount(accountId: number): Promise<void> {
    if (!this.userConnection) return;
    await this.userConnection.invoke('UnsubscribeAccounts');
    await this.userConnection.invoke('UnsubscribeOrders', accountId);
    await this.userConnection.invoke('UnsubscribePositions', accountId);
    await this.userConnection.invoke('UnsubscribeTrades', accountId);
    this.subscribedAccounts.delete(accountId);
  }

  // ─── Market Hub ───────────────────────────────────────────────────────────

  async connectMarketHub(token: string): Promise<void> {
    if (this.marketConnection?.state === signalR.HubConnectionState.Connected) return;

    this.marketConnection = new signalR.HubConnectionBuilder()
      .withUrl(`${MARKET_HUB_URL}?access_token=${token}`, {
        skipNegotiation: true,
        transport: signalR.HttpTransportType.WebSockets,
        accessTokenFactory: () => token,
      })
      .withAutomaticReconnect()
      .configureLogging(signalR.LogLevel.Warning)
      .build();

    this.marketConnection.on('GatewayQuote', (contractId: string, data) => {
      this.buffer('GatewayQuote', { contractId, ...data });
    });
    this.marketConnection.on('GatewayTrade', (contractId: string, data) => {
      this.buffer('GatewayTrade', { contractId, ...data });
    });
    this.marketConnection.on('GatewayDepth', (contractId: string, data) => {
      this.buffer('GatewayDepth', { contractId, ...data });
    });

    this.marketConnection.onreconnected(() => {
      for (const contractId of this.subscribedContracts) {
        this.subscribeQuotes(contractId).catch(console.error);
      }
    });

    await this.marketConnection.start();
  }

  async subscribeQuotes(contractId: string): Promise<void> {
    if (!this.marketConnection || this.marketConnection.state !== signalR.HubConnectionState.Connected) {
      throw new Error('Market hub not connected. Call tsx_stream_connect first.');
    }
    await this.marketConnection.invoke('SubscribeContractQuotes', contractId);
    await this.marketConnection.invoke('SubscribeContractTrades', contractId);
    this.subscribedContracts.add(contractId);
  }

  async subscribeDom(contractId: string): Promise<void> {
    if (!this.marketConnection || this.marketConnection.state !== signalR.HubConnectionState.Connected) {
      throw new Error('Market hub not connected.');
    }
    await this.marketConnection.invoke('SubscribeContractMarketDepth', contractId);
  }

  async unsubscribeContract(contractId: string): Promise<void> {
    if (!this.marketConnection) return;
    await this.marketConnection.invoke('UnsubscribeContractQuotes', contractId);
    await this.marketConnection.invoke('UnsubscribeContractTrades', contractId);
    await this.marketConnection.invoke('UnsubscribeContractMarketDepth', contractId);
    this.subscribedContracts.delete(contractId);
  }

  // ─── Buffer & Drain ───────────────────────────────────────────────────────

  private buffer(event: string, data: unknown): void {
    this.eventBuffer.push({
      timestamp: new Date().toISOString(),
      event,
      data,
    });
    if (this.eventBuffer.length > this.maxBufferSize) {
      this.eventBuffer.shift(); // drop oldest
    }
  }

  drainEvents(filter?: string, limit: number = 50): StreamEvent[] {
    const events = filter
      ? this.eventBuffer.filter((e) => e.event === filter)
      : this.eventBuffer;
    const result = events.slice(-limit);
    this.eventBuffer = [];
    return result;
  }

  peekEvents(filter?: string, limit: number = 20): StreamEvent[] {
    const events = filter
      ? this.eventBuffer.filter((e) => e.event === filter)
      : this.eventBuffer;
    return events.slice(-limit);
  }

  getStatus(): {
    userHub: string;
    marketHub: string;
    subscribedAccounts: number[];
    subscribedContracts: string[];
    bufferedEvents: number;
  } {
    return {
      userHub: this.userConnection?.state ?? 'Disconnected',
      marketHub: this.marketConnection?.state ?? 'Disconnected',
      subscribedAccounts: Array.from(this.subscribedAccounts),
      subscribedContracts: Array.from(this.subscribedContracts),
      bufferedEvents: this.eventBuffer.length,
    };
  }

  // ─── Disconnect ───────────────────────────────────────────────────────────

  async disconnect(): Promise<void> {
    if (this.userConnection) {
      await this.userConnection.stop();
      this.userConnection = null;
    }
    if (this.marketConnection) {
      await this.marketConnection.stop();
      this.marketConnection = null;
    }
    this.subscribedAccounts.clear();
    this.subscribedContracts.clear();
  }
}

// Singleton realtime manager
export const realtimeManager = new RealtimeManager();
