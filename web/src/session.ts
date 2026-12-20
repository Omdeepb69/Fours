import { useSyncExternalStore } from "react";

export type Session = { token: string; handle: string };

const KEY = "fours.session";
const listeners = new Set<() => void>();
let current = read();

function read(): Session | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function getSession() {
  return current;
}

export function setSession(next: Session | null) {
  current = next;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    listeners.forEach((notify) => notify());
    return;
  }
  listeners.forEach((notify) => notify());
}

window.addEventListener("storage", (event) => {
  if (event.key !== KEY) return;
  current = read();
  listeners.forEach((notify) => notify());
});

export function useSession() {
  return useSyncExternalStore((notify) => {
    listeners.add(notify);
    return () => listeners.delete(notify);
  }, getSession);
}
