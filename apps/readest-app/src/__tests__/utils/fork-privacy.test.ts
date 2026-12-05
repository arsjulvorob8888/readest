// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  discardStoredReadestSession,
  FORK_BLOCKED_ORIGIN,
  isReadrokFork,
  shouldResumeCloudLogin,
} from '@/utils/fork';
import type { SystemSettings } from '@/types/settings';

afterEach(() => {
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe('Readrok fork privacy switch', () => {
  it('is off unless the build flag is set', () => {
    expect(isReadrokFork()).toBe(false);
    vi.stubEnv('NEXT_PUBLIC_FORK_BUILD', '1');
    expect(isReadrokFork()).toBe(true);
  });

  it('does not send a saved cloud login back to the sign-in page', () => {
    expect(shouldResumeCloudLogin(true, false)).toBe(true);
    vi.stubEnv('NEXT_PUBLIC_FORK_BUILD', '1');
    expect(shouldResumeCloudLogin(true, false)).toBe(false);
    expect(shouldResumeCloudLogin(true, true)).toBe(false);
  });

  it('drops a stored Readest login without calling the network', () => {
    localStorage.setItem('token', 'access');
    localStorage.setItem('refresh_token', 'refresh');
    localStorage.setItem('user', '{"id":"reader"}');
    localStorage.setItem('sb-readest-auth-token', '{"access_token":"access"}');
    localStorage.setItem('sb-readest-auth-token-code-verifier', 'verifier');
    localStorage.setItem('ui-language', 'ru');

    discardStoredReadestSession();

    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
    expect(localStorage.getItem('sb-readest-auth-token')).toBeNull();
    expect(localStorage.getItem('sb-readest-auth-token-code-verifier')).toBeNull();
    expect(localStorage.getItem('ui-language')).toBe('ru');
  });

  it('points API bases at a local dead end instead of Readest', async () => {
    vi.stubEnv('NEXT_PUBLIC_FORK_BUILD', '1');
    const { getAPIBaseUrl, getNodeAPIBaseUrl, getReadestVoiceAPIBaseUrl } = await import(
      '@/services/environment'
    );
    expect(getAPIBaseUrl().startsWith(FORK_BLOCKED_ORIGIN)).toBe(true);
    expect(getNodeAPIBaseUrl().startsWith(FORK_BLOCKED_ORIGIN)).toBe(true);
    expect(getReadestVoiceAPIBaseUrl().startsWith(FORK_BLOCKED_ORIGIN)).toBe(true);
    expect(getAPIBaseUrl()).not.toContain('readest.com');
  });

  it('treats Readest Cloud as off', async () => {
    vi.stubEnv('NEXT_PUBLIC_FORK_BUILD', '1');
    const { isReadestCloudEnabled } = await import('@/services/sync/cloudSyncProvider');
    expect(isReadestCloudEnabled(undefined)).toBe(false);
    expect(isReadestCloudEnabled({ readestCloud: { enabled: true } } as SystemSettings)).toBe(
      false,
    );
  });
});
