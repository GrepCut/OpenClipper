import { readFileSync, existsSync } from "node:fs";

// Summarizes which pipeline stages ran on the GPU / Neural Engine (Core ML,
// VideoToolbox) and which fell back to CPU, from a log written by mac-debug.sh.
let file = process.argv[2] ?? "mac-debug-run.txt";
if (!existsSync(file)) {
  console.error(`No log at ${file}. Run: npm run mac:debug`);
  process.exit(1);
}
const lines = readFileSync(file, "utf8").split("\n");
const find = (pattern) => lines.filter((line) => pattern.test(line)).map((line) => line.replace(/^(\[[^\]]*\])+\s*/, "").trim());
const last = (pattern) => find(pattern).at(-1);

const rows = [];
const add = (stage, verdict, detail) => rows.push({ stage, verdict, detail: detail ?? "" });

// ONNX Runtime
const ort = last(/ORT loaded from/);
add("ONNX Runtime", ort ? "loaded" : "NOT SEEN", ort ?? "no model ran through ORT in this session");

// Video decode
const decode = last(/Native analysis decode:/);
const vtUnavailable = last(/VideoToolbox unavailable/);
add("Decode (autoreframe)",
  decode?.includes("VideoToolbox") ? "GPU (VideoToolbox)" : decode ? "CPU" : "NOT RUN",
  vtUnavailable ?? decode ?? "VideoToolbox only handles H.264/HEVC; other codecs decode on CPU");

// Vision models
for (const line of find(/Vision \w+ running on ORT|Face model .* running on ORT/)) {
  const device = /device=(\w+)/.exec(line)?.[1];
  add("Vision model", device === "CoreMl" ? "GPU/ANE (Core ML)" : device === "Cpu" ? "CPU" : device ?? "?", line);
}
for (const line of find(/Vision .* unavailable, falling back to CPU/)) add("Vision model", "CPU (fallback)", line);
const merged = last(/merge complete/);
if (merged) add("Analysis summary", "info", merged);
const noVision = !rows.some((row) => row.stage === "Vision model");
if (noVision) add("Vision model", "NOT RUN", "no autoreframe analysis in this session");

// Active speaker
const speaker = last(/speaker complete/);
for (const line of find(/ORT session .*Core ML/)) {
  add("Active speaker model", line.includes("unavailable") ? "CPU (fallback)" : "GPU/ANE (Core ML)", line);
}
if (speaker) add("Active speaker", speaker.includes("disabled=None") ? "ran" : "disabled", speaker);

// Vocals isolation
const vocalsRuntime = last(/Vocals isolation runtime:/);
const vocalsProbe = last(/Vocals probe:/);
const vocalsFail = last(/Vocals Core ML unavailable/);
if (vocalsRuntime) {
  add("Vocals isolation", /coreml/.test(vocalsRuntime) ? "GPU/ANE (Core ML)" : "CPU",
    [vocalsRuntime, vocalsProbe, vocalsFail].filter(Boolean).join(" | "));
} else add("Vocals isolation", "NOT RUN", "");

// Transcription
const whisperRuntime = last(/Whisper runtime:/);
if (whisperRuntime) {
  add("Whisper", /coreml/.test(whisperRuntime) ? "GPU/ANE (Core ML)" : "CPU",
    [last(/Whisper probe:/), last(/Whisper using CPU/), last(/Whisper .* initialization failed/)].filter(Boolean).join(" | "));
} else add("Whisper", "NOT RUN", "");
const parakeetRuntime = last(/Parakeet runtime:/);
if (parakeetRuntime) {
  add("Parakeet", /coreml/.test(parakeetRuntime) ? "GPU/ANE (Core ML)" : "CPU",
    [last(/Parakeet probe:/), last(/Parakeet .* load failed/)].filter(Boolean).join(" | "));
} else add("Parakeet", "NOT RUN", "");

const errors = find(/\[ERROR\]|\bpanicked\b|ERROR code=/);
const width = Math.max(...rows.map((row) => row.stage.length));
console.log(`\n=== Mac pipeline summary (${file}) ===`);
for (const { stage, verdict, detail } of rows) {
  console.log(`${stage.padEnd(width)}  ${verdict.padEnd(20)}  ${detail}`);
}
if (errors.length) {
  console.log(`\nErrors (${errors.length}), first 5:`);
  for (const line of errors.slice(0, 5)) console.log(`  ${line}`);
}
// Export render (WebCodecs in the webview, reported through frontend_startup_log)
const renders = find(/\[Clipper\] perf render /).map((line) => {
  const id = /perf render (\S+?):/.exec(line)?.[1] ?? "?";
  try { return { id, ...JSON.parse(line.slice(line.indexOf("{"))) }; } catch { return null; }
}).filter(Boolean);
if (renders.length) {
  console.log(`\nExport renders (${renders.length}):`);
  console.log("  format              size        ok  fmts  frames    fps  loop s  decode ms  draw ms  encode ms  finalize ms");
  for (const r of renders) {
    console.log(`  ${r.id.padEnd(18)}  ${String(r.size).padEnd(10)}  ${r.ok ? "y " : "n "}  ${String(r.formats).padStart(4)}  ${String(r.frames).padStart(6)}  ${String(r.fps).padStart(5)}  ${String(r.loopSec).padStart(6)}  ${String(r.decodeWaitMs).padStart(9)}  ${String(r.drawMs).padStart(7)}  ${String(r.encodeWaitMs).padStart(9)}  ${String(r.finalizeMs).padStart(11)}`);
  }
  const writes = find(/\[Clipper\] perf disk write/).map((line) => {
    try { return JSON.parse(line.slice(line.indexOf("{"))); } catch { return null; }
  }).filter(Boolean);
  const writeMs = writes.reduce((sum, w) => sum + w.writeMs, 0);
  const bytes = writes.reduce((sum, w) => sum + w.bytes, 0);
  if (writes.length) console.log(`  disk writes: ${writes.length} files, ${(bytes / 1048576).toFixed(1)} MiB, ${writeMs} ms in IPC`);
} else {
  console.log("\nExport renders: NOT RUN in this session");
}
