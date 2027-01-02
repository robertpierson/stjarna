// Prints the llama.cpp server build Stjarna's desktop app would download for a Linux PC, picked by the app's own code.
import { pickRelease } from "../../apps/desktop/src/engine-core.mjs";

const res = await fetch("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10", {
  headers: { accept: "application/vnd.github+json", ...(process.env.GH_TOKEN ? { authorization: `Bearer ${process.env.GH_TOKEN}` } : {}) },
});
const { rel, files } = pickRelease(await res.json(), "linux", "x64", "cpu");
if (!rel) throw new Error("No Linux build found");
console.log(`${files[0].browser_download_url} ${files[0].name}`);
