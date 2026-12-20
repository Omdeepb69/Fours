import { type CSSProperties, type MouseEvent, useCallback, useEffect, useState } from "react";
import { type Film, NoSignal, call, describe } from "./api";
import { clock, pieceCount, plural, spoken } from "./format";
import { go, openFilm } from "./router";
import { NoSignalScreen, Poster } from "./ui";

type Order = "newest" | "watched";
const remembered = new Map<string, Film[]>();

const pathFor = (search: string, order: Order) =>
  search ? `/videos?q=${encodeURIComponent(search)}` : order === "watched" ? "/trending" : "/videos";

function rowSeconds(films: Film[]) {
  const lengths = films.map((film) => film.duration_s).sort((a, b) => a - b);
  const longest = lengths.at(-1) ?? 1;
  const middle = lengths[Math.floor(lengths.length / 2)] ?? longest;
  return Math.max(longest, middle * 2.5, 1);
}

function FilmStrip({ film, share }: { film: Film; share: number }) {
  const href = `#/watch/${film.id}`;
  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    openFilm(film.id, event.currentTarget.querySelector<HTMLElement>(".poster"));
  }
  return (
    <li className="film" style={{ "--share": share, "--pieces": pieceCount(film.duration_s) } as CSSProperties}>
      <a href={href} onClick={open}>
        <Poster id={film.id} />
        <span className="film-pieces" aria-hidden="true" />
        <span className="film-title">{film.title}</span>
        <span className="film-facts">
          <span>{clock(film.duration_s)}</span>
          <span>{film.owner}</span>
          <span>{plural(film.views, "view")}</span>
        </span>
      </a>
    </li>
  );
}

export function Home({ search }: { search: string }) {
  const [order, setOrder] = useState<Order>("newest");
  const [typed, setTyped] = useState(search);
  const path = pathFor(search, order);
  const [films, setFilms] = useState<Film[] | null>(() => remembered.get(path) ?? null);
  const [failure, setFailure] = useState<unknown>(null);

  const load = useCallback(
    (signal?: AbortSignal) =>
      call<Film[]>(path, { signal }).then(
        (next) => {
          remembered.set(path, next);
          setFilms(next);
          setFailure(null);
        },
        (error: unknown) => {
          if (!signal?.aborted) setFailure(error);
        },
      ),
    [path],
  );

  useEffect(() => {
    document.title = search ? `${search} on Fours` : "Fours";
    setTyped(search);
    setFilms(remembered.get(path) ?? null);
    const stop = new AbortController();
    void load(stop.signal);
    return () => stop.abort();
  }, [load, path, search]);

  useEffect(() => {
    if (typed.trim() === search) return;
    const timer = setTimeout(() => {
      const query = typed.trim();
      go(query ? `#/?q=${encodeURIComponent(query)}` : "#/", true);
    }, 350);
    return () => clearTimeout(timer);
  }, [typed, search]);

  if (failure instanceof NoSignal) return <NoSignalScreen onRetry={() => void load()} />;

  const total = films?.reduce((sum, film) => sum + film.duration_s, 0) ?? 0;
  const unit = rowSeconds(films ?? []);
  const empty = films?.length === 0;

  return (
    <div className="page home">
      <section className="statement">
        <h1>
          {films === null ? (
            <span className="pending">Adding up the films</span>
          ) : search ? (
            empty ? <>Nothing here matches “{search}”</> : <><b>{spoken(total)}</b> of “{search}”</>
          ) : empty ? (
            order === "watched" ? "Nobody has watched anything today" : "The library is empty"
          ) : (
            <><b>{spoken(total)}</b> to watch</>
          )}
        </h1>
        <p>
          Each film is cut into four-second pieces and sent from one laptop.
          {films && films.length > 1 && " Below, the wider a film is, the longer it runs."}
        </p>
      </section>

      <div className="tools">
        <form role="search" onSubmit={(event) => event.preventDefault()}>
          <label className="visually-hidden" htmlFor="search">Search films</label>
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.500" cy="8.500" r="5.500" /><path d="m13 13 4.500 4.500" /></svg>
          <input
            id="search"
            type="search"
            enterKeyHint="search"
            placeholder="Search films"
            maxLength={200}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </form>
        {!search && (
          <div className="order" role="group" aria-label="Order">
            <button type="button" aria-pressed={order === "newest"} onClick={() => setOrder("newest")}>Newest</button>
            <button type="button" aria-pressed={order === "watched"} onClick={() => setOrder("watched")}>Most watched today</button>
          </div>
        )}
      </div>

      {failure !== null && (
        <div className="notice" role="alert">
          <p>{describe(failure)}</p>
          <button className="button" type="button" onClick={() => void load()}>Try again</button>
        </div>
      )}

      {films === null && failure === null && (
        <ul className="films" aria-hidden="true">
          {[0.62, 0.3, 0.4, 0.5].map((share) => (
            <li key={share} className="film ghost" style={{ "--share": share } as CSSProperties}>
              <span className="poster" />
              <span className="film-title">&nbsp;</span>
              <span className="film-facts">&nbsp;</span>
            </li>
          ))}
        </ul>
      )}

      {empty && (
        <div className="notice">
          {search ? (
            <button className="button" type="button" onClick={() => setTyped("")}>Clear search</button>
          ) : order === "watched" ? (
            <button className="button" type="button" onClick={() => setOrder("newest")}>Show the newest films</button>
          ) : (
            <a className="button" href="#/upload">Add the first film</a>
          )}
        </div>
      )}

      {films && films.length > 0 && (
        <ul className="films">
          {films.map((film) => <FilmStrip key={film.id} film={film} share={film.duration_s / unit} />)}
        </ul>
      )}
    </div>
  );
}
