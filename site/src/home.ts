import "@fontsource-variable/inter";
import "./style.css";
import { TEMPLATE } from "./template";
import { encodeLesson } from "./share";

// "看一个例子": the template, as the learner sees it.
void encodeLesson(TEMPLATE).then((code) => {
  document.querySelector<HTMLAnchorElement>("#example")!.href = `/t/#${code}`;
});
