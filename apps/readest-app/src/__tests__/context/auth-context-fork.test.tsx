// @vitest-environment happy-dom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { refreshSession, onAuthStateChange } = vi.hoisted(() => ({
  refreshSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
  onAuthStateChange: vi.fn(() => ({
    data: { subscription: { unsubscribe: vi.fn() } },
  })),
}));

vi.mock('@/utils/supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange,
      refreshSession,
      signOut: vi.fn().mockResolvedValue({ error: null }),
    },
  },
}));

vi.mock('posthog-js', () => ({ default: { identify: vi.fn() } }));

import { AuthProvider } from '@/context/AuthContext';

describe('AuthProvider on the Readrok fork', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_FORK_BUILD', '1');
    refreshSession.mockClear();
    onAuthStateChange.mockClear();
    localStorage.setItem('token', 'access-token');
    localStorage.setItem('refresh_token', 'refresh-token');
    localStorage.setItem('user', JSON.stringify({ id: 'reader' }));
    localStorage.setItem('sb-readest-auth-token', '{"access_token":"access-token"}');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    localStorage.clear();
  });

  it('does not refresh a stored session and deletes it locally', async () => {
    render(
      <AuthProvider>
        <div />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(localStorage.getItem('token')).toBeNull();
      expect(localStorage.getItem('refresh_token')).toBeNull();
      expect(localStorage.getItem('user')).toBeNull();
      expect(localStorage.getItem('sb-readest-auth-token')).toBeNull();
    });
    expect(refreshSession).not.toHaveBeenCalled();
    expect(onAuthStateChange).not.toHaveBeenCalled();
  });
});
