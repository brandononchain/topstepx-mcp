/**
 * TopStepX API Client
 * Handles authentication, token lifecycle, and all REST API calls
 * Base URL: https://api.topstepx.com/api
 */

const BASE_URL = process.env.TSX_API_URL || 'https://api.topstepx.com/api';

export interface AuthToken {
  token: string;
  expiresAt: number; // unix ms
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  errorCode: number;
  errorMessage: string | null;
  [key: string]: unknown;
}

export interface Account {
  id: number;
  name: string;
  balance: number;
  canTrade: boolean;
  isVisible: boolean;
  simulated: boolean;
}

export interface Bar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface Contract {
  id: string;
  name: string;
  description: string;
  tickSize: number;
  tickValue: number;
  activeContract: boolean;
}

export interface Order {
  id: number;
  accountId: number;
  contractId: string;
  symbolId: string;
  creationTimestamp: string;
  updateTimestamp: string;
  status: number;
  type: number;
  side: number;
  size: number;
  limitPrice: number | null;
  stopPrice: number | null;
  fillVolume: number;
  filledPrice: number | null;
  customTag: string | null;
}

export interface Position {
  id: number;
  accountId: number;
  contractId: string;
  creationTimestamp: string;
  type: number;
  size: number;
  averagePrice: number;
}

export interface Trade {
  id: number;
  accountId: number;
  contractId: string;
  creationTimestamp: string;
  price: number;
  profitAndLoss: number | null;
  fees: number;
  commissions: number;
  side: number;
  size: number;
  voided: boolean;
  orderId: number;
}

export interface BracketOrder {
  ticks: number;
  type: number;
}

export interface PlaceOrderParams {
  accountId: number;
  contractId: string;
  type: number;
  side: number;
  size: number;
  limitPrice?: number | null;
  stopPrice?: number | null;
  trailPrice?: number | null;
  customTag?: string | null;
  stopLossBracket?: BracketOrder | null;
  takeProfitBracket?: BracketOrder | null;
}

class TopStepXClient {
  private authToken: AuthToken | null = null;
  private username: string;
  private apiKey: string;

  constructor(username: string, apiKey: string) {
    this.username = username;
    this.apiKey = apiKey;
  }

  // ─── Auth ────────────────────────────────────────────────────────────────

  async authenticate(): Promise<string> {
    const res = await this.post<{ token: string }>('/Auth/loginKey', {
      userName: this.username,
      apiKey: this.apiKey,
    }, false);

    if (!res.success || !res.token) {
      throw new Error(`Authentication failed: ${res.errorMessage || 'Unknown error'}`);
    }

    this.authToken = {
      token: res.token,
      expiresAt: Date.now() + 23 * 60 * 60 * 1000, // 23h (24h minus buffer)
    };

    return res.token;
  }

  async validateSession(): Promise<boolean> {
    if (!this.authToken) return false;
    try {
      const res = await this.post<{ isValid: boolean }>('/Auth/validate', {});
      return res.success;
    } catch {
      return false;
    }
  }

  async ensureAuthenticated(): Promise<string> {
    if (!this.authToken || Date.now() >= this.authToken.expiresAt) {
      await this.authenticate();
    }
    return this.authToken!.token;
  }

  getToken(): string | null {
    return this.authToken?.token ?? null;
  }

  // ─── Accounts ────────────────────────────────────────────────────────────

  async searchAccounts(onlyActiveAccounts: boolean = true): Promise<Account[]> {
    const res = await this.post<{ accounts: Account[] }>('/Account/search', { onlyActiveAccounts });
    return res.accounts ?? [];
  }

  // ─── Market Data ─────────────────────────────────────────────────────────

  async searchContracts(searchText: string, live: boolean = false): Promise<Contract[]> {
    const res = await this.post<{ contracts: Contract[] }>('/Contract/search', { searchText, live });
    return res.contracts ?? [];
  }

  async searchContractById(contractId: string): Promise<Contract | null> {
    const res = await this.post<{ contract: Contract }>('/Contract/searchById', { contractId });
    return res.contract ?? null;
  }

  async listContracts(live: boolean = false): Promise<Contract[]> {
    const res = await this.post<{ contracts: Contract[] }>('/Contract/list', { live });
    return res.contracts ?? [];
  }

  async retrieveBars(params: {
    contractId: string;
    live: boolean;
    startTime: string;
    endTime: string;
    unit: number;
    unitNumber: number;
    limit: number;
    includePartialBar: boolean;
  }): Promise<Bar[]> {
    const res = await this.post<{ bars: Bar[] }>('/History/retrieveBars', params);
    return res.bars ?? [];
  }

  // ─── Orders ──────────────────────────────────────────────────────────────

  async placeOrder(params: PlaceOrderParams): Promise<{ orderId: number }> {
    const res = await this.post<{ orderId: number }>('/Order/place', params);
    if (!res.success) throw new Error(`Order failed: ${res.errorMessage}`);
    return { orderId: res.orderId };
  }

  async cancelOrder(orderId: number, accountId: number): Promise<void> {
    const res = await this.post('/Order/cancel', { orderId, accountId });
    if (!res.success) throw new Error(`Cancel failed: ${res.errorMessage}`);
  }

  async modifyOrder(params: {
    orderId: number;
    accountId: number;
    size?: number;
    limitPrice?: number | null;
    stopPrice?: number | null;
    trailPrice?: number | null;
  }): Promise<void> {
    const res = await this.post('/Order/modify', params);
    if (!res.success) throw new Error(`Modify failed: ${res.errorMessage}`);
  }

  async searchOrders(params: {
    accountId: number;
    startTimestamp?: string;
    endTimestamp?: string;
  }): Promise<Order[]> {
    const res = await this.post<{ orders: Order[] }>('/Order/search', params);
    return res.orders ?? [];
  }

  async searchOpenOrders(accountId: number): Promise<Order[]> {
    const res = await this.post<{ orders: Order[] }>('/Order/searchOpen', { accountId });
    return res.orders ?? [];
  }

  // ─── Positions ───────────────────────────────────────────────────────────

  async searchPositions(accountId: number): Promise<Position[]> {
    const res = await this.post<{ positions: Position[] }>('/Position/searchOpen', { accountId });
    return res.positions ?? [];
  }

  async closePosition(accountId: number, contractId: string): Promise<void> {
    const res = await this.post('/Position/closeContract', { accountId, contractId });
    if (!res.success) throw new Error(`Close position failed: ${res.errorMessage}`);
  }

  async partialClosePosition(accountId: number, contractId: string, size: number): Promise<void> {
    const res = await this.post('/Position/partialClose', { accountId, contractId, size });
    if (!res.success) throw new Error(`Partial close failed: ${res.errorMessage}`);
  }

  // ─── Trades ──────────────────────────────────────────────────────────────

  async searchTrades(params: {
    accountId: number;
    startTimestamp?: string;
    endTimestamp?: string;
  }): Promise<Trade[]> {
    const res = await this.post<{ trades: Trade[] }>('/Trade/search', params);
    return res.trades ?? [];
  }

  // ─── HTTP Core ───────────────────────────────────────────────────────────

  private async post<T extends object>(
    path: string,
    body: Record<string, unknown>,
    requiresAuth: boolean = true
  ): Promise<ApiResponse<T> & T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };

    if (requiresAuth) {
      const token = await this.ensureAuthenticated();
      headers['Authorization'] = `Bearer ${token}`;
    }

    const response = await fetch(`${BASE_URL}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!response.ok && response.status === 401) {
      // Force re-auth on 401
      this.authToken = null;
      if (requiresAuth) {
        await this.authenticate();
        headers['Authorization'] = `Bearer ${this.authToken!.token}`;
        const retry = await fetch(`${BASE_URL}${path}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        return retry.json() as Promise<ApiResponse<T> & T>;
      }
    }

    return response.json() as Promise<ApiResponse<T> & T>;
  }
}

// Singleton — loaded from env or set via tsx_authenticate tool
let _client: TopStepXClient | null = null;

export function getClient(): TopStepXClient {
  if (!_client) {
    const username = process.env.TSX_USERNAME;
    const apiKey = process.env.TSX_API_KEY;
    if (!username || !apiKey) {
      throw new Error(
        'TopStepX credentials not configured. Set TSX_USERNAME and TSX_API_KEY env vars, or call tsx_authenticate first.'
      );
    }
    _client = new TopStepXClient(username, apiKey);
  }
  return _client;
}

export function setClient(username: string, apiKey: string): TopStepXClient {
  _client = new TopStepXClient(username, apiKey);
  return _client;
}

export { TopStepXClient };
