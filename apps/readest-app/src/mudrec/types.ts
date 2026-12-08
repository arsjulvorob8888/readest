import type { MudrecCommandId } from './commands';

export interface MudrecBookRef {
  title: string;
  author: string;
}

export interface MudrecBookMeta {
  title?: string;
  authors?: string[];
  publisher?: string;
  published?: string;
  language?: string;
  subjects?: string[];
  description?: string;
  identifiers?: string[];
  series?: string;
  series_index?: string;
  translator?: string;
  format?: string;
  filename?: string;
  author_guess?: string;
  author_guess_reason?: 'empty' | 'matches_publisher';
}

export interface MudrecContextProgress {
  page?: number;
  total_pages?: number;
  percent?: number;
  /** Номер секции с единицы. */
  section?: number;
}

export interface MudrecRecentHighlight {
  quote: string;
  note?: string;
}

/** Добавляется к запросу. Старые поля запроса не меняются. */
export interface MudrecContext {
  before?: string;
  after?: string;
  full_quote?: string;
  chapter?: string;
  toc_path?: string[];
  section_heading?: string;
  book_meta?: MudrecBookMeta;
  progress?: MudrecContextProgress;
  recent_highlights?: MudrecRecentHighlight[];
}

export interface MudrecImage {
  mime: 'image/jpeg';
  data: string;
  width: number;
  height: number;
  kind: 'page' | 'figure' | 'region';
  alt?: string;
  /** Уменьшенная копия для карточки. В POST не уходит. */
  thumb?: string;
}

/** `page` и `percent` есть всегда: число, либо null, если позиция неизвестна. */
export interface MudrecLocation {
  cfi: string;
  chapter: string;
  page: number | null;
  percent: number | null;
}

/** Фрагмент взят из карточки ответа, а не со страницы книги. */
export interface MudrecAnswerOrigin {
  command: string;
  quote: string;
}

export type SynthesisMode = 'continue' | 'near' | 'far' | 'opposite';

/** Сторона пары внутри `synthesis`. Лишних ключей нет: реле отвечает 400. */
export interface SynthesisSideWire {
  request_id: string;
  quote?: string;
  thought?: string;
  book?: { title?: string; author?: string };
  location?: {
    cfi?: string;
    chapter?: string;
    page?: number | string;
    percent?: number | string;
  };
  answer?: string;
}

/**
 * Поле `synthesis` у команды «Синтез мыслей».
 * У «Продолжения» нет `b`. У «С темой» `b` равен null и есть `topic`.
 */
export interface SynthesisWire {
  mode: SynthesisMode;
  a: SynthesisSideWire;
  b?: SynthesisSideWire | null;
  own?: string;
  /** Только вместе с `b: null`. Свободная тема, до 200 знаков. */
  topic?: string;
}

export interface MudrecCommandRequest {
  request_id: string;
  command: string;
  quote: string;
  thought: string;
  tags: string[];
  book: MudrecBookRef;
  location: MudrecLocation;
  created_at: string;
  context?: MudrecContext;
  image?: MudrecImage;
  /**
   * Только запрос из карточки. Книжный запрос это поле не шлёт.
   * Реле, которое поле не знает, может его отбросить: пометка дублируется тегом.
   */
  source?: 'mentor-answer';
  /** Команда и цитата родительской карточки. */
  origin?: MudrecAnswerOrigin;
  /** Только команда «Синтез мыслей». Другие запросы поле не шлют. */
  synthesis?: SynthesisWire;
}

export type MudrecStatus = 'pending' | 'answered' | 'diary' | 'error';

export type DiaryWriteState = 'writing' | 'written' | 'queued' | 'error' | 'unreachable';

/** Честный итог команды «В дневник» по телу POST /command. */
export interface DiaryWrite {
  state: DiaryWriteState;
  /** Текст реле (`message`), под бейджем. */
  detail?: string;
  path?: string;
}

export type MentorState =
  | 'sent'
  | 'queued_offline'
  | 'auth_error'
  | 'answered'
  | 'relay_down'
  | 'error';

/** Поле `mentor` у команд, кроме «В дневник». Нет объекта — старое реле. */
export interface MentorTrack {
  state: MentorState;
  nextRetryAt?: string;
  message?: string;
  /** Когда реле впервые сказало sent. От него считаются 10 минут. */
  sentAt?: string;
  /** Последний GET /status, мс. */
  checkedAt?: number;
  /** Опрос /status не дошёл до реле. */
  relayDown?: boolean;
}

/** Поле `diary` у ответа и у GET /status. `none` — кнопку ещё не нажимали. */
export type AnswerDiaryField = 'none' | 'written' | 'queued' | 'error';

/** Запись ответа в дневник по кнопке. Нет объекта — кнопки ещё не было или реле сказало none. */
export interface AnswerDiary {
  state: Exclude<AnswerDiaryField, 'none'>;
  message?: string;
}

export interface MudrecAnswer {
  request_id: string;
  status: MudrecStatus;
  answer?: string;
  error?: string;
  diary?: AnswerDiaryField;
  diaryMessage?: string;
}

export interface MudrecEntry {
  request: MudrecCommandRequest;
  status: MudrecStatus;
  delivery: 'queued' | 'sent';
  answer?: string;
  error?: string;
  notice?: string;
  diaryWrite?: DiaryWrite;
  /** Только у команд, кроме «В дневник». Бейдж появляется после кнопки. */
  answerDiary?: AnswerDiary;
  mentor?: MentorTrack;
  /** Локальная правка цитаты, мысли или ответа. */
  edited?: boolean;
  /** Правка ещё не отправлялась в дневник после последней записи. */
  diaryStale?: boolean;
  /**
   * В POST /command книга не уходит: дневник без названия, автора и места.
   * Сама карточка книгу хранит. Поле локальное, в реле его нет.
   */
  diaryOmitsBook?: boolean;
  /** Реле ответило 2xx на POST /command. Этот request_id больше не отправляется. */
  accepted?: boolean;
  /** Сколько POST /command ушли без 2xx. */
  postAttempts?: number;
  /** Раньше этого времени, мс, повтор не делается. */
  postRetryAt?: number;
}

export interface MudrecSelectionInput {
  command: MudrecCommandId;
  quote: string;
  thought: string;
  tags: string[];
  book: MudrecBookRef;
  location: MudrecLocation;
  /**
   * false — дневник без названия, автора, главы, страницы и процента.
   * Карточка книгу всё равно хранит. Нет поля — книга указывается, как раньше.
   */
  citeBook?: boolean;
  context?: MudrecContext;
  image?: MudrecImage;
  /** Есть только у выделения внутри карточки ответа. */
  origin?: MudrecAnswerOrigin;
  /** Пара для команды «Синтез мыслей». Из неё собирается поле `synthesis`. */
  synthesis?: {
    mode: SynthesisMode;
    cardA: MudrecEntry;
    cardB: MudrecEntry | null;
    /** Только текст поля. Мысли карточек сюда не попадают. */
    own?: string;
    /** Вариант «С темой». Тогда в реле уходит `b: null`. */
    topic?: string;
  };
}

export const MUDREC_STATUSES: readonly MudrecStatus[] = ['pending', 'answered', 'diary', 'error'];
