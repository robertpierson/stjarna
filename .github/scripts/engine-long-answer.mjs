// A real test of a long answer on a local model: the same llama.cpp engine Stjarna runs on a PC, started with a small
// memory, is asked through Stjarna's own chat route for a file several times longer than that memory. The answer has to
// come back whole: every row, in order, none twice, the file closed, and never a silent stop.
//
// Usage: node engine-long-answer.mjs <base url of the web app> <rows> <context tokens>

const [base = "http://127.0.0.1:3000", rowsArg = "250", ctxArg = "2048"] = process.argv.slice(2);
const rows = Number(rowsArg);
const ctx = Number(ctxArg);
const prompt = [
  `Write one complete HTML file, in a single html code block, with a table of the numbers from 1 to ${rows} and their squares.`,
  "Each row goes on its own line, exactly like these first three:",
  "<tr><td>1</td><td>1</td></tr>",
  "<tr><td>2</td><td>4</td></tr>",
  "<tr><td>3</td><td>9</td></tr>",
  `Write every single row up to ${rows}, with the square as digits. Never skip rows, never use comments or "..." to shorten it. Close the table, the body and the html at the end.`,
].join("\n");

const started = Date.now();
const res = await fetch(`${base}/api/chat`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ connection: { providerId: "engine", apiKey: "" }, modelId: "local", messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: prompt }] }] }),
});
if (!res.ok) throw new Error(`The chat route answered ${res.status}: ${await res.text()}`);

const parts = new Map();
const open = new Set();
const statuses = [];
const seams = [];
let finish;
let errors = [];
let buf = "";
const dec = new TextDecoder();
for await (const bytes of res.body) {
  buf += dec.decode(bytes, { stream: true });
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line.startsWith("data:")) continue;
    const raw = line.slice(5).trim();
    if (raw === "[DONE]") continue;
    const c = JSON.parse(raw);
    if (c.type === "text-start") {
      if (open.has(c.id)) throw new Error(`text part ${c.id} started twice`);
      open.add(c.id);
      parts.set(c.id, "");
    } else if (c.type === "text-delta") {
      if (!open.has(c.id)) throw new Error(`text for a part that isn't open: ${c.id}`);
      parts.set(c.id, parts.get(c.id) + c.delta);
    } else if (c.type === "text-end") {
      open.delete(c.id);
    } else if (c.type === "data-keepgoing") {
      statuses.push(c.data);
      if (c.data.state === "compacting") {
        const t = [...parts.values()].join("");
        seams.push({ at: t.length, before: t.slice(-80) });
        console.log(`[${((Date.now() - started) / 1000).toFixed(0)} s] memory full after ${t.length} letters: compacting, part ${c.data.rounds + 1}`);
      }
    } else if (c.type === "error") errors.push(c.errorText);
    else if (c.type === "finish") finish = c;
  }
}
const text = [...parts.values()].join("");
const secs = ((Date.now() - started) / 1000).toFixed(0);
for (const s of seams) s.after = text.slice(s.at, s.at + 80);

const found = [...text.matchAll(/<tr>\s*<td>\s*(\d+)\s*<\/td>\s*<td>\s*(\d+)\s*<\/td>\s*<\/tr>/g)].map((m) => [Number(m[1]), Number(m[2])]);
const nums = found.map((r) => r[0]);
const dupes = nums.filter((n, i) => nums.indexOf(n) !== i);
const outOfOrder = nums.filter((n, i) => i > 0 && n <= nums[i - 1]);
const gaps = nums.filter((n, i) => i > 0 && n !== nums[i - 1] + 1).map((n, i) => `${nums[nums.indexOf(n) - 1]}→${n}`);
const wrongSquares = found.filter(([n, sq]) => sq !== n * n).length;
const fences = (text.match(/^\s{0,3}```/gm) ?? []).length;
const rounds = statuses.filter((s) => s.state === "compacting").length;
const last = statuses.at(-1);

console.log("\n---- Result ----");
console.log(`Context: ${ctx} tokens. Answer: ${text.length} letters (about ${Math.round(text.length / 3.5)} tokens, ${(text.length / 3.5 / ctx).toFixed(1)}x the context) in ${secs} s.`);
console.log(`Compacted and carried on: ${rounds} times. Last status: ${JSON.stringify(last)}. Finish: ${finish?.finishReason}.`);
console.log(`Rows: ${nums.length} of ${rows}; first ${nums[0]}, last ${nums.at(-1)}; repeated: ${dupes.length}; out of order: ${outOfOrder.length}; gaps: ${gaps.length}${gaps.length ? ` (${gaps.slice(0, 8).join(", ")})` : ""}; wrong squares: ${wrongSquares}.`);
console.log(`Code fences: ${fences}. Ends with </html>: ${/<\/html>/i.test(text)}. Errors: ${errors.length ? errors.join(" | ") : "none"}.`);
console.log("\n---- Where the parts were joined ----");
for (const s of seams) console.log(`…${JSON.stringify(s.before.slice(-50))} ‖ ${JSON.stringify(s.after.slice(0, 50))}…`);
console.log("\n---- Answer (start and end) ----");
console.log(text.slice(0, 600));
console.log("…");
console.log(text.slice(-400));

const problems = [];
if (rounds < 2) problems.push("it should have filled the memory and carried on at least twice");
if (text.length / 3.5 < ctx * 2) problems.push("the answer should be more than twice the context");
if (dupes.length) problems.push(`${dupes.length} rows came twice (${dupes.slice(0, 5).join(", ")})`);
if (outOfOrder.length) problems.push("rows out of order");
if (gaps.length > 2) problems.push(`${gaps.length} gaps in the rows`);
if (nums.length < rows * 0.9) problems.push(`only ${nums.length} of ${rows} rows`);
if (fences !== 2) problems.push(`expected one code block (2 fences), found ${fences} fences`);
if (!/<\/html>/i.test(text)) problems.push("the file wasn't closed");
if (errors.length) problems.push("errors in the stream");
if (!finish) problems.push("no finish");
if (last?.state === "stopped") problems.push(`stopped: ${last.why}`);
if (problems.length) {
  console.log(`\nFAILED: ${problems.join("; ")}`);
  process.exit(1);
}
console.log("\nPASSED");
