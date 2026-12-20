import "@fontsource-variable/anybody/standard.css";
import "@fontsource-variable/hanken-grotesk/index.css";
import "./styles.css";
import { createRoot } from "react-dom/client";
import { loadConfig } from "./api";
import { App } from "./app";

const root = createRoot(document.getElementById("root")!);
loadConfig().then(
  () => root.render(<App />),
  () => root.render(<p className="fatal">Fours couldn’t load its settings. Reload the page to try again.</p>),
);
