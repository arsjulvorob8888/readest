'use client';

import { useMudrecSync } from '../useMudrecSync';

/** Держит опрос реле, пока открыта книга, даже если панель свёрнута. */
const MudrecSync: React.FC = () => {
  useMudrecSync();
  return null;
};

export default MudrecSync;
