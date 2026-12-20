import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

const listeners = new Set<() => void>();
let hash = location.hash;

window.addEventListener("hashchange", () => {
  if (location.hash === hash) return;
  hash = location.hash;
  listeners.forEach((notify) => notify());
});

export type Route = { page: "home" | "watch" | "upload" | "missing"; id: string; search: string };

function parse(value: string): Route {
  const [path = "", query = ""] = value.replace(/^#\/?/, "").split("?");
  const search = new URLSearchParams(query).get("q") ?? "";
  if (path === "") return { page: "home", id: "", search };
  if (path === "upload") return { page: "upload", id: "", search };
  const film = /^watch\/([A-Za-z0-9_-]{11})$/.exec(path);
  return film ? { page: "watch", id: film[1] ?? "", search } : { page: "missing", id: "", search };
}

export function useRoute() {
  return parse(
    useSyncExternalStore(
      (notify) => {
        listeners.add(notify);
        return () => listeners.delete(notify);
      },
      () => hash,
    ),
  );
}

export function go(next: string, replace = false) {
  hash = next;
  if (replace) history.replaceState(null, "", next);
  else history.pushState(null, "", next);
  listeners.forEach((notify) => notify());
}

export function openFilm(id: string, frame: HTMLElement | null) {
  const target = `#/watch/${id}`;
  if (!frame || !document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return go(target);
  frame.style.viewTransitionName = "film";
  document.startViewTransition(() => {
    frame.style.viewTransitionName = "";
    flushSync(() => go(target));
    window.scrollTo(0, 0);
  });
}

window.addEventListener("popstate", () => {
  hash = location.hash;
  listeners.forEach((notify) => notify());
});
