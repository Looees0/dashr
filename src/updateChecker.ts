/** Notices when a newer build has been deployed than the one this page is running. */

const CHECK_INTERVAL_MS = 60_000;
/** A request that hangs must not hold up all later checks. */
const REQUEST_TIMEOUT_MS = 10_000;

export class UpdateChecker {
  private readonly current: string;
  private readonly fetchVersion: () => Promise<unknown>;
  private readonly onUpdate: () => void;
  private checking = false;
  private found = false;

  /** `fetchVersion` gets the contents of version.json; `onUpdate` is called at most once. */
  constructor(current: string, fetchVersion: () => Promise<unknown>, onUpdate: () => void) {
    this.current = current;
    this.fetchVersion = fetchVersion;
    this.onUpdate = onUpdate;
  }

  /** Never rejects: being offline, or halfway through a deployment, is not news. */
  async check(): Promise<void> {
    // Returning to the tab fires both focus and visibilitychange.
    if (this.checking || this.found) return;
    this.checking = true;
    try {
      const version = versionIn(await this.fetchVersion());
      this.found = version !== null && version !== this.current;
    } catch {
      // The next check may do better.
    } finally {
      this.checking = false;
    }
    if (this.found) this.onUpdate();
  }
}

/** Checks `url` every minute, and whenever the player comes back to the page. */
export function watchForUpdates(url: string, current: string, onUpdate: () => void): void {
  const checker = new UpdateChecker(current, () => fetchJson(url), onUpdate);
  const check = () => void checker.check();
  setInterval(check, CHECK_INTERVAL_MS);
  addEventListener('focus', check);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) check();
  });
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}

function versionIn(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || !('version' in body)) return null;
  return typeof body.version === 'string' && body.version !== '' ? body.version : null;
}
