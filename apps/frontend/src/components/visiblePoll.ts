// Schedule after completion, never on a fixed interval. Hidden tabs have no timer.
export function visiblePoll(read: (signal: AbortSignal) => Promise<void>, delay: () => number, immediate = false) {
  let timer: number | undefined;
  let pending: AbortController | undefined;
  let disposed = false;

  function schedule() {
    if (!disposed && !document.hidden) timer = window.setTimeout(refresh, delay());
  }

  async function refresh() {
    if (disposed || document.hidden || pending) return;
    window.clearTimeout(timer);
    pending = new AbortController();
    try {
      await read(pending.signal);
    } catch {
      // Keep the last good snapshot on transient failures.
    } finally {
      pending = undefined;
      schedule();
    }
  }

  function visibilityChanged() {
    window.clearTimeout(timer);
    if (document.hidden) pending?.abort();
    else void refresh();
  }

  document.addEventListener('visibilitychange', visibilityChanged);
  if (immediate) void refresh();
  else schedule();
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    pending?.abort();
    document.removeEventListener('visibilitychange', visibilityChanged);
  };
}
