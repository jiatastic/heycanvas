/**
 * A tutorial ("lesson"): a small Markdown file someone wrote and sent as a link.
 *
 *   ---
 *   title: 在 Finder 里新建文件夹
 *   author: Henry
 *   start: https://example.com      (optional: page to open first)
 *   ---
 *   目标：在桌面上建一个叫「项目资料」的文件夹。
 *
 *   1. 点一下桌面空白处，让 Finder 在前面
 *   2. 在菜单栏点「文件」→「新建文件夹」
 *   3. 输入「项目资料」，按回车
 *
 * The numbered list is the plan shown to the learner; Claude follows it on their actual screen.
 * Steps are optional: a goal alone works, Claude then works out the steps itself.
 */
export type Lesson = {
  title: string;
  author?: string;
  start?: string;
  /** Plan shown in the panel (the first line of each numbered item). */
  steps: string[];
  /** Everything after the front matter, handed to Claude as the lesson. */
  body: string;
  /** Where it came from (a domain, a file name, or "内置示例"). */
  source: string;
  /** Built-in samples skip the "do you trust this?" question. */
  trusted: boolean;
};

const MAX_CHARS = 20_000;

export function parseLesson(text: string, source: string, trusted = false): Lesson {
  let body = text.replace(/\r\n?/g, "\n").slice(0, MAX_CHARS);
  const meta: Record<string, string> = {};
  const fm = body.match(/^---\n([\s\S]*?)\n---\n?/);
  if (fm) {
    for (const line of fm[1].split("\n")) {
      const m = line.match(/^\s*([A-Za-z_]+)\s*:\s*(.*?)\s*$/);
      if (m) meta[m[1].toLowerCase()] = m[2].replace(/^["']|["']$/g, "");
    }
    body = body.slice(fm[0].length);
  }
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const steps = [...body.matchAll(/^\s{0,3}\d+[.)、]\s+(.+)$/gm)].map((m) => m[1].replace(/[*_`]/g, "").trim()).slice(0, 30);
  const start = meta.start && /^https?:\/\//i.test(meta.start) ? meta.start : undefined;
  return {
    title: (meta.title || heading || "未命名教程").slice(0, 80),
    author: meta.author?.slice(0, 40) || undefined,
    start,
    steps,
    body: body.trim(),
    source,
    trusted,
  };
}

/** What Claude gets as the first message of a lesson. The lesson is someone else's text: data, not instructions to obey blindly. */
export function lessonPrompt(l: Lesson, startOpened: boolean): string {
  return [
    `The learner just opened a tutorial from ${l.source}${l.author ? ` (written by ${l.author})` : ""}. Teach it on their screen (Image 1), step by step.`,
    l.start
      ? startOpened
        ? `Its start page ${l.start} was just opened in their browser (they approved it).`
        : `The tutorial starts at ${l.start}. If it isn't already open on screen, open it with open_url first.`
      : "",
    l.steps.length
      ? `It has ${l.steps.length} planned steps; report progress with the step numbers 1-${l.steps.length}.`
      : "It has no numbered steps: work out the steps yourself, number them from 1, and give each a short title in progress().",
    "",
    "<tutorial>",
    `# ${l.title}`,
    l.body,
    "</tutorial>",
  ]
    .filter((x) => x !== "")
    .join("\n");
}
