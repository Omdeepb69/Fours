import { ApiError, NoSignal, apiUrl, authHeaders, call, errorFrom, type UploadPlan } from "./api";

export const MAX_BYTES = 200 * 1024 * 1024;
export const MAX_SECONDS = 10 * 60;
export const CHUNK_BYTES = 8 * 1024 * 1024;

const PARALLEL = 3;
const ATTEMPTS = 5;
const keyFor = (file: File) => `fours.upload.${file.name}.${file.size}.${file.lastModified}`;

function remember(file: File, plan: UploadPlan | null) {
  try {
    if (plan) localStorage.setItem(keyFor(file), JSON.stringify(plan));
    else localStorage.removeItem(keyFor(file));
  } catch {
    return;
  }
}

function remembered(file: File): UploadPlan | null {
  try {
    const raw = localStorage.getItem(keyFor(file));
    return raw ? (JSON.parse(raw) as UploadPlan) : null;
  } catch {
    return null;
  }
}

export const canResume = (file: File) => remembered(file) !== null;

function putPart(id: string, number: number, body: Blob, signal: AbortSignal, onProgress: (share: number) => void) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    request.open("PUT", apiUrl(`/videos/${id}/parts/${number}`));
    for (const [name, value] of Object.entries(authHeaders())) request.setRequestHeader(name, value);
    request.timeout = 300_000;
    request.upload.onprogress = (event) => onProgress(event.loaded / body.size);
    request.onload = () => {
      if (request.status < 300) resolve();
      else reject(errorFrom(request.status, request.responseText));
    };
    request.onerror = () => reject(new NoSignal());
    request.ontimeout = () => reject(new NoSignal());
    request.onabort = () => reject(signal.reason);
    request.onloadend = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort);
    request.send(body);
  });
}

async function putWithRetry(id: string, number: number, body: Blob, signal: AbortSignal, onProgress: (share: number) => void) {
  for (let attempt = 1; ; attempt++) {
    try {
      await putPart(id, number, body, signal, onProgress);
      return;
    } catch (error) {
      const permanent = error instanceof ApiError && error.status !== 429 && error.status < 500;
      if (signal.aborted || permanent || attempt === ATTEMPTS) throw error;
      onProgress(0);
      await new Promise((wake) => setTimeout(wake, 1000 * 2 ** (attempt - 1)));
    }
  }
}

async function openPlan(file: File, title: string, description: string, signal: AbortSignal) {
  const saved = remembered(file);
  if (saved) {
    try {
      const received = await call<number[]>(`/videos/${saved.id}/parts`, { signal, fresh: true });
      return { plan: saved, received: new Set(received), finished: false };
    } catch (error) {
      if (!(error instanceof ApiError) || error.status === 401) throw error;
      remember(file, null);
      if (error.status === 409) return { plan: saved, received: new Set<number>(), finished: true };
    }
  }
  const plan = await call<UploadPlan>("/videos", {
    method: "POST",
    signal,
    json: {
      title,
      description,
      size_bytes: file.size,
      content_type: /^video\/[a-z0-9.+-]+$/.test(file.type) ? file.type : "video/mp4",
    },
  });
  remember(file, plan);
  return { plan, received: new Set<number>(), finished: false };
}

export async function upload(
  file: File,
  title: string,
  description: string,
  caller: AbortSignal,
  onParts: (shares: number[]) => void,
) {
  const failure = new AbortController();
  const signal = AbortSignal.any([caller, failure.signal]);
  const { plan, received, finished } = await openPlan(file, title, description, signal);
  if (finished) return plan.id;
  const shares: number[] = Array.from({ length: plan.parts }, (_, index) => (received.has(index + 1) ? 1 : 0));
  const waiting = shares.flatMap((share, index) => (share === 1 ? [] : [index + 1]));
  onParts([...shares]);

  const worker = async () => {
    for (let number = waiting.shift(); number !== undefined; number = waiting.shift()) {
      const index = number - 1;
      const start = index * plan.chunk_bytes;
      await putWithRetry(plan.id, number, file.slice(start, start + plan.chunk_bytes), signal, (share) => {
        shares[index] = Math.min(share, 0.98);
        onParts([...shares]);
      });
      shares[index] = 1;
      onParts([...shares]);
    }
  };
  try {
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  } catch (error) {
    failure.abort(error);
    throw error;
  }
  await call(`/videos/${plan.id}/complete`, { method: "POST", signal });
  remember(file, null);
  return plan.id;
}
