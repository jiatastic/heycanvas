import "@fontsource-variable/inter";
import { bridge } from "./bridge";
import { mountSketch } from "./sketch";
import "./app.css";
import "./styles.css";

const hand = document.createElement("link");
hand.rel = "stylesheet";
hand.href = new URL("./hand/hand.css", location.href).href;
document.head.append(hand);

const sketch = mountSketch();
bridge.post({ type: "ready" });
if (new URLSearchParams(location.search).has("draw")) sketch.setMode("draw");
