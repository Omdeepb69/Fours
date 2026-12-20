import { useCallback, useEffect, useRef, useState } from "react";
import { AccountDialog } from "./account";
import { Home } from "./home";
import { useRoute } from "./router";
import { setSession, useSession } from "./session";
import { Upload } from "./upload-page";
import { Watch } from "./watch";

let homeScroll = 0;

export function App() {
  const route = useRoute();
  const session = useSession();
  const [asking, setAsking] = useState(false);
  const afterLogin = useRef<(() => void) | null>(null);
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const place = `${route.page}/${route.id}`;

  const requireLogin = useCallback((then?: () => void) => {
    afterLogin.current = then ?? null;
    setAsking(true);
  }, []);

  useEffect(() => {
    if (first.current) first.current = false;
    else main.current?.focus({ preventScroll: true });
    window.scrollTo(0, route.page === "home" ? homeScroll : 0);
    if (route.page !== "home") return;
    const track = () => {
      homeScroll = window.scrollY;
    };
    window.addEventListener("scroll", track, { passive: true });
    return () => window.removeEventListener("scroll", track);
  }, [place, route.page]);

  return (
    <>
      <a className="skip" href="#main" onClick={(event) => {
        event.preventDefault();
        main.current?.focus();
      }}>
        Skip to content
      </a>
      <header className="masthead">
        <a className="wordmark" href="#/" aria-label="Fours, home">
          <svg viewBox="0 0 22 20" aria-hidden="true">
            <path d="M0 14h4.500v6H0zM5.800 9.500h4.500V20H5.800zM11.600 5h4.500v15h-4.500z" />
            <path className="now" d="M17.400 0h4.500v20h-4.500z" />
          </svg>
          Fours
        </a>
        <nav aria-label="Main">
          {session ? (
            <button className="quiet" type="button" onClick={() => setSession(null)}>
              Log out <span className="handle">{session.handle}</span>
            </button>
          ) : (
            <button className="quiet" type="button" onClick={() => requireLogin()}>Log in</button>
          )}
          {route.page !== "upload" && <a className="button" href="#/upload">Add a film</a>}
        </nav>
      </header>
      <main id="main" ref={main} tabIndex={-1}>
        {route.page === "home" && <Home search={route.search} />}
        {route.page === "watch" && <Watch key={route.id} id={route.id} requireLogin={requireLogin} />}
        {route.page === "upload" && <Upload requireLogin={requireLogin} />}
        {route.page === "missing" && (
          <section className="page notice">
            <h1>No film at this address</h1>
            <p>Check the link, or pick something from the library.</p>
            <a className="button" href="#/">Open the library</a>
          </section>
        )}
      </main>
      {asking && (
        <AccountDialog
          onClose={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            afterLogin.current?.();
          }}
        />
      )}
    </>
  );
}
