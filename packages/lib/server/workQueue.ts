type Limits = { active: number; waiting: number; deadlineMs: number };

/**
 * Limits native work that uses much memory or occupies a thread. The returned function answers null when the queue is full or the deadline
 * passes. Native work cannot be cancelled, so a running job keeps its slot until it really settles, even after the
 * caller has stopped waiting.
 */
export function createWorkQueue(limits: Limits): <T>(job: () => Promise<T>) => Promise<T | null> {
  let active = 0;
  const waiting: { start: () => void; expiresAt: number }[] = [];

  function startNext(): void {
    while (active < limits.active) {
      const next = waiting.shift();
      if (!next) return;
      // A slot can free up after a waiter's deadline but before its timer has run.
      if (performance.now() >= next.expiresAt) continue;
      active++;
      next.start();
    }
  }

  return (job) => {
    if (active >= limits.active && waiting.length >= limits.waiting) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const start = () => {
        // The async wrapper turns a synchronous throw into a rejection, so the slot is always freed.
        (async () => job())()
          .then(resolve, reject)
          .finally(() => {
            clearTimeout(timer);
            active--;
            startNext();
          });
      };
      const timer = setTimeout(() => {
        const position = waiting.findIndex((waiter) => waiter.start === start);
        if (position !== -1) waiting.splice(position, 1);
        resolve(null);
      }, limits.deadlineMs);
      waiting.push({ start, expiresAt: performance.now() + limits.deadlineMs });
      startNext();
    });
  };
}
