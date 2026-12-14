import type { LockReason, ProfileEntry } from '../data/profiles';
import type { StoredSession } from './session';

// The single access decision for a local profile (A31, A35, A36, A37; M3B_PLAN §2.4).
//
// It reads ONLY the registry entry, the stored session's identity and the recovery marker. It never reads a
// feature flag, the configuration or the SDK's state, so removing the configuration, turning a flag off or a
// stale SDK session can never unlock anything (B10, B18). A lock is an access lock, not encryption (D6).

export type Closed =
  | { open: false; reason: LockReason } // durable local lock (sign-out, revocation, recovery)
  | { open: false; reason: 'recovery_pending' } // an unfinished password recovery on this device
  | { open: false; reason: 'signed_out' } // bound, but no stored session
  | { open: false; reason: 'other_account' } // bound to another account than the stored session's
  | { open: false; reason: 'not_authorized' }; // no recorded authorization for the bound account
export type Access = { open: true } | Closed;

export function decideAccess(entry: ProfileEntry, session: StoredSession | null, recoveryPending: boolean): Access {
  if (recoveryPending) return { open: false, reason: 'recovery_pending' };
  if (entry.bindingState === 'unbound') return { open: true };
  // Another account signed in is reported first (the clearest next step); it is closed either way.
  if (session && session.userId !== entry.boundUserId) return { open: false, reason: 'other_account' };
  if (entry.lock) return { open: false, reason: entry.lock.reason };
  if (!session) return { open: false, reason: 'signed_out' };
  const a = entry.authorization;
  if (!a || a.userId !== entry.boundUserId || a.status !== 'authorized') return { open: false, reason: 'not_authorized' };
  return { open: true };
}

/** Plain-language explanation of why a profile is closed (no tokens, no internal codes). */
export function closedMessage(c: Closed, entry: ProfileEntry): string {
  const who = entry.boundEmail ?? 'an account';
  switch (c.reason) {
    case 'recovery_pending':
      return 'A password reset is in progress on this device. Finish it or cancel it first.';
    case 'other_account':
      return `This profile is linked to ${who}. Another account is signed in on this device.`;
    case 'revoked':
      return `This profile is linked to ${who}. That account's session was ended, so this profile is locked. Sign in to open it.`;
    case 'not_authorized':
      return `This profile is linked to ${who}, which is not currently allowed to use SOLO Virtus sync. It stays locked.`;
    case 'recovery':
      return `This profile is linked to ${who}. A password reset was started; sign in with the new password to open it.`;
    case 'signed_out':
    case 'signed_out_everywhere':
      return `This profile is linked to ${who}. Sign in to open it.`;
  }
}
