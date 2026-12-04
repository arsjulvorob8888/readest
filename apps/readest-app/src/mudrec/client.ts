import { RELAY_DOWN_MESSAGE } from './messages';
import { isRetryableStatus, MudrecRelayError, relayEndpoint } from './relayUrl';
import type { MudrecAnswer, MudrecCommandRequest, MudrecStatus } from './types';
import { MUDREC_STATUSES } from './types';

export interface RelayResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

export type RelayFetch = (url: string, init?: RelayInit) => Promise<RelayResponse>;

export interface RelayInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

const JSON_HEADERS = { accept: 'application/json', 'content-type': 'application/json' };

const assertNoSecretHeaders = (headers: Record<string, string>) => {
  for (const name of Object.keys(headers)) {
    const lower = name.toLowerCase();
    if (lower === 'authorization' || lower.includes('api-key') || lower.includes('token')) {
      throw new Error('Читалка не отправляет ключи и токены');
    }
  }
};

const readErrorMessage = async (response: RelayResponse, fallback: string): Promise<string> => {
  try {
    const body = await response.json();
    if (
      body &&
      typeof body === 'object' &&
      'error' in body &&
      typeof (body as { error: unknown }).error === 'string'
    ) {
      return (body as { error: string }).error;
    }
  } catch {
    // Тело не JSON — остаётся запасная фраза.
  }
  return fallback;
};

export const postCommand = async (
  baseUrl: string,
  request: MudrecCommandRequest,
  fetchImpl: RelayFetch = fetch as unknown as RelayFetch,
): Promise<void> => {
  const headers = { ...JSON_HEADERS };
  assertNoSecretHeaders(headers);
  let response: RelayResponse;
  try {
    response = await fetchImpl(relayEndpoint(baseUrl, '/command'), {
      method: 'POST',
      headers,
      body: JSON.stringify(request),
    });
  } catch {
    throw new MudrecRelayError(RELAY_DOWN_MESSAGE, 0, true);
  }
  if (!response.ok) {
    const message = await readErrorMessage(
      response,
      response.status >= 500 || response.status === 0
        ? RELAY_DOWN_MESSAGE
        : `Реле отклонило запрос (${response.status}).`,
    );
    throw new MudrecRelayError(message, response.status, isRetryableStatus(response.status));
  }
};

const isStatus = (value: unknown): value is MudrecStatus =>
  typeof value === 'string' && (MUDREC_STATUSES as readonly string[]).includes(value);

const pick = (value: object, key: string): unknown => (value as { [key: string]: unknown })[key];

const parseAnswer = (value: unknown): MudrecAnswer | null => {
  if (!value || typeof value !== 'object') return null;
  const requestId = pick(value, 'request_id');
  const status = pick(value, 'status');
  if (typeof requestId !== 'string' || !isStatus(status)) return null;
  const answer = pick(value, 'answer');
  const error = pick(value, 'error');
  return {
    request_id: requestId,
    status,
    answer: typeof answer === 'string' ? answer : undefined,
    error: typeof error === 'string' ? error : undefined,
  };
};

export const fetchAnswers = async (
  baseUrl: string,
  since: string,
  fetchImpl: RelayFetch = fetch as unknown as RelayFetch,
): Promise<MudrecAnswer[]> => {
  const headers = { accept: 'application/json' };
  assertNoSecretHeaders(headers);
  let response: RelayResponse;
  try {
    response = await fetchImpl(relayEndpoint(baseUrl, '/answers', { since }), {
      method: 'GET',
      headers,
    });
  } catch {
    throw new MudrecRelayError(RELAY_DOWN_MESSAGE, 0, true);
  }
  if (!response.ok) {
    throw new MudrecRelayError(
      RELAY_DOWN_MESSAGE,
      response.status,
      isRetryableStatus(response.status),
    );
  }
  const body = await response.json();
  if (
    !body ||
    typeof body !== 'object' ||
    !Array.isArray((body as { answers?: unknown }).answers)
  ) {
    return [];
  }
  return (body as { answers: unknown[] }).answers.flatMap((item) => {
    const answer = parseAnswer(item);
    return answer ? [answer] : [];
  });
};
