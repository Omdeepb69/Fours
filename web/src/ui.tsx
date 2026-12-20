import { useEffect, useRef, useState } from "react";
import { cachedPoster, loadPoster } from "./api";

export function usePoster(id: string, wanted = true) {
  const [url, setUrl] = useState(() => cachedPoster(id));
  useEffect(() => {
    if (!wanted || url) return;
    let live = true;
    loadPoster(id).then(
      (next) => live && setUrl(next),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [id, wanted, url]);
  return url;
}

export function Poster({ id }: { id: string }) {
  const frame = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(() => Boolean(cachedPoster(id)));
  const url = usePoster(id, near);

  useEffect(() => {
    if (near || !frame.current) return;
    const watcher = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setNear(true);
      },
      { rootMargin: "300px" },
    );
    watcher.observe(frame.current);
    return () => watcher.disconnect();
  }, [near]);

  return (
    <span ref={frame} className="poster">
      {url && <img src={url} alt="" />}
    </span>
  );
}

export function NoSignalScreen({ onRetry }: { onRetry: () => void }) {
  const retry = useRef(onRetry);
  retry.current = onRetry;

  useEffect(() => {
    document.documentElement.dataset.signal = "lost";
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") retry.current();
    }, 20_000);
    return () => {
      clearInterval(timer);
      delete document.documentElement.dataset.signal;
    };
  }, []);

  return (
    <section className="page no-signal">
      <h1>No signal</h1>
      <p>
        Fours runs on one laptop, and it isn’t answering. It may be asleep, offline, or out of data for the month. This
        page tries again every 20 seconds.
      </p>
      <button className="button" type="button" onClick={onRetry}>Try now</button>
    </section>
  );
}
