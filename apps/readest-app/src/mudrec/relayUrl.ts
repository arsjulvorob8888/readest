import { RELAY_URL_PROTOCOL_MESSAGE, RELAY_URL_TOKEN_MESSAGE } from './messages';

export class MudrecRelayError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, status: number, retryable: boolean) {
    super(message);
    this.name = 'MudrecRelayError';
    this.status = status;
    this.retryable = retryable;
  }
}

/** Базовый адрес без секретов: схема http(s), без userinfo, без query и hash. */
export const normalizeRelayUrl = (input: string): string => {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new MudrecRelayError(RELAY_URL_PROTOCOL_MESSAGE, 0, false);
  }
  if (url.username || url.password) {
    throw new MudrecRelayError(RELAY_URL_TOKEN_MESSAGE, 0, false);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MudrecRelayError(RELAY_URL_PROTOCOL_MESSAGE, 0, false);
  }
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/$/, '');
};

export const relayEndpoint = (
  base: string,
  path: '/command' | '/answers' | '/status' | '/diary/save',
  query?: Record<string, string>,
): string => {
  const url = new URL(normalizeRelayUrl(base));
  const prefix = url.pathname.replace(/\/$/, '');
  url.pathname = `${prefix}${path}`;
  if (query) {
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  }
  return url.toString();
};

export const isRetryableStatus = (status: number): boolean =>
  status === 0 || status === 408 || status === 429 || status >= 500;
