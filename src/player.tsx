import Hls, { type ErrorData, type Level, type LoadPolicy, type RetryConfig } from "hls.js/light";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { TUNNEL_HEADERS, call, streamUrl } from "./api";
import { PIECE_SECONDS, clock, megabytes, pieceCount, spoken } from "./format";
import { usePoster } from "./ui";

const HEIGHTS = [240, 360, 480, 720];
const AUTO_LIMIT = 480;
const barHeight = (quality: number) => 28 + 24 * Math.max(0, HEIGHTS.findLastIndex((step) => step <= quality));

const DROPPED_TUNNEL = [0, 404];
const retryThroughDrops: RetryConfig = {
  maxNumRetry: 6,
  retryDelayMs: 1000,
  maxRetryDelayMs: 6000,
  shouldRetry: (config, count, _timedOut, response, retry) =>
    retry || (config != null && count < config.maxNumRetry && DROPPED_TUNNEL.includes(response?.code ?? 0)),
};
const loadPolicy = (maxLoadTimeMs: number): LoadPolicy => ({
  default: {
    maxTimeToFirstByteMs: 15_000,
    maxLoadTimeMs,
    timeoutRetry: { maxNumRetry: 3, retryDelayMs: 0, maxRetryDelayMs: 0 },
    errorRetry: retryThroughDrops,
  },
});

export function Player({ id, title, duration }: { id: string; title: string; duration: number }) {
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const engine = useRef<Hls | null>(null);
  const loading = useRef(false);
  const counted = useRef(false);
  const total = pieceCount(duration);
  const poster = usePoster(id);
  const [pieces, setPieces] = useState<number[]>(() => Array<number>(total).fill(0));
  const [levels, setLevels] = useState<Level[]>([]);
  const [choice, setChoice] = useState(-1);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [muted, setMuted] = useState(false);
  const [bytes, setBytes] = useState(0);
  const [problem, setProblem] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (!Hls.isSupported()) {
      setProblem("This browser can’t play these films. Try a current version of Chrome, Firefox, Edge or Safari.");
      return;
    }
    let recovered = false;
    const hls = new Hls({
      autoStartLoad: false,
      startLevel: -1,
      manifestLoadPolicy: loadPolicy(20_000),
      playlistLoadPolicy: loadPolicy(20_000),
      fragLoadPolicy: loadPolicy(120_000),
      maxBufferLength: 24,
      maxMaxBufferLength: 24,
      backBufferLength: 60,
      xhrSetup: (request) => {
        for (const [name, value] of Object.entries(TUNNEL_HEADERS)) request.setRequestHeader(name, value);
      },
    });
    engine.current = hls;
    loading.current = false;
    hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
      setLevels(data.levels);
      hls.autoLevelCapping = data.levels.findLastIndex((level) => level.height <= AUTO_LIMIT);
      if (!element.paused || element.currentTime > 0) {
        loading.current = true;
        hls.startLoad(element.currentTime);
      }
    });
    hls.on(Hls.Events.FRAG_BUFFERED, (_, data) => {
      if (typeof data.frag.sn !== "number") return;
      const quality = hls.levels[data.frag.level]?.height ?? AUTO_LIMIT;
      const index = Math.floor(data.frag.start / PIECE_SECONDS + 0.1);
      setPieces((old) => old.map((value, at) => (at === index ? quality : value)));
      setBytes((old) => old + data.stats.total);
    });
    hls.on(Hls.Events.ERROR, (_, data: ErrorData) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
        recovered = true;
        hls.recoverMediaError();
        return;
      }
      setWaiting(false);
      setProblem(
        data.type === Hls.ErrorTypes.NETWORK_ERROR
          ? "The laptop stopped answering, so the next piece didn’t arrive."
          : "This film couldn’t be played.",
      );
    });
    hls.loadSource(streamUrl(`${id}/master.m3u8`));
    hls.attachMedia(element);
    return () => {
      engine.current = null;
      hls.destroy();
    };
  }, [id, attempt]);

  const toggle = useCallback(() => {
    const element = video.current;
    if (!element || problem) return;
    if (!element.paused) return element.pause();
    if (!loading.current && engine.current?.levels.length) {
      loading.current = true;
      engine.current.startLoad(element.currentTime || -1);
    }
    setStarted(true);
    element.play().catch(() => undefined);
  }, [problem]);

  const seek = useCallback(
    (to: number) => {
      if (video.current) video.current.currentTime = Math.min(Math.max(0, to), Math.max(0, duration - 0.1));
    },
    [duration],
  );

  const mute = () => {
    if (video.current) video.current.muted = !video.current.muted;
  };

  const fullscreen = () => {
    const box = frame.current;
    const element = video.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (box?.requestFullscreen) void box.requestFullscreen();
    else element?.webkitEnterFullscreen?.();
  };

  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.tagName === "SELECT") return;
    const key = event.key.toLowerCase();
    if ((key === " " && target.tagName !== "BUTTON") || key === "k") toggle();
    else if (key === "arrowleft") seek((video.current?.currentTime ?? 0) - PIECE_SECONDS);
    else if (key === "arrowright") seek((video.current?.currentTime ?? 0) + PIECE_SECONDS);
    else if (key === "home" || key === "0") seek(0);
    else if (key === "m") mute();
    else if (key === "f") fullscreen();
    else return;
    event.preventDefault();
  };

  const current = Math.min(total - 1, Math.floor(time / PIECE_SECONDS));
  const gap = Math.min(2.5, total * 0.025);
  const arrived = pieces.filter(Boolean).length;
  const quality = pieces[current];

  return (
    <div ref={frame} className="player" role="group" aria-label={`Player, ${title}`} onKeyDown={keys}>
      <div className="screen" onClick={toggle}>
        <video
          ref={video}
          playsInline
          poster={poster}
          tabIndex={-1}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onWaiting={() => setWaiting(true)}
          onPlaying={() => setWaiting(false)}
          onCanPlay={() => setWaiting(false)}
          onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
          onTimeUpdate={(event) => {
            const now = event.currentTarget.currentTime;
            setTime(now);
            if (counted.current || now < Math.min(PIECE_SECONDS, duration / 2)) return;
            counted.current = true;
            void call(`/videos/${id}/views`, { method: "POST" }).catch(() => undefined);
          }}
        />
        {!started && !problem && (
          <button type="button" className="start" onClick={(event) => {
            event.stopPropagation();
            toggle();
          }}>
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 2.500v15L18 10z" /></svg>
            Play {clock(duration)}
          </button>
        )}
        {started && waiting && !problem && <p className="arriving" role="status">Waiting for piece {current + 1}</p>}
        {problem && (
          <div className="broken" role="alert" onClick={(event) => event.stopPropagation()}>
            <p>{problem}</p>
            {Hls.isSupported() && (
              <button className="button" type="button" onClick={() => {
                setProblem("");
                setAttempt((value) => value + 1);
              }}>
                Try again
              </button>
            )}
          </div>
        )}
      </div>

      <div className="controls">
        <div
          className="pieces"
          onPointerMove={(event) => {
            if (event.pointerType === "touch") return;
            const box = event.currentTarget.getBoundingClientRect();
            setHover(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
          }}
          onPointerLeave={() => setHover(null)}
        >
          <svg viewBox={`0 0 ${total * 10 - gap} 100`} preserveAspectRatio="none" aria-hidden="true">
            {pieces.map((value, index) => {
              const height = value ? barHeight(value) : 12;
              const state = index < current ? "seen" : index === current && started ? "now" : value ? "here" : "away";
              return (
                <rect key={index} className={state} x={index * 10} width={10 - gap} height="100"
                  style={{ transform: `scaleY(${height / 100})` }} />
              );
            })}
          </svg>
          <input
            type="range"
            min={0}
            max={duration}
            step={0.1}
            value={Math.min(time, duration)}
            onChange={(event) => seek(Number(event.target.value))}
            aria-label="Position"
            aria-valuetext={`${spoken(time)} of ${spoken(duration)}`}
          />
          {hover !== null && (
            <span className="hover-time" style={{ left: `${hover * 100}%` }} aria-hidden="true">{clock(hover * duration)}</span>
          )}
        </div>
        <div className="buttons">
          <button type="button" className="icon" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path className="solid" d={playing ? "M4 3h4v14H4zM12 3h4v14h-4z" : "M5 2.500v15L18 10z"} />
            </svg>
          </button>
          <button type="button" className="icon" onClick={mute} aria-label={muted ? "Unmute" : "Mute"}>
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path className="solid" d="M2 7h3.500L10 3v14l-4.500-4H2z" />
              <path d={muted ? "m13 7.500 5 5m0-5-5 5" : "M13 7a4 4 0 0 1 0 6M15.500 4.500a7.500 7.500 0 0 1 0 11"} />
            </svg>
          </button>
          <span className="clock">{clock(time)} / {clock(duration)}</span>
          <span className="received">
            {arrived === 0
              ? `${total} pieces`
              : `${arrived} of ${total} pieces here, ${megabytes(bytes)}${quality ? `, now ${quality}p` : ""}`}
          </span>
          <label className="quality">
            <span className="visually-hidden">Quality</span>
            <select
              value={choice}
              onChange={(event) => {
                const next = Number(event.target.value);
                setChoice(next);
                if (engine.current) engine.current.nextLevel = next;
              }}
            >
              <option value={-1}>Auto quality</option>
              {levels.map((level, index) => <option key={level.height} value={index}>{level.height}p</option>).reverse()}
            </select>
          </label>
          <button type="button" className="icon" onClick={fullscreen} aria-label="Full screen">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" /></svg>
          </button>
        </div>
      </div>
    </div>
  );
}
