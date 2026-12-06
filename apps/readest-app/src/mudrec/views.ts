/** Виды полноэкранного «Мудреца». Готов только «Карточки», остальные — задел. */
export interface MudrecView {
  id: string;
  label: string;
  ready: boolean;
}

export const MUDREC_VIEWS: readonly MudrecView[] = [
  { id: 'cards', label: 'Карточки', ready: true },
  { id: 'synthesis', label: 'Синтез', ready: true },
  { id: 'by-book', label: 'По книгам', ready: false },
  { id: 'error-journal', label: 'Журнал ошибок мышления', ready: false },
  { id: 'practices', label: 'Практики на 7 дней', ready: false },
  { id: 'links', label: 'Связи между мыслями', ready: false },
];

export const readyMudrecViews = (): MudrecView[] => MUDREC_VIEWS.filter((view) => view.ready);
