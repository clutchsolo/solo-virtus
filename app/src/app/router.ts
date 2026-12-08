import { useSyncExternalStore } from 'react';

// Minimal hash router: GitHub Pages has no server rewrites, so routes live after '#'.
// Eight static routes don't need a routing library (no extra dependency).

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
};

export const currentPath = (): string => {
  const path = window.location.hash.replace(/^#/, '');
  return path.startsWith('/') ? path : '/';
};

export const useHashPath = (): string => useSyncExternalStore(subscribe, currentPath, () => '/');

export const href = (path: string): string => `#${path}`;
