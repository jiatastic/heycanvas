import "@fontsource-variable/inter";
import { bridge } from "./bridge";
import { mountSketch } from "./sketch";
import "./app.css";
import "./styles.css";

// Handwriting faces (Excalifont + Xiaolai, shared/hand) with per-subset unicode ranges, served at ./hand;
// linked at runtime so Vite doesn't try to bundle 200 font files.
const hand = document.createElement("link");
hand.rel = "stylesheet";
hand.href = new URL("./hand/hand.css", location.href).href;
document.head.append(hand);

const sketch = mountSketch();
bridge.post({ type: "ready" });
// /?draw: drawing mode in a plain browser (no shell), to try the tools and the board.
if (new URLSearchParams(location.search).has("draw")) sketch.setMode("draw");
