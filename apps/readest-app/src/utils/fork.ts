/**
 * Readrok is this repository's fork of Readest. Official cloud, telemetry,
 * crash reporting, and the updater stay off when `NEXT_PUBLIC_FORK_BUILD=1`.
 * The Tauri build sets that flag (`.env.tauri` and `next.config.mjs`). Unit
 * tests leave it unset, so they keep exercising the upstream paths.
 */
export const isReadrokFork = (): boolean => process.env['NEXT_PUBLIC_FORK_BUILD'] === '1';

/**
 * A previous Readest sign-in leaves `keepLogin` on disk. The fork has no
 * cloud session, so sending that user to /auth makes the auth page bounce
 * straight back to the library, which sends them again. Stay on the library.
 */
export const shouldResumeCloudLogin = (keepLogin: boolean, signedIn: boolean): boolean =>
  !isReadrokFork() && keepLogin && !signedIn;

/**
 * Loopback address with no listener. Fork builds point Readest API clients
 * here so a leftover call fails on this machine instead of reaching
 * web.readest.com / node.readest.com.
 */
export const FORK_BLOCKED_ORIGIN = 'http://127.0.0.1:9';

const STORED_SESSION_KEYS = ['token', 'refresh_token', 'user', 'sb-readest-auth-token'] as const;

/**
 * Drop a previous Readest Cloud login from local storage. Does not call
 * Supabase: `signOut()` without `scope: 'local'` would contact their auth
 * server. Safe to call when `localStorage` is missing (SSR, tests).
 */
export const discardStoredReadestSession = (): void => {
  if (typeof localStorage === 'undefined') return;
  for (const key of STORED_SESSION_KEYS) {
    localStorage.removeItem(key);
  }
  const extras: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) continue;
    if (key.startsWith('sb-') || key.toLowerCase().includes('supabase')) extras.push(key);
  }
  for (const key of extras) localStorage.removeItem(key);
};
