const WINDOW_MS = 1_050;
const STARTS_PER_WINDOW = 4;
const MAX_OPEN = 8;
const MAX_WAITING = 60;

export class IgdbQueue {
  private starts: number[] = [];
  private open = 0;
  private waiting: (() => void)[] = [];
  private timer?: NodeJS.Timeout;

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.waiting.length >= MAX_WAITING) {
      throw new Error('Too many IGDB requests are waiting');
    }
    await new Promise<void>((resolve) => {
      this.waiting.push(resolve);
      this.next();
    });
    try {
      return await work();
    } finally {
      this.open -= 1;
      this.next();
    }
  }

  private next() {
    while (this.waiting.length > 0 && this.open < MAX_OPEN) {
      const now = performance.now();
      this.starts = this.starts.filter((start) => now - start < WINDOW_MS);
      if (this.starts.length >= STARTS_PER_WINDOW) {
        this.timer ??= setTimeout(
          () => {
            this.timer = undefined;
            this.next();
          },
          this.starts[0] + WINDOW_MS - now,
        );
        return;
      }
      this.starts.push(now);
      this.open += 1;
      this.waiting.shift()!();
    }
  }
}
