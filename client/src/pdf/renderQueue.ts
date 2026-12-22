/**
 * Pages are drawn two at a time, the ones being read first. All at once, on a phone, the page on screen would
 * wait for its neighbours.
 */
interface Job {
  /** Asked again each time a place is free, because the reader keeps scrolling. Lowest first. */
  priority: () => number;
  run: () => Promise<void>;
}

const AT_ONCE = 2;
const waiting = new Set<Job>();
let running = 0;
let asked = false;

function next() {
  asked = false;
  while (running < AT_ONCE && waiting.size) {
    let best: Job | null = null;
    let bestAt = Infinity;
    for (const job of waiting) {
      const at = job.priority();
      if (!best || at < bestAt) [best, bestAt] = [job, at];
    }
    waiting.delete(best!);
    running++;
    void best!
      .run()
      .catch(() => {
        /* cancelled, or a page pdf.js cannot draw */
      })
      .finally(() => {
        running--;
        next();
      });
  }
}

/** Runs `run` when its turn comes. Returns a function that takes it out of the queue if it has not started. */
export function whenFree(priority: () => number, run: () => Promise<void>): () => void {
  const job = { priority, run };
  waiting.add(job);
  // After this moment's other pages have joined, so the order is right from the first one.
  if (!asked) {
    asked = true;
    queueMicrotask(next);
  }
  return () => void waiting.delete(job);
}
