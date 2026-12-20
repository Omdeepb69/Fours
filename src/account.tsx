import { type FormEvent, useEffect, useRef, useState } from "react";
import { call, describe } from "./api";
import { type Session, setSession } from "./session";

export function AccountDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [joining, setJoining] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const [handle, setHandle] = useState("");

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const email = String(data.get("email")).trim().toLowerCase();
    const password = String(data.get("password"));
    setPending(true);
    setProblem("");
    try {
      const session = await call<Session>(joining ? "/signup" : "/login", {
        method: "POST",
        json: joining ? { email, password, handle } : { email, password },
      });
      setSession(session);
      onDone();
    } catch (error) {
      setProblem(describe(error));
      setPending(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="account"
      aria-labelledby="account-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <form onSubmit={submit}>
        <div className="dialog-head">
          <h2 id="account-title">{joining ? "Create an account" : "Log in"}</h2>
          <button className="icon" type="button" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4 4 12 12M16 4 4 16" /></svg>
          </button>
        </div>
        <label>
          Email
          <input name="email" type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} required autoFocus />
        </label>
        {joining && (
          <label>
            Name on your films
            <input
              value={handle}
              onChange={(event) => setHandle(event.target.value.toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z0-9_]/g, ""))}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              minLength={3}
              maxLength={40}
              required
              aria-describedby="handle-help"
            />
            <small id="handle-help">3 or more letters, numbers or underscores.</small>
          </label>
        )}
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={joining ? "new-password" : "current-password"}
            minLength={joining ? 8 : undefined}
            required
            aria-describedby={joining ? "password-help" : undefined}
          />
          {joining && <small id="password-help">At least 8 characters.</small>}
        </label>
        <p className="problem" role="alert">{problem}</p>
        <button className="button" type="submit" aria-disabled={pending}>
          {pending ? "One moment…" : joining ? "Create account" : "Log in"}
        </button>
        <p className="switch">
          {joining ? "Already have an account?" : "New here?"}{" "}
          <button type="button" className="link" onClick={() => {
            setJoining(!joining);
            setProblem("");
          }}>
            {joining ? "Log in" : "Create an account"}
          </button>
        </p>
      </form>
    </dialog>
  );
}
