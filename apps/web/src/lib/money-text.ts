// Chats turn text between two dollar signs into math, so "$0.003/M reads … $0.048" came out as squashed italics.
// A dollar sign right before an amount is money: it's escaped so it shows as written. Code is left as it is, and
// math that starts with a number ($2^n$, $3x+1$) still works.

const AMOUNT = /(^|[^\\$])\$(?=\d[\d,]*(?:\.\d+)?(?:[kKmMbB](?![a-zA-Z])|[\s/.,;:!?)*_~\-–—]|$))/g;

/** Escapes dollar signs that start an amount, outside code blocks and inline code. */
export function escapeMoney(text: string): string {
  if (!text.includes("$")) return text;
  let inBlock = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
        inBlock = !inBlock;
        return line;
      }
      if (inBlock || !line.includes("$")) return line;
      // Inline code stays as it is: only the parts outside backticks change.
      return line
        .split(/(`+[^`]*`+)/)
        .map((piece, i) => (i % 2 ? piece : piece.replace(AMOUNT, "$1\\$")))
        .join("");
    })
    .join("\n");
}
