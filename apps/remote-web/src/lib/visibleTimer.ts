//! Keep elapsed time accurate without periodic work in hidden documents.
export function visibleTimer(page: EventTarget & { hidden: boolean }, tick: (seconds: number) => void) {
  const start = Date.now();
  const update = () => tick(Math.floor((Date.now() - start) / 1000));
  let timer: ReturnType<typeof setInterval> | undefined;
  const sync = () => {
    clearInterval(timer);
    if (!page.hidden) {
      if (Date.now() - start >= 1000) update();
      timer = setInterval(update, 1000);
    }
  };
  sync();
  page.addEventListener("visibilitychange", sync);
  return () => {
    clearInterval(timer);
    page.removeEventListener("visibilitychange", sync);
  };
}
