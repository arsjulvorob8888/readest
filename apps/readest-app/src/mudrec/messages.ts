export const DEFAULT_RELAY_URL = 'http://127.0.0.1:8765';

export const RELAY_DOWN_MESSAGE =
  'Реле недоступно. Запрос сохранён в очереди и будет отправлен повторно.';

export const RELAY_URL_TOKEN_MESSAGE = 'В адресе реле не должно быть логина или токена.';

export const RELAY_URL_PROTOCOL_MESSAGE = 'Адрес реле должен начинаться с http:// или https://.';

export const STATUS_LABEL = {
  pending: 'жду ответ…',
  answered: 'ответ',
  diary: 'записано в дневник',
  error: 'ошибка',
} as const;

export const HISTORY_LIMIT = 200;

export const POLL_INTERVAL_MS = 4000;

/** Сколько ждать ответ, прежде чем карточка перестанет молча висеть на «жду ответ…». */
export const ANSWER_WAIT_LIMIT_MS = 5 * 60 * 1000;

/** После mentor=sent без текста ответа. */
export const MENTOR_SLOW_AFTER_MS = 10 * 60 * 1000;

/** Опрос GET /status, пока карточка в queued_offline. */
export const MENTOR_STATUS_POLL_MS = 30 * 1000;

/** POST /command не должен висеть молча, если реле не отвечает. */
export const RELAY_POST_TIMEOUT_MS = 30 * 1000;

export const ANSWER_LATE_MESSAGE = 'Ответа нет больше 5 минут';

export const RELAY_UNREACHABLE_MESSAGE = 'Нет связи с реле — проверьте, запущено ли оно';
