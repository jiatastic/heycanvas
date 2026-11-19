import { createRoot } from "react-dom/client";
import { App } from "./App";
import "@fontsource-variable/inter";
import "./styles.css";

// Handwriting faces (Excalifont + Xiaolai, shared/hand) with per-subset unicode ranges, served at ./hand;
// linked at runtime so Vite doesn't try to bundle 200 font files.
const hand = document.createElement("link");
hand.rel = "stylesheet";
hand.href = new URL("./hand/hand.css", location.href).href;
document.head.append(hand);

// No StrictMode: its double-invoked effects would open two agent sessions per lesson.
createRoot(document.getElementById("root")!).render(<App />);
