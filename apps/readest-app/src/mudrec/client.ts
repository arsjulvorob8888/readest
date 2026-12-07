import { DIARY_RATE_LIMIT_LABEL, RELAY_DOWN_MESSAGE } from './messages';
import { imageForWire } from './payload';
import {
  DIARY_SAVE_UPDATE_RELAY,
  MENTOR_RELAY_DOWN_LABEL,
  diaryErrorText,
  diaryFieldFrom,
} from './relayResult';
import { isRetryableStatus, MudrecRelayError, relayEndpoint } from './relayUrl';
import type { AnswerDiary, MudrecAnswer, MudrecCommandRequest, MudrecStatus } from './types';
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

const readJson = async (response: RelayResponse): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return null;
  }
};

const bodyText = (body: unknown, key: string): string | undefined => {
  if (!body || typeof body !== 'object') return undefined;
  const value = (body as { [name: string]: unknown })[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
};

export const postCommand = async (
  baseUrl: string,
  request: MudrecCommandRequest,
  fetchImpl: RelayFetch = fetch as unknown as RelayFetch,
): Promise<unknown> => {
  const headers = { ...JSON_HEADERS };
  assertNoSecretHeaders(headers);
  let response: RelayResponse;
  try {
    const wire = request.image?.thumb
      ? { ...request, image: imageForWire(request.image) }
      : request;
    response = await fetchImpl(relayEndpoint(baseUrl, '/command'), {
      method: 'POST',
      headers,
      body: JSON.stringify(wire),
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
  return readJson(response);
};

export const fetchStatus = async (
  baseUrl: string,
  requestId: string,
  fetchImpl: RelayFetch = fetch as unknown as RelayFetch,
): Promise<unknown> => {
  const headers = { accept: 'application/json' };
  assertNoSecretHeaders(headers);
  let response: RelayResponse;
  try {
    response = await fetchImpl(relayEndpoint(baseUrl, '/status', { id: requestId }), {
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
  return readJson(response);
};

export interface DiarySaveResult {
  state: AnswerDiary['state'];
  message?: string;
  /** Слишком часто. Карточка остаётся в очереди, повтор через пару секунд. */
  retrySoon?: boolean;
}

export interface DiarySaveOverride {
  quote?: string;
  thought?: string;
  answer?: string;
}

export interface DiarySaveOptions {
  /** Новая запись, даже если эта карточка уже лежит в дневнике. */
  force?: boolean;
  /** Текущие поля карточки вместо тех, что реле запомнило. */
  override?: DiarySaveOverride;
}

/** POST /diary/save. Без force повтор идемпотентен. 404 — старое реле. */
export const postDiarySave = async (
  baseUrl: string,
  requestId: string,
  fetchImpl: RelayFetch = fetch as unknown as RelayFetch,
  options?: DiarySaveOptions,
): Promise<DiarySaveResult> => {
  const headers = { ...JSON_HEADERS };
  assertNoSecretHeaders(headers);
  const payload: {
    request_id: string;
    force?: true;
    override?: DiarySaveOverride;
  } = { request_id: requestId };
  if (options?.force) payload.force = true;
  if (options?.override && Object.keys(options.override).length > 0) {
    payload.override = options.override;
  }
  let response: RelayResponse;
  try {
    response = await fetchImpl(relayEndpoint(baseUrl, '/diary/save'), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
  } catch {
    return { state: 'error', message: MENTOR_RELAY_DOWN_LABEL };
  }
  if (response.status === 404) return { state: 'error', message: DIARY_SAVE_UPDATE_RELAY };
  const body = await readJson(response);
  const message = bodyText(body, 'message');
  const diaryError = bodyText(body, 'diary_error');
  if (response.status === 429 || diaryError === 'rate_limited') {
    return {
      state: 'queued',
      message: message || DIARY_RATE_LIMIT_LABEL,
      retrySoon: true,
    };
  }
  const explained = message ?? diaryErrorText(diaryError);
  if (!response.ok) return { state: 'error', message: explained ?? MENTOR_RELAY_DOWN_LABEL };
  const diary =
    body && typeof body === 'object'
      ? diaryFieldFrom((body as { diary?: unknown }).diary)
      : undefined;
  if (diary === 'written') return { state: 'written' };
  if (diary === 'queued') return { state: 'queued', ...(message ? { message } : {}) };
  if (diary === 'error' || bodyText(body, 'diary_error')) {
    return { state: 'error', ...(explained ? { message: explained } : {}) };
  }
  return {
    state: 'error',
    ...(explained ? { message: explained } : { message: DIARY_SAVE_UPDATE_RELAY }),
  };
};

const isStatus = (value: unknown): value is MudrecStatus =>
  typeof value === 'string' && (MUDREC_STATUSES as readonly string[]).includes(value);

/**
 * Сырые русские подписи релея и старые формулировки.
 * Неизвестная подпись остаётся error.
 */
const LEGACY_STATUS: Record<string, MudrecStatus> = {
  'жду ответ': 'pending',
  'ждёт ответа': 'pending',
  ответ: 'answered',
  'ответ получен': 'answered',
  'записано в дневник': 'diary',
  ошибка: 'error',
};

const pick = (value: object, key: string): unknown => (value as { [key: string]: unknown })[key];

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

const normalizeStatus = (value: unknown): MudrecStatus | null => {
  if (typeof value !== 'string' || value.length === 0) return null;
  if (isStatus(value)) return value;
  return LEGACY_STATUS[value] ?? 'error';
};

/** Поле status в теле релея. Ответ есть только если подпись уже «ответ» и текст непустой. */
export const readRelayAnswer = (
  body: unknown,
): { status: MudrecStatus; answer?: string } | null => {
  if (!body || typeof body !== 'object') return null;
  const status = normalizeStatus(pick(body, 'status'));
  if (!status) return null;
  const answer = text(pick(body, 'answer'));
  return answer ? { status, answer } : { status };
};

const parseAnswer = (value: unknown): MudrecAnswer | null => {
  if (!value || typeof value !== 'object') return null;
  const requestId = pick(value, 'request_id');
  const status = normalizeStatus(pick(value, 'status'));
  if (typeof requestId !== 'string' || requestId.length === 0 || !status) return null;
  const answer = text(pick(value, 'answer'));
  const error = text(pick(value, 'error'));
  const diary = diaryFieldFrom(pick(value, 'diary'));
  const diaryMessage =
    diary === 'error' || diary === 'queued' ? text(pick(value, 'message')) : undefined;
  const diaryFields = {
    ...(diary ? { diary } : {}),
    ...(diaryMessage ? { diaryMessage } : {}),
  };
  if (status === 'error') {
    const message = error ?? answer;
    return message
      ? { request_id: requestId, status, error: message, ...diaryFields }
      : { request_id: requestId, status, ...diaryFields };
  }
  return answer
    ? { request_id: requestId, status, answer, ...diaryFields }
    : { request_id: requestId, status, ...diaryFields };
};

const answerList = (body: unknown): unknown[] => {
  if (!body || typeof body !== 'object') return [];
  const answers = pick(body, 'answers');
  if (Array.isArray(answers)) return answers;
  const items = pick(body, 'items');
  if (Array.isArray(items)) return items;
  return [];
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
  return answerList(await response.json()).flatMap((item) => {
    const answer = parseAnswer(item);
    return answer ? [answer] : [];
  });
};
