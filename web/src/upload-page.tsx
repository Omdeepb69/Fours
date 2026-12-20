import { type CSSProperties, type DragEvent, type FormEvent, useEffect, useRef, useState } from "react";
import { describe } from "./api";
import { clock, megabytes } from "./format";
import { go } from "./router";
import { getSession } from "./session";
import { CHUNK_BYTES, MAX_BYTES, MAX_SECONDS, canResume, upload } from "./uploader";

type Picked = { file: File; url: string };

const titleFrom = (name: string) => name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 200);

function check(file: File) {
  if (file.type && !file.type.startsWith("video/")) return "That file isn’t a video. Choose an MP4, MOV, WebM or MKV file.";
  if (file.size === 0) return "That file is empty. Choose another one.";
  if (file.size > MAX_BYTES) return `That file is ${megabytes(file.size)}. Films can be up to ${megabytes(MAX_BYTES)}.`;
  return "";
}

export function Upload({ requireLogin }: { requireLogin: (then?: () => void) => void }) {
  const form = useRef<HTMLFormElement>(null);
  const stop = useRef<AbortController | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [shares, setShares] = useState<number[] | null>(null);
  const [sending, setSending] = useState(false);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    document.title = "Add a film to Fours";
    return () => stop.current?.abort();
  }, []);

  useEffect(() => {
    const url = picked?.url;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [picked]);

  useEffect(() => {
    if (!sending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [sending]);

  function pick(file: File | undefined) {
    if (!file) return;
    const reason = check(file);
    setProblem(reason);
    if (reason) return;
    setSeconds(0);
    setShares(null);
    setPicked({ file, url: URL.createObjectURL(file) });
    setTitle((old) => old || titleFrom(file.name));
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setOver(false);
    if (!sending) pick(event.dataTransfer.files[0]);
  }

  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (!picked || sending || seconds > MAX_SECONDS) return;
    if (!getSession()) return requireLogin(() => form.current?.requestSubmit());
    const control = new AbortController();
    stop.current = control;
    setSending(true);
    setProblem("");
    try {
      const id = await upload(picked.file, title.trim(), description.trim(), control.signal, setShares);
      go(`#/watch/${id}`);
    } catch (error) {
      setSending(false);
      if (!control.signal.aborted) setProblem(`${describe(error)} The parts already sent are kept.`);
    }
  }

  const parts = shares ?? (picked ? Array<number>(Math.ceil(picked.file.size / CHUNK_BYTES)).fill(0) : []);
  const sent = parts.length ? parts.reduce((sum, share) => sum + share, 0) / parts.length : 0;
  const tooLong = seconds > MAX_SECONDS;

  return (
    <form ref={form} className="page add" onSubmit={send} onDragOver={(event) => {
      event.preventDefault();
      setOver(true);
    }} onDragLeave={() => setOver(false)} onDrop={drop}>
      <h1>Add a film</h1>
      <div className="add-grid">
        <div className="drop" data-over={over} data-filled={picked !== null}>
          {picked && (
            <video
              key={picked.url}
              src={`${picked.url}#t=0.5`}
              muted
              playsInline
              preload="metadata"
              onLoadedMetadata={(event) => {
                const length = event.currentTarget.duration;
                if (Number.isFinite(length)) setSeconds(length);
              }}
            />
          )}
          <label aria-disabled={sending}>
            <input type="file" accept="video/*" disabled={sending} onChange={(event) => {
              pick(event.target.files?.[0]);
              event.target.value = "";
            }} />
            <span className="drop-action">{picked ? "Choose a different file" : "Choose a video"}</span>
            {!picked && <span className="drop-hint">or drop one anywhere on this page</span>}
          </label>
        </div>

        <div className="fields">
          <label>
            Title
            <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} required disabled={sending} />
          </label>
          <label>
            <span>Description <span className="muted">(optional)</span></span>
            <textarea rows={4} value={description} onChange={(event) => setDescription(event.target.value)} maxLength={5000} disabled={sending} />
          </label>
          {picked ? (
            <div className="parcel">
              <p className="parcel-facts">
                <span>{megabytes(picked.file.size)}</span>
                {seconds > 0 && <span>{clock(seconds)}</span>}
                <span>{parts.length === 1 ? "1 part" : `${parts.length} parts`}</span>
                {!sending && canResume(picked.file) && <span>Continues where it stopped</span>}
              </p>
              <div className="parts" role="progressbar" aria-label="Upload" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(sent * 100)}>
                {parts.map((share, index) => <i key={index} style={{ "--sent": share } as CSSProperties} data-done={share === 1} />)}
              </div>
            </div>
          ) : (
            <p className="muted">Up to 10 minutes and {megabytes(MAX_BYTES)}. Anyone with the link to Fours can watch what you add.</p>
          )}
          <p className="problem" role="alert">
            {tooLong ? `This film runs ${clock(seconds)}. Films can be up to 10 minutes long.` : problem}
          </p>
          <div className="acts">
            <button className="button" type="submit" disabled={!picked || tooLong || !title.trim()} aria-disabled={sending}>
              {!sending ? "Upload film" : sent >= 0.999 ? "Putting it together…" : `Uploading ${Math.round(sent * 100)}%`}
            </button>
            {sending && <button className="act" type="button" onClick={() => stop.current?.abort()}>Pause</button>}
          </div>
        </div>
      </div>
    </form>
  );
}
