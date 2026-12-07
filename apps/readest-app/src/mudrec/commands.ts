/** Команды наставника «Мудрец». В JSON уходит русская подпись — это и есть `command`. */
export const MUDREC_COMMANDS = [
  { id: 'diary', label: 'В дневник' },
  { id: 'deepen', label: 'Разобрать и углубиться' },
  { id: 'about_me', label: 'О, это про меня!' },
  { id: 'debate', label: 'Спор с автором' },
  { id: 'steelman', label: 'Стальной человек' },
  { id: 'error_journal', label: 'В журнал ошибок мышления' },
  { id: 'practice_7d', label: 'Практика на 7 дней' },
  { id: 'link_past', label: 'Связать с прошлой мыслью' },
  { id: 'explain_simple', label: 'Объяснить простыми словами' },
] as const;

/** Не в меню выделения: уходит только из вида «Синтез». */
export const SYNTHESIS_COMMAND = { id: 'synthesis', label: 'Синтез мыслей' } as const;

export type MudrecCommandId =
  | (typeof MUDREC_COMMANDS)[number]['id']
  | (typeof SYNTHESIS_COMMAND)['id'];

export const MUDREC_COMMAND_LABELS = MUDREC_COMMANDS.map((command) => command.label);

export const commandById = (id: string) =>
  MUDREC_COMMANDS.find((command) => command.id === id) ??
  (id === SYNTHESIS_COMMAND.id ? SYNTHESIS_COMMAND : undefined);

export const commandByLabel = (label: string) =>
  MUDREC_COMMANDS.find((command) => command.label === label) ??
  (label === SYNTHESIS_COMMAND.label ? SYNTHESIS_COMMAND : undefined);
