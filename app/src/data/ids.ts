import { v5 as uuidv5, v7 as uuidv7 } from 'uuid';

// Identifiers (M2_PROPOSAL §1.4). Records created in the app get time-ordered UUID v7. Imported identities
// get UUID v5 of a readable natural key in this fixed project namespace, so importing again yields the
// same ids. Never change this constant: every deterministic id depends on it.
export const SV_NAMESPACE = 'd7ea0e17-45a4-4c2c-b324-8fee1266d8ae';

export const newId = (): string => uuidv7();
export const stableId = (naturalKey: string): string => uuidv5(naturalKey, SV_NAMESPACE);

export const programId = (programKey: string) => stableId(`program:${programKey}`);
export const exerciseId = (programKey: string, exerciseKey: string) => stableId(`exercise:${programKey}:${exerciseKey}`);
export const programVersionId = (programKey: string, contentSha256: string) =>
  stableId(`program-version:${programKey}:${contentSha256}`);
