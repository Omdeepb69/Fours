import { type FormEvent, Suspense, lazy, useCallback, useEffect, useState } from "react";
import { ApiError, type Comment, type FilmDetail, NoSignal, call, describe } from "./api";
import { plural, when } from "./format";
import { getSession, useSession } from "./session";
import { NoSignalScreen } from "./ui";

const Player = lazy(() => import("./player").then((module) => ({ default: module.Player })));

type Login = (then?: () => void) => void;

function Cutting({ film }: { film: FilmDetail }) {
  return (
    <div className="cutting" role="status">
      <span className="cutting-pieces" aria-hidden="true">{Array.from({ length: 24 }, (_, index) => <i key={index} />)}</span>
      <p>
        {film.status === "uploading"
          ? "This film hasn’t finished uploading."
          : "Cutting this film into pieces. It shows up here when it’s ready."}
      </p>
    </div>
  );
}

function Like({ film, requireLogin }: { film: FilmDetail; requireLogin: Login }) {
  const session = useSession();
  const [liked, setLiked] = useState(false);
  const [count, setCount] = useState(film.likes);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (!session) return setLiked(false);
    let live = true;
    call<{ liked: boolean }>(`/videos/${film.id}/like`, { fresh: true }).then(
      (answer) => live && setLiked(answer.liked),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [film.id, session]);

  async function toggle() {
    if (!getSession()) return requireLogin();
    const next = !liked;
    const step = next ? 1 : -1;
    setLiked(next);
    setCount((value) => value + step);
    setProblem("");
    try {
      await call(`/videos/${film.id}/like`, { method: next ? "PUT" : "DELETE" });
    } catch (error) {
      setLiked(!next);
      setCount((value) => value - step);
      setProblem(describe(error));
    }
  }

  return (
    <>
      <button type="button" className="act" aria-pressed={liked} onClick={() => void toggle()}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 17 3.200 10.300a4.200 4.200 0 0 1 6-5.900l.8.8.8-.8a4.200 4.200 0 0 1 6 5.900z" />
        </svg>
        {plural(Math.max(0, count), "like")}
      </button>
      {problem && <span className="problem" role="alert">{problem}</span>}
    </>
  );
}

function Share({ title }: { title: string }) {
  const [label, setLabel] = useState("Share");
  async function share() {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      await navigator.share({ title, url: location.href }).catch(() => undefined);
      return;
    }
    const copied = await navigator.clipboard.writeText(location.href).then(() => true, () => false);
    setLabel(copied ? "Link copied" : "Copy the address bar");
    setTimeout(() => setLabel("Share"), 2500);
  }
  return (
    <button type="button" className="act" onClick={() => void share()}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 12V3m-3.500 3L10 2.500 13.500 6M4 9.500V17h12V9.500" /></svg>
      <span aria-live="polite">{label}</span>
    </button>
  );
}

function Comments({ id, requireLogin }: { id: string; requireLogin: Login }) {
  const session = useSession();
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [more, setMore] = useState(false);
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");

  const load = useCallback(
    async (before?: number) => {
      const page = await call<Comment[]>(`/videos/${id}/comments${before ? `?before=${before}` : ""}`, { fresh: true });
      setMore(page.length === 50);
      setComments((old) => (before && old ? [...old, ...page] : page));
    },
    [id],
  );

  useEffect(() => {
    load().catch((error: unknown) => setProblem(describe(error)));
  }, [load]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const text = body.trim();
    if (!text || pending) return;
    setPending(true);
    setProblem("");
    try {
      const { id: created } = await call<{ id: number }>(`/videos/${id}/comments`, { method: "POST", json: { body: text } });
      const mine = { id: created, author: session?.handle ?? "you", body: text, created_at: new Date().toISOString() };
      setComments((old) => [mine, ...(old ?? [])]);
      setBody("");
    } catch (error) {
      setProblem(describe(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="comments" aria-labelledby="comments-title">
      <h2 id="comments-title">Comments</h2>
      {session ? (
        <form onSubmit={send}>
          <label htmlFor="comment">Comment as {session.handle}</label>
          <textarea id="comment" rows={3} maxLength={2000} value={body} onChange={(event) => setBody(event.target.value)} />
          <button className="button" type="submit" disabled={!body.trim()} aria-disabled={pending}>
            {pending ? "Posting…" : "Post comment"}
          </button>
        </form>
      ) : (
        <p><button type="button" className="link" onClick={() => requireLogin()}>Log in</button> to comment.</p>
      )}
      <p className="problem" role="alert">{problem}</p>
      {comments?.length === 0 && <p className="muted">No comments yet.</p>}
      <ol>
        {comments?.map((comment) => (
          <li key={comment.id}>
            <p className="byline"><strong>{comment.author}</strong> <time dateTime={comment.created_at}>{when(comment.created_at)}</time></p>
            <p>{comment.body}</p>
          </li>
        ))}
      </ol>
      {more && (
        <button type="button" className="act" onClick={() => {
          load(comments?.at(-1)?.id).catch((error: unknown) => setProblem(describe(error)));
        }}>
          Show older comments
        </button>
      )}
    </section>
  );
}

export function Watch({ id, requireLogin }: { id: string; requireLogin: Login }) {
  const [film, setFilm] = useState<FilmDetail | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  const load = useCallback(
    () =>
      call<FilmDetail>(`/videos/${id}`, { fresh: true }).then(
        (next) => {
          setFilm(next);
          setFailure(null);
        },
        (error: unknown) => setFailure(error),
      ),
    [id],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    document.title = film ? `${film.title} on Fours` : "Fours";
  }, [film]);

  const pending = film?.status === "processing" || film?.status === "uploading";
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 4000);
    return () => clearInterval(timer);
  }, [pending, load]);

  if (failure instanceof NoSignal && !film) return <NoSignalScreen onRetry={() => void load()} />;
  if (failure !== null && !film) {
    const gone = failure instanceof ApiError && failure.status === 404;
    return (
      <section className="page notice">
        <h1>{gone ? "This film isn’t here" : "This film didn’t load"}</h1>
        <p>{gone ? "It may have been removed, or the link is incomplete." : describe(failure)}</p>
        <a className="button" href="#/">Open the library</a>
      </section>
    );
  }

  return (
    <article className="watch">
      <div className="theatre">
        {film?.status === "ready" && film.duration_s ? (
          <Suspense fallback={<div className="screen" />}>
            <Player id={id} title={film.title} duration={film.duration_s} />
          </Suspense>
        ) : (
          <div className="screen">
            {pending && film && <Cutting film={film} />}
            {film?.status === "failed" && (
              <div className="broken">
                <p>This film couldn’t be cut into pieces. {film.error?.startsWith("videos can") ? "Films can be at most 10 minutes long." : "The file may be damaged or not a video."}</p>
                <a className="button" href="#/upload">Add another film</a>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="page about">
        {film ? (
          <>
            <div>
              <h1>{film.title}</h1>
              <p className="byline">
                <strong>{film.owner}</strong> <time dateTime={film.created_at}>{when(film.created_at)}</time>{" "}
                <span>{plural(film.views, "view")}</span>
              </p>
              <div className="acts">
                <Like film={film} requireLogin={requireLogin} />
                <Share title={film.title} />
              </div>
              {film.description && <p className="description">{film.description}</p>}
            </div>
            <Comments id={id} requireLogin={requireLogin} />
          </>
        ) : (
          <h1 className="pending">Finding the film</h1>
        )}
      </div>
    </article>
  );
}
