/** Merges every key and button that jumps into one held-or-not state for the game. */

export const MOUSE_LEFT = 'MouseLeft';

type KeyPress = Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>;

/** The letter printed on the key, or its place on a US keyboard for other alphabets. */
export function letterOf(event: Pick<KeyboardEvent, 'code' | 'key'>): string {
  return (/^[a-z]$/i.test(event.key) ? event.key : event.code.replace(/^Key/, '')).toLowerCase();
}

/** Space, the up arrow or W. Ctrl+W and the like belong to the browser. */
export function isJumpKey(event: KeyPress): boolean {
  if (event.code === 'Space' || event.code === 'ArrowUp') return true;
  return letterOf(event) === 'w' && !event.ctrlKey && !event.metaKey && !event.altKey;
}

export class JumpInput {
  /** What is held down: the `code` of each key, and MOUSE_LEFT. */
  private readonly held = new Set<string>();
  private readonly onChange: (held: boolean) => void;

  /** `onChange` hears of the first source going down and of the last one coming up. */
  constructor(onChange: (held: boolean) => void) {
    this.onChange = onChange;
  }

  press(source: string): void {
    this.held.add(source);
    if (this.held.size === 1) this.onChange(true);
  }

  /** Does nothing for a source that isn't held. */
  release(source: string): void {
    if (this.held.delete(source) && this.held.size === 0) this.onChange(false);
  }

  /** Lets go of everything. What is still down has to be pressed again to count. */
  clear(): void {
    this.held.clear();
    this.onChange(false);
  }

  /** Listens for everything that ends a press, including leaving the page, which hides the key-up. */
  listenForReleases(page: EventTarget, doc: EventTarget): void {
    page.addEventListener('keyup', (event) => this.release((event as KeyboardEvent).code));
    // Not pointerup, which only comes once every mouse button is up.
    page.addEventListener('mouseup', (event) => {
      if ((event as MouseEvent).button === 0) this.release(MOUSE_LEFT);
    });
    page.addEventListener('pointercancel', () => this.release(MOUSE_LEFT));
    page.addEventListener('blur', () => this.clear());
    doc.addEventListener('visibilitychange', () => this.clear());
  }
}
