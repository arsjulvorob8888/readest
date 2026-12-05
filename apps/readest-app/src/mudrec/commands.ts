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

export type MudrecCommandId = (typeof MUDREC_COMMANDS)[number]['id'];

export const MUDREC_COMMAND_LABELS = MUDREC_COMMANDS.map((command) => command.label);

export const commandById = (id: string) => MUDREC_COMMANDS.find((command) => command.id === id);

export const commandByLabel = (label: string) =>
  MUDREC_COMMANDS.find((command) => command.label === label);
