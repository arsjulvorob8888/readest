import type { RelayFetch, RelayResponse } from '@/mudrec/client';
import type { MudrecAnswer, MudrecCommandRequest } from '@/mudrec/types';

export interface MockRelay {
  fetch: RelayFetch;
  requests: MudrecCommandRequest[];
  answers: MudrecAnswer[];
  down: boolean;
  failStatus: number | null;
}

export const createMockRelay = (): MockRelay => {
  const relay: MockRelay = {
    requests: [],
    answers: [],
    down: false,
    failStatus: null,
    fetch: async (url, init) => {
      if (relay.down) throw new TypeError('Failed to fetch');
      const headers = init?.headers ?? {};
      for (const name of Object.keys(headers)) {
        const lower = name.toLowerCase();
        if (lower === 'authorization' || lower.includes('token') || lower.includes('api-key')) {
          throw new Error(`unexpected secret header ${name}`);
        }
      }
      if (relay.failStatus) {
        const status = relay.failStatus;
        const response: RelayResponse = {
          ok: false,
          status,
          json: async () => ({ error: `status ${status}` }),
        };
        return response;
      }
      const parsed = new URL(url);
      if (init?.method === 'POST' && parsed.pathname.endsWith('/command')) {
        const request = JSON.parse(init.body ?? '{}') as MudrecCommandRequest;
        relay.requests.push(request);
        return {
          ok: true,
          status: 202,
          json: async () => ({ request_id: request.request_id, status: 'pending' }),
        };
      }
      if ((init?.method ?? 'GET') === 'GET' && parsed.pathname.endsWith('/answers')) {
        const since = parsed.searchParams.get('since') ?? '';
        const answers = relay.answers.filter((answer) => {
          const request = relay.requests.find((item) => item.request_id === answer.request_id);
          return !request || request.created_at >= since;
        });
        return { ok: true, status: 200, json: async () => ({ answers }) };
      }
      return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
    },
  };
  return relay;
};
