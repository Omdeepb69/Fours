import { getSession, setSession } from "./session";

export type Film = {
  id: string;
  title: string;
  owner: string;
  created_at: string;
  views: number;
  duration_s: number;
};

export type FilmDetail = {
  id: string;
  title: string;
  description: string;
  owner: string;
  status: "uploading" | "processing" | "ready" | "failed";
  created_at: string;
  duration_s: number | null;
  views: number;
  likes: number;
  error: string | null;
};

export type Comment = { id: number; author: string; body: string; created_at: string };
export type UploadPlan = { id: string; chunk_bytes: number; parts: number };

export const TUNNEL_HEADERS = { "ngrok-skip-browser-warning": "1" };

export class NoSignal extends Error {}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

let origin = "";

export async function loadConfig() {
  const response = await fetch("./config.json", { cache: "no-store" });
  const config = (await response.json()) as { api: string };
  origin = config.api.replace(/\/$/, "");
}

export const apiUrl = (path: string) => `${origin}/api${path}`;
export const streamUrl = (path: string) => `${origin}/stream/videos/${path}`;

export function authHeaders(): Record<string, string> {
  const session = getSession();
  return session ? { ...TUNNEL_HEADERS, Authorization: `Bearer ${session.token}` } : { ...TUNNEL_HEADERS };
}

export function errorFrom(status: number, body: string) {
  if (status === 401 && getSession()) {
    setSession(null);
    return new ApiError(401, "You were logged out. Log in again to continue.");
  }
  if (status === 429) return new ApiError(429, "Too many tries. Wait a minute, then try again.");
  if (status === 502 || status === 503 || status === 504) return new NoSignal();
  if (status === 507) return new ApiError(507, "The library is full, so it can’t take more films right now.");
  let detail: unknown;
  try {
    detail = (JSON.parse(body) as { detail?: unknown }).detail;
  } catch {
    detail = undefined;
  }
  if (typeof detail !== "string") return new ApiError(status, "That didn’t work. Check what you entered and try again.");
  return new ApiError(status, `${detail.charAt(0).toUpperCase()}${detail.slice(1)}.`);
}

const DROP_PAUSE_MS = 2500;

async function fetchThroughDrop(url: string, init: () => RequestInit, signal?: AbortSignal) {
  try {
    return await fetch(url, init());
  } catch (error) {
    if (signal?.aborted) throw error;
    await new Promise((wake) => setTimeout(wake, DROP_PAUSE_MS));
    signal?.throwIfAborted();
    return fetch(url, init());
  }
}

type Options = { method?: string; json?: unknown; signal?: AbortSignal; fresh?: boolean };

export async function call<T>(path: string, { method = "GET", json, signal, fresh }: Options = {}): Promise<T> {
  const init = (): RequestInit => {
    const timeout = AbortSignal.timeout(35_000);
    return {
      method,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      cache: fresh ? "no-store" : "default",
      headers: json === undefined ? authHeaders() : { ...authHeaders(), "Content-Type": "application/json" },
      body: json === undefined ? undefined : JSON.stringify(json),
    };
  };
  let response: Response;
  try {
    response = await (method === "GET" ? fetchThroughDrop(apiUrl(path), init, signal) : fetch(apiUrl(path), init()));
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new NoSignal();
  }
  if (!response.ok) throw errorFrom(response.status, await response.text());
  return (response.status === 204 ? undefined : await response.json()) as T;
}

const posters = new Map<string, Promise<string>>();
const readyPosters = new Map<string, string>();

export const cachedPoster = (id: string) => readyPosters.get(id);

export function loadPoster(id: string) {
  const known = posters.get(id);
  if (known) return known;
  const request = fetchThroughDrop(streamUrl(`${id}/thumb.jpg`), () => ({ headers: TUNNEL_HEADERS }))
    .then((response) => {
      if (!response.ok) throw new Error("no poster");
      return response.blob();
    })
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      readyPosters.set(id, url);
      return url;
    })
    .catch((error: unknown) => {
      posters.delete(id);
      throw error;
    });
  posters.set(id, request);
  return request;
}

export function describe(error: unknown) {
  if (error instanceof ApiError) return error.message;
  if (error instanceof NoSignal) return "The laptop isn’t answering. Try again in a moment.";
  return "Something went wrong. Try again.";
}
