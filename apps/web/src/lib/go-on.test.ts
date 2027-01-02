import type { UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";
import { answerSoFar, beforeText, goOn, goOnNote, joiner, openFence } from "./go-on";

const join = (before: string, ...deltas: string[]) => {
  const j = joiner(before);
  return deltas.map((d) => j.push(d)).join("") + j.end();
};

describe("where the answer stopped", () => {
  it("knows an open code block", () => {
    expect(openFence("Here:\n```html\n<html>")).toBe("html");
    expect(openFence("```js\nx\n```\nDone")).toBeUndefined();
    expect(openFence("text")).toBeUndefined();
    expect(openFence("```\ncode")).toBe("");
  });
  it("sends back the whole answer when it fits, or its start and end", () => {
    expect(answerSoFar("short", 100)).toBe("short");
    const long = "A".repeat(5000) + "THE END";
    const back = answerSoFar(long, 2000);
    expect(back.length).toBeLessThan(2200);
    expect(back.startsWith("AAA")).toBe(true);
    expect(back.endsWith("THE END")).toBe(true);
    expect(back).toContain("already written");
  });
  it("tells the model it's inside a code block and where it stopped", () => {
    const note = goOnNote("```html\n<link href=\"x", "Make a page");
    expect(note).toContain("code block (html)");
    expect(note).toContain('<link href="x');
    expect(note).toContain("Make a page");
    expect(goOnNote("", "Make a page")).toContain("ran out of room while thinking");
  });
});

describe("joining the next part", () => {
  const before = '```html\n<head>\n<link href="https://fonts.googleapis.com/css2?family=Space';
  it("leaves out a cut line written again in full", () => {
    expect(join(before, '<link href="https://fonts.googleapis.com/css2?family=Space+Grotesk">\n</head>\n' + "x".repeat(300))).toBe('+Grotesk">\n</head>\n' + "x".repeat(300));
  });
  it("leaves out a code block opened again", () => {
    expect(join(before, "```html\n", '<link href="https://fonts.googleapis.com/css2?family=Space+Mono">\n', "y".repeat(300))).toBe('+Mono">\n' + "y".repeat(300));
  });
  it("keeps a continuation that starts right where it stopped", () => {
    expect(join(before, "+Grotesk", '">\n</head>\n', "z".repeat(300))).toBe('+Grotesk">\n</head>\n' + "z".repeat(300));
  });
  it("keeps a short continuation at the very end", () => {
    expect(join(before, '+Mono">')).toBe('+Mono">');
  });
  it("keeps a next line that looks like the last one when the answer stopped at a line's end", () => {
    const b = "```html\n<div><div>\n</div>\n";
    expect(join(b, "</div>\n</body>\n")).toBe("</div>\n</body>\n");
  });
  it("skips what was written again from the start", () => {
    const b = "```html\n<!DOCTYPE html>\n<html>\n<head>\n<title>Page about things</title>\n<style>body{margin:0;padding:0}</style>\n<body>\n<p>one</p>\n<p>two</p>";
    const again = "```html\n<!DOCTYPE html>\n<html>\n<head>\n<title>Page about things</title>\n<style>body{margin:0;padding:0}</style>\n<body>\n<p>one</p>\n<p>two</p>\n<p>three</p>\n";
    expect(join(b, ...again.match(/[\s\S]{1,7}/g)!)).toBe("\n<p>three</p>\n");
  });
  it("lets the text through once it can tell", () => {
    const j = joiner("Some words that ended mid");
    expect(j.push("dle of a sentence")).toBe("");
    expect(j.push(" " + "and more ".repeat(40))).not.toBe("");
    expect(j.push(" tail")).toBe(" tail");
  });
});

// ---- The stream ----

const stream = (chunks: UIMessageChunk[]) =>
  new ReadableStream<UIMessageChunk>({
    start(c) {
      for (const x of chunks) c.enqueue(x);
      c.close();
    },
  });
const part = (id: string, text: string, finishReason: string, round0 = false, usage = 10): UIMessageChunk[] => [
  ...(round0 ? [{ type: "start" } as UIMessageChunk] : []),
  { type: "start-step" } as UIMessageChunk,
  { type: "text-start", id } as UIMessageChunk,
  ...(text.match(/[\s\S]{1,9}/g) ?? []).map((d) => ({ type: "text-delta", id, delta: d }) as UIMessageChunk),
  { type: "text-end", id } as UIMessageChunk,
  { type: "finish-step" } as UIMessageChunk,
  { type: "finish", finishReason, messageMetadata: { usage: { inputTokens: usage, outputTokens: usage, totalTokens: 2 * usage }, modelId: "m" } } as UIMessageChunk,
];
async function read(s: ReadableStream<UIMessageChunk>) {
  const out: UIMessageChunk[] = [];
  const r = s.getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) return out;
    out.push(value);
  }
}
const textOf = (cs: UIMessageChunk[]) => {
  const parts = new Map<string, string>();
  const open = new Set<string>();
  for (const c of cs) {
    if (c.type === "text-start") {
      expect(open.has(c.id)).toBe(false);
      open.add(c.id);
      parts.set(c.id, "");
    }
    if (c.type === "text-delta") {
      expect(open.has(c.id)).toBe(true);
      parts.set(c.id, parts.get(c.id)! + c.delta);
    }
    if (c.type === "text-end") {
      expect(open.has(c.id)).toBe(true);
      open.delete(c.id);
    }
  }
  expect(open.size).toBe(0);
  return [...parts.values()];
};

describe("one answer in as many parts as it takes", () => {
  it("passes a whole answer through unchanged", async () => {
    const cs = await read(goOn({ first: stream(part("a", "Hello there.", "stop", true)), next: async () => undefined }));
    expect(textOf(cs)).toEqual(["Hello there."]);
    expect(cs.at(-1)).toMatchObject({ type: "finish", finishReason: "stop" });
    expect(cs.some((c) => c.type === "data-keepgoing")).toBe(false);
  });

  it("goes on in the same text, several times, with nothing lost or repeated", async () => {
    // A file of 60 numbered lines, written in pieces that each stop mid-line; each next piece writes the cut line again.
    const lines = Array.from({ length: 60 }, (_, i) => `  <tr><td>${i + 1}</td><td>${(i + 1) ** 2}</td></tr>`);
    const full = "Here it is:\n```html\n<table>\n" + lines.join("\n") + "\n</table>\n```\nDone.";
    const cuts = [300, 900, 1500, 2100];
    const pieces: { text: string; reason: string }[] = [];
    let at = 0;
    for (const cut of cuts) {
      const lineStart = full.lastIndexOf("\n", at) + 1;
      pieces.push({ text: (pieces.length ? "```html\n" + full.slice(lineStart, cut) : full.slice(0, cut)), reason: "length" });
      at = cut;
    }
    pieces.push({ text: "```html\n" + full.slice(full.lastIndexOf("\n", at) + 1), reason: "stop" });
    const asked: string[] = [];
    const cs = await read(
      goOn({
        first: stream(part("a", pieces[0].text, pieces[0].reason, true)),
        next: async (soFar, round) => {
          asked.push(soFar);
          const p = pieces[round];
          return stream(part("x", p.text, p.reason));
        },
      }),
    );
    expect(textOf(cs)).toEqual([full]);
    expect(asked.map((a) => a.length)).toEqual(cuts);
    expect(cs.filter((c) => c.type === "start").length).toBe(1);
    expect(cs.filter((c) => c.type === "start-step").length).toBe(1);
    expect(cs.filter((c) => c.type === "finish").length).toBe(1);
    const fin = cs.at(-1) as { finishReason: string; messageMetadata: { usage: { totalTokens: number } } };
    expect(fin.finishReason).toBe("stop");
    expect(fin.messageMetadata.usage.totalTokens).toBe(100);
    expect(cs.filter((c) => c.type === "data-keepgoing").at(-1)).toMatchObject({ data: { state: "done", rounds: 4 } });
  });

  it("says why when it can't go on, instead of stopping silently", async () => {
    const cs = await read(goOn({ first: stream(part("a", "Start of a long file", "length", true)), next: async () => stream(part("b", "", "length")), maxRounds: 10 }).pipeThrough(new TransformStream()));
    const text = textOf(cs).join("");
    expect(text).toContain("Stopped here");
    expect(cs.filter((c) => c.type === "data-keepgoing").at(-1)).toMatchObject({ data: { state: "stopped" } });
  });

  it("stops after the most rounds allowed, and says so", async () => {
    let n = 0;
    const cs = await read(goOn({ first: stream(part("a", "word ".repeat(80), "length", true)), next: async () => stream(part("b", `more${n++} `.repeat(80), "length")), maxRounds: 3 }));
    expect(textOf(cs).join("")).toContain("the most one answer is allowed");
    expect(n).toBe(3);
  });

  it("keeps going when the model ran out of room while thinking", async () => {
    const thinking: UIMessageChunk[] = [
      { type: "start" } as UIMessageChunk,
      { type: "start-step" } as UIMessageChunk,
      { type: "reasoning-start", id: "r" } as UIMessageChunk,
      { type: "reasoning-delta", id: "r", delta: "hmm" } as UIMessageChunk,
      { type: "reasoning-end", id: "r" } as UIMessageChunk,
      { type: "finish-step" } as UIMessageChunk,
      { type: "finish", finishReason: "length" } as UIMessageChunk,
    ];
    let got = "?";
    const cs = await read(goOn({ first: stream(thinking), next: async (soFar) => ((got = soFar), stream(part("b", "The answer.", "stop"))) }));
    expect(got).toBe("");
    expect(textOf(cs)).toEqual(["The answer."]);
  });

  it("passes an error through and ends", async () => {
    const cs = await read(goOn({ first: stream([{ type: "start" } as UIMessageChunk, { type: "error", errorText: "boom" } as UIMessageChunk]), next: async () => undefined }));
    expect(cs.some((c) => c.type === "error")).toBe(true);
    expect(cs.at(-1)?.type).toBe("finish");
  });
});

describe("seeing whether a part was refused before it began", () => {
  it("passes a part that writes through whole", async () => {
    const chunks = part("a", "Some text that goes on.", "stop");
    const looked = await beforeText(stream(chunks));
    expect(looked.refused).toBeUndefined();
    expect(await read(looked.stream)).toEqual(chunks);
  });
  it("tells a refusal", async () => {
    const looked = await beforeText(stream([{ type: "start-step" } as UIMessageChunk, { type: "error", errorText: "Assistant response prefill is incompatible" } as UIMessageChunk]));
    expect(looked.refused).toContain("prefill");
  });
});
