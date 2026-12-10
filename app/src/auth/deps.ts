import { discardClient, getClient } from './client';
import type { ClientLike, Deps } from './service';

// The real dependencies of the account flows in the browser. Tests pass their own (fake server, memory storage).
export function browserDeps(): Deps {
  return {
    client: () => getClient() as unknown as Promise<ClientLike>,
    discard: discardClient,
    storage: localStorage,
    registry: {},
    online: () => navigator.onLine,
    // The exact development redirect URL (allow-listed in the project): this page's origin and path, no query.
    redirectTo: () => `${location.origin}${location.pathname}`,
  };
}
