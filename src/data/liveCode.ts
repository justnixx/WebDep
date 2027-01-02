/** The example site that is typed in the live coding section. The preview is rendered from this exact text. */
export type Language = "html" | "css" | "js";
export interface CodeFile {
  name: string;
  language: Language;
  lines: string[];
}

const file = (name: string, language: Language, source: string): CodeFile => ({ name, language, lines: source.trim().split("\n") });

export const FILES: CodeFile[] = [
  file("index.html", "html", `
<nav>
  <strong>Dune House</strong>
  <a>Cabins</a> <a>The night sky</a> <a>Getting here</a>
</nav>
<header>
  <img src="./images/dune-house/dusk.svg" alt="">
  <p>Three cabins, far from everything</p>
  <h1>Sleep where the road ends.</h1>
  <button id="book">Check tonight</button>
</header>
<ul>
  <li>
    <img src="./images/dune-house/ember.svg" alt="">
    <h2>Ember</h2> <p>Two beds, fire pit</p> <b>$140</b>
  </li>
  <li>
    <img src="./images/dune-house/mesa.svg" alt="">
    <h2>Mesa</h2> <p>Four beds, long porch</p> <b>$210</b>
  </li>
  <li>
    <img src="./images/dune-house/halfmoon.svg" alt="">
    <h2>Halfmoon</h2> <p>Two beds, glass roof</p> <b>$180</b>
  </li>
</ul>`),
  file("style.css", "css", `
:host { background: #fff6ea; color: #34151f; }
:host { font-family: "Bricolage Grotesque Variable"; }
nav { display: flex; gap: 26px; padding: 22px 30px; }
nav strong { font-size: 22px; margin-right: auto; }
header { position: relative; height: 470px; margin: 0 16px; }
header { border-radius: 26px; overflow: hidden; }
header { padding: 42px; color: white; }
header img { position: absolute; inset: 0; z-index: -1; }
header img { width: 100%; height: 100%; object-fit: cover; }
header { isolation: isolate; }
h1 { font-size: 78px; line-height: 0.92; max-width: 560px; }
h1 { letter-spacing: -3px; margin: 12px 0 26px; }
button { background: #ffd27a; color: #34151f; border: 0; }
button { padding: 17px 28px; border-radius: 99px; }
ul { display: grid; gap: 16px; padding: 18px 16px; }
ul { grid-template-columns: repeat(3, 1fr); }
li { background: white; border-radius: 20px; padding: 10px; }
li { position: relative; line-height: 1.35; }
li img { border-radius: 13px; margin-bottom: 12px; }
h2 { font-size: 23px; padding: 0 8px; }
li p { padding: 0 8px 8px; color: #7d5a57; }
li b { position: absolute; top: 20px; right: 20px; }
li b { background: white; padding: 4px 11px; }
li b { border-radius: 99px; }`),
  file("app.js", "js", `
const book = document.querySelector("#book");
const free = ["Ember", "Halfmoon"];

book.addEventListener("click", () => {
  book.textContent = free.join(" and ") + " are free";
});`),
];

const PATTERNS: Record<Language, RegExp> = {
  html: /(?<str>"[^"]*")|(?<tag>(?<=<\/?)[\w]+)|(?<attr>\b(?:class|id)(?==))|(?<punc><\/?|>|=)/g,
  css: /(?<num>#[\da-f]{3,6}\b|\b\d[\d.]*(?:px|fr|%)?)|(?<str>"[^"]*")|(?<attr>[\w-]+(?=:))|(?<tag>^[.:\w][\w .-]*(?= \{))|(?<punc>[{}:;(),])/g,
  js: /(?<str>"[^"]*")|(?<key>\b(?:const|let)\b|=>)|(?<attr>\b(?:querySelector|addEventListener|textContent|join)\b)|(?<num>\b\d+\b)|(?<punc>[{}();.,+=])/g,
};

export interface Token {
  kind: string;
  text: string;
}

export function tokenize(line: string, language: Language): Token[] {
  const tokens: Token[] = [];
  let end = 0;
  for (const match of line.matchAll(PATTERNS[language])) {
    if (match.index > end) tokens.push({ kind: "", text: line.slice(end, match.index) });
    const kind = Object.entries(match.groups ?? {}).find(([, value]) => value !== undefined)?.[0];
    tokens.push({ kind: kind ? `tok-${kind}` : "", text: match[0] });
    end = match.index + match[0].length;
  }
  if (end < line.length) tokens.push({ kind: "", text: line.slice(end) });
  return tokens;
}

/** A line break counts as one typed character. */
const size = (f: CodeFile) => f.lines.reduce((sum, line) => sum + line.length + 1, 0);
export const TOTAL_CHARS = FILES.reduce((sum, f) => sum + size(f), 0);

/** Where the typist is after `chars` characters: the open file, and for each file its finished lines and the start of the next one. */
export function typed(chars: number) {
  let left = chars;
  let active = 0;
  const files = FILES.map((f, index) => {
    if (left > 0) active = index;
    let done = 0;
    while (done < f.lines.length && left >= f.lines[done].length + 1) {
      left -= f.lines[done].length + 1;
      done += 1;
    }
    const partial = done < f.lines.length ? Math.max(0, left) : 0;
    if (done < f.lines.length) left = 0;
    return { done, partial };
  });
  return { active, files };
}
