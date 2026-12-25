import type { RuntimeEvent } from './agent-runtime';

type Output = Extract<RuntimeEvent, { type: 'text' | 'thinking' | 'tool' }>;

/** Keep stream writes off the per-token SQLite path; lifecycle events are ordering barriers. */
export class RuntimeOutput {
  private pending = new Map<string, Output>();
  private timer?: NodeJS.Timeout;

  constructor(private dispatch: (event: RuntimeEvent) => void) {}

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const event of pending) this.dispatch(event);
  }

  emit(event: RuntimeEvent) {
    if (event.type === 'text' || ((event.type === 'thinking' || event.type === 'tool') && event.append)) {
      const key = event.type + ':' + event.itemId;
      const previous = this.pending.get(key);
      if (event.type === 'text' && previous?.type === 'text') previous.delta += event.delta;
      else if (event.type !== 'text' && previous && previous.type !== 'text')
        previous.detail = (previous.detail + event.detail).slice(-24000);
      else this.pending.set(key, event);
      this.timer ??= setTimeout(() => this.flush(), 100);
      return;
    }
    this.flush();
    this.dispatch(event);
  }
}
