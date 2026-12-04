'use client';

import React, { useEffect, useState } from 'react';

import { BoxedList, SettingsInput, SettingsRow } from '@/components/settings/primitives';
import { DEFAULT_RELAY_URL } from '../messages';
import { useMudrecStore } from '../store';

const MudrecSettingsPanel: React.FC<{
  onRegisterReset?: (resetFn: () => void) => void;
}> = ({ onRegisterReset }) => {
  const relayUrl = useMudrecStore((state) => state.relayUrl);
  const setRelayUrl = useMudrecStore((state) => state.setRelayUrl);
  const resetRelayUrl = useMudrecStore((state) => state.resetRelayUrl);
  const hydrate = useMudrecStore((state) => state.hydrate);
  const [draft, setDraft] = useState(relayUrl);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  useEffect(() => {
    setDraft(relayUrl);
  }, [relayUrl]);

  useEffect(() => {
    onRegisterReset?.(() => {
      resetRelayUrl();
      setDraft(DEFAULT_RELAY_URL);
      setError(null);
    });
  }, [onRegisterReset, resetRelayUrl]);

  const commit = () => {
    const result = setRelayUrl(draft);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setDraft(result.url);
    setError(null);
  };

  return (
    <div className='px-4 py-4' data-setting-id='settings.mudrec.relayUrl'>
      <BoxedList title='Мудрец' description='Локальное реле для команд по выделению'>
        <SettingsRow label='Адрес реле' description={error ?? 'Без ключей и токенов'}>
          <SettingsInput
            aria-label='Адрес реле'
            value={draft}
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commit();
              }
            }}
          />
        </SettingsRow>
      </BoxedList>
      <p className='text-base-content/70 mt-3 text-xs leading-relaxed'>
        Читалка отправляет цитату, мысль и место в книге на этот адрес и не хранит ключи. Если реле
        не отвечает, запрос остаётся в очереди на этом устройстве и отправляется снова.
      </p>
    </div>
  );
};

export default MudrecSettingsPanel;
