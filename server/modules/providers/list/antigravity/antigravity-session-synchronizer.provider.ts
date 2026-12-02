import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';

/** App-created rows are authoritative; agy's native history format is not a stable public API. */
export class AntigravitySessionSynchronizer implements IProviderSessionSynchronizer {
  async synchronize(): Promise<number> { return 0; }
  async synchronizeFile(): Promise<string | null> { return null; }
}
