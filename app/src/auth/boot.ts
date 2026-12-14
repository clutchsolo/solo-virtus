import { readDeviceState } from '../data/profiles';
import { repairSyncGenerations } from '../sync/context';
import { browserDeps } from './deps';
import { hasCapturedRecovery } from './recoveryUrl';
import { checkAuthorization, finishInterruptedSignOut } from './service';

// Startup account work, loaded after the first render and only when sign-in is configured (M3B_PLAN §2.2, §2.7).
// - An unfinished password reset sends the user back to "Set a new password" (A37).
// - A sign-out interrupted by closing the browser is finished (F20).
// - Sync generations of locked profiles are raised again (M3C_PLAN §8.4).
// - Authorization is rechecked on online startup and on every reconnection (A36). The check loads the SDK only
//   when a profile on this device is linked to the stored session's account.

let started = false;

export async function startAccountChecks() {
  if (started) return;
  started = true;
  const deps = browserDeps();
  // A browser closed between a lock and its sync-generation raise: raise it now, before anything can sync (C21b).
  await repairSyncGenerations(deps.registry).catch(() => undefined);
  try {
    if (hasCapturedRecovery() || (await readDeviceState(deps.registry)).has('recovery')) {
      if (window.location.hash !== '#/account/recover') window.location.hash = '#/account/recover';
      return;
    }
  } catch {
    /* registry unreadable: reported by the data screens */
  }
  // A sign-out interrupted by closing the browser left its session stored: finish it first (F20).
  await finishInterruptedSignOut(deps).catch(() => undefined);
  const check = () => void checkAuthorization(deps).catch(() => undefined);
  check();
  window.addEventListener('online', check);
}
