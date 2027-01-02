// A model on this PC has a small memory (the engine gives it 16k or 32k tokens), and the answer itself has to fit in it
// too. A long answer, like a whole web page, can fill it while the model is still writing: the engine then stops the
// answer where it is and says so ("length"). Left alone, the chat would end there, mid-line, with nothing said.
//
// Instead, Stjarna makes room and lets the model carry on with the same answer, as many times as it takes:
//   1. The answer so far stays on screen. What's sent back to the model is the request, the start of the answer and as
//      much of its end as fits, so even an answer far longer than the model's memory can keep going.
//   2. The model is asked to go on from the exact spot where it stopped.
//   3. What comes back is joined onto the same text, with anything it repeated left out, so a code block stays one block.
//   4. If it truly can't go on, it says why instead of stopping silently.

import type { UIMessageChunk } from "ai";

/** A cut answer goes on at most this many times. Each time adds a screen or more of text, so this is hours of writing. */
export const MAX_ROUNDS = 60;
/** Two rounds in a row that add almost nothing mean the model is stuck: stop and say so. */
const STUCK_LETTERS = 20;

// ---- Where the answer stopped ----

/** The code block the answer is inside when it stopped ("html", or "" for a block with no language), if any. */
export function openFence(text: string): string | undefined {
  let open: string | undefined;
  for (const line of text.split("\n")) {
    const m = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(line);
    if (!m) continue;
    open = open === undefined ? m[2] : undefined;
  }
  return open;
}

/** Where the open code block's content starts (just after its opening line). */
function blockStart(text: string): number {
  let at = 0;
  let open = false;
  let pos = 0;
  for (const line of text.split("\n")) {
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
      open = !open;
      if (open) at = pos + line.length + 1;
    }
    pos += line.length + 1;
  }
  return open ? at : 0;
}

const OMIT = (n: number) => `\n[… ${n} letters of this answer are already written here and shown to the person …]\n`;

/** The answer so far, as the model gets it back: all of it when it fits, otherwise its start and as much of its end as fits. */
export function answerSoFar(text: string, letters: number): string {
  if (text.length <= letters) return text;
  const head = Math.min(1200, Math.floor(letters * 0.15));
  const tail = Math.max(400, letters - head - 120);
  return text.slice(0, head) + OMIT(text.length - head - tail) + text.slice(text.length - tail);
}

/** What the model is told when its answer was cut. */
export function goOnNote(soFar: string, request: string): string {
  const fence = openFence(soFar);
  const request_ = request.length > 1500 ? `${request.slice(0, 1500)}…` : request;
  if (!soFar.trim()) {
    return [
      "You ran out of room while thinking, before you wrote any answer.",
      "Write the answer now. Don't think it through again; start the answer straight away.",
      request_ ? `The request was:\n${request_}` : "",
    ].filter(Boolean).join("\n\n");
  }
  const last = soFar.slice(-160);
  return [
    "Your answer above was cut off because your memory filled up. The part already written is saved and shown to the person.",
    "Continue the answer from the exact character where it stopped. Don't repeat anything already written, don't add an introduction or a note about continuing, and don't start over.",
    fence !== undefined
      ? `You stopped inside a code block${fence ? ` (${fence})` : ""} that is still open. Go on with the code itself: don't open a new code block.`
      : "",
    "If the last line was cut in the middle, you may write that one line again in full; it will be joined without a repeat.",
    `The answer ends with these characters:\n<<<${last}>>>`,
    request_ ? `The request was:\n${request_}` : "",
  ].filter(Boolean).join("\n\n");
}

// ---- Joining the next part onto the text ----

/**
 * Joins the start of a continuation onto the text so far: what the model repeated (the last line written again, or the
 * whole thing from the start) is left out, and so is a code block it opened again.
 * `push` returns what to add now; it holds the first letters back until it can tell.
 */
export function joiner(before: string) {
  const fence = openFence(before);
  const tailLine = before.slice(before.lastIndexOf("\n") + 1);
  // Where what's being written began: the open code block's first line, or the answer's.
  const begin = (fence === undefined ? before : before.slice(blockStart(before))).trimStart().slice(0, 48);
  const anchor = before.slice(-60);
  let buf = "";
  let decided = false;

  const decide = (final: boolean): string | undefined => {
    let s = buf;
    // A code block opened again, right at the start.
    if (fence !== undefined) s = s.replace(/^\s*(`{3,}|~{3,})[\w+#.-]*[ \t]*\n/, "");
    // The last letters written again at the start: most often the cut line written again in full. When the answer
    // stopped in the middle of a line, the repeat has to cover that whole piece of line; when it stopped at a line's
    // end, a long repeat is needed, so a next line that happens to look like the last one isn't lost.
    const least = tailLine.length ? Math.max(4, tailLine.length) : 40;
    for (const t of [s, s.replace(/^[ \t]+/, "")]) {
      for (let k = Math.min(before.length, t.length, 2000); k >= least; k--) {
        if (before.endsWith(t.slice(0, k))) return t.slice(k);
      }
    }
    // The cut line written again with a different indent.
    const bare = tailLine.trim();
    if (bare.length >= 12 && s.trimStart().startsWith(bare)) return s.trimStart().slice(bare.length);
    // Started over from the beginning: wait until it reaches the spot where it stopped, and go on from there.
    const lead = s.trimStart();
    const restart = begin.length >= 16 && lead.length > 0 && (lead.length >= begin.length ? lead.startsWith(begin) : begin.startsWith(lead));
    if (restart) {
      const at = anchor.length >= 20 ? s.indexOf(anchor) : -1;
      if (at >= 0) return s.slice(at + anchor.length);
      if (!final && s.length < 24_000) return undefined;
      return final ? "" : s;
    }
    return final || s.length >= 240 ? s : undefined;
  };

  return {
    push(delta: string): string {
      if (decided) return delta;
      buf += delta;
      const out = decide(false);
      if (out === undefined) return "";
      decided = true;
      return out;
    },
    end(): string {
      if (decided) return "";
      decided = true;
      return decide(true) ?? "";
    },
  };
}

// ---- The stream ----

type Chunk = UIMessageChunk;
type Usage = { inputTokens?: number; outputTokens?: number; totalTokens?: number; [k: string]: unknown };

export interface KeepGoing {
  /** The first answer, as UI chunks (with its start and finish). */
  first: ReadableStream<Chunk>;
  /**
   * The next part of a cut answer, as UI chunks, given the whole answer so far. Return undefined when it can't go on.
   * `round` counts from 1.
   */
  next: (soFar: string, round: number) => Promise<ReadableStream<Chunk> | undefined>;
  maxRounds?: number;
}

const sumUsage = (a: Usage | undefined, b: Usage | undefined): Usage | undefined => {
  if (!a) return b;
  if (!b) return a;
  const add = (k: "inputTokens" | "outputTokens" | "totalTokens") => (typeof a[k] === "number" || typeof b[k] === "number" ? (Number(a[k]) || 0) + (Number(b[k]) || 0) : undefined);
  return { ...b, inputTokens: add("inputTokens"), outputTokens: add("outputTokens"), totalTokens: add("totalTokens") };
};

/** Shows where the answer stands while it's being continued, and how often it was, in the message itself. */
const status = (state: "compacting" | "done" | "stopped", rounds: number, why?: string): Chunk =>
  ({ type: "data-keepgoing", id: "keepgoing", data: { state, rounds, ...(why ? { why } : {}) } }) as Chunk;

/**
 * One answer made of as many parts as it takes: each time the model stops because its memory filled ("length"), the
 * next part is asked for and joined onto the same text. Everything else passes through as it came.
 */
export function goOn({ first, next, maxRounds = MAX_ROUNDS }: KeepGoing): ReadableStream<Chunk> {
  return new ReadableStream<Chunk>({
    async start(out) {
      const emit = (c: Chunk) => out.enqueue(c);
      let text = ""; // the answer's text so far, across every part
      let openId: string | undefined; // the text part still open for the next part to go on in
      let usage: Usage | undefined;
      let metadata: Record<string, unknown> | undefined;
      let finishReason: string | undefined;
      let rounds = 0;
      let stuck = 0;
      let stopped = false;
      let stream: ReadableStream<Chunk> | undefined = first;

      while (stream) {
        const round = rounds;
        const held: Chunk[] = []; // a text-end or finish-step at the very end: held until it's known whether the text goes on
        let join = round > 0 && openId ? joiner(text) : undefined;
        let firstText = true;
        let added = 0;
        let ended = false;
        finishReason = undefined;
        const ids = new Map<string, string>();
        const flush = () => {
          for (const h of held.splice(0)) {
            if (h.type === "text-end" && h.id === openId) openId = undefined;
            emit(h);
          }
        };
        const write = (id: string, delta: string) => {
          if (!delta) return;
          text += delta;
          added += delta.length;
          emit({ type: "text-delta", id, delta } as Chunk);
        };

        const reader = stream.getReader();
        try {
          for (;;) {
            const { done, value: c } = await reader.read();
            if (done) break;
            switch (c.type) {
              case "start":
                if (round === 0) emit(c);
                break;
              case "start-step":
                if (round === 0) emit(c);
                else if (!openId) emit(c);
                break;
              case "text-start": {
                flush();
                if (round > 0 && firstText && openId) {
                  ids.set(c.id, openId); // the next part goes on in the same text
                } else {
                  const id = round > 0 ? `k${round}-${c.id}` : c.id;
                  ids.set(c.id, id);
                  emit({ ...c, id });
                  openId = id;
                  join = undefined;
                }
                firstText = false;
                break;
              }
              case "text-delta": {
                const id = ids.get(c.id) ?? c.id;
                write(id, join && id === openId ? join.push(c.delta) : c.delta);
                break;
              }
              case "text-end": {
                const id = ids.get(c.id) ?? c.id;
                if (join && id === openId) write(id, join.end());
                join = undefined;
                held.push({ ...c, id });
                break;
              }
              case "finish-step":
                held.push(c);
                break;
              case "finish":
                finishReason = c.finishReason;
                if (c.messageMetadata && typeof c.messageMetadata === "object") {
                  const m = c.messageMetadata as Record<string, unknown>;
                  usage = sumUsage(usage, m.usage as Usage | undefined);
                  metadata = { ...m, ...(usage ? { usage } : {}) };
                }
                break;
              case "message-metadata":
                flush();
                emit(c);
                break;
              case "error":
                flush();
                emit(c);
                ended = true;
                break;
              case "abort":
                flush();
                emit(c);
                ended = true;
                break;
              default:
                // Reasoning, tools, sources, files, data: as they came (a part asked for again keeps to its text).
                if (round > 0 && (c.type.startsWith("reasoning") || c.type.startsWith("tool-"))) break;
                flush();
                emit(c);
            }
          }
        } catch (e) {
          flush();
          emit({ type: "error", errorText: e instanceof Error ? e.message : String(e) } as Chunk);
          ended = true;
        } finally {
          reader.releaseLock();
        }
        if (join && openId) write(openId, join.end());

        stream = undefined;
        if (ended) break;
        if (finishReason !== "length") {
          flush();
          break;
        }
        // The memory filled in the middle of the answer.
        stuck = round > 0 && added < STUCK_LETTERS ? stuck + 1 : 0;
        const why = rounds >= maxRounds ? `It filled the model's memory ${rounds} times, the most one answer is allowed.` : stuck >= 2 ? "The model stopped making progress after its memory filled." : undefined;
        if (why) {
          flush();
          finishReason = "length";
          const id = `k${round}-note`;
          emit({ type: "text-start", id } as Chunk);
          emit({ type: "text-delta", id, delta: `\n\n*Stopped here. ${why} Send "go on" to continue.*` } as Chunk);
          emit({ type: "text-end", id } as Chunk);
          emit(status("stopped", rounds, why));
          stopped = true;
          break;
        }
        // Keep the text open (the held text-end and finish-step are dropped) and ask for what comes next.
        held.length = 0;
        rounds++;
        emit(status("compacting", rounds));
        try {
          stream = await next(text, rounds);
        } catch (e) {
          stream = undefined;
          emit({ type: "error", errorText: e instanceof Error ? e.message : String(e) } as Chunk);
        }
        if (!stream) {
          if (openId) emit({ type: "text-end", id: openId } as Chunk);
          openId = undefined;
          stopped = true;
          emit(status("stopped", rounds, "The model couldn't be asked to go on."));
        }
      }

      if (openId) {
        // A text part was left open (the last part couldn't start): close it so the message is whole.
        emit({ type: "text-end", id: openId } as Chunk);
        openId = undefined;
      }
      if (rounds > 0 && !stopped) emit(status("done", rounds));
      emit({ type: "finish", ...(finishReason ? { finishReason } : {}), ...(metadata ? { messageMetadata: metadata } : {}) } as Chunk);
      out.close();
    },
  });
}

/**
 * Reads a part's stream up to its first text (or its end) without losing anything, to see whether it was refused
 * before it began. `refused` is the error text if it ended in an error with no text first.
 */
export async function beforeText(stream: ReadableStream<Chunk>): Promise<{ refused?: string; stream: ReadableStream<Chunk> }> {
  const reader = stream.getReader();
  const seen: Chunk[] = [];
  let done = false;
  for (;;) {
    const r = await reader.read();
    if (r.done) {
      done = true;
      break;
    }
    seen.push(r.value);
    if (r.value.type === "text-delta" || r.value.type === "finish") break;
    if (r.value.type === "error") {
      reader.releaseLock();
      return { refused: r.value.errorText, stream: replay(seen, undefined) };
    }
  }
  return { stream: replay(seen, done ? undefined : reader) };
}
function replay(seen: Chunk[], rest: ReadableStreamDefaultReader<Chunk> | undefined): ReadableStream<Chunk> {
  return new ReadableStream<Chunk>({
    start(c) {
      for (const x of seen) c.enqueue(x);
      if (!rest) c.close();
    },
    async pull(c) {
      if (!rest) return;
      const r = await rest.read();
      if (r.done) c.close();
      else c.enqueue(r.value);
    },
    cancel(reason) {
      return rest?.cancel(reason);
    },
  });
}
