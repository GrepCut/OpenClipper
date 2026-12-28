import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const variant = process.argv[2] ?? "fast";
const targetDir = variant === "fast" ? "target-fast" : "target";
if (process.platform === "darwin" && variant === "release") {
  const app = resolve("src-tauri", targetDir, "release", "bundle", "macos", "Open Clipper.app");
  const child = spawn("open", [app], { stdio: "inherit" });
  child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
  child.on("exit", (code) => { process.exitCode = code ?? 1; });
} else {
  await runBinary();
}

async function runBinary() {
  const exe = resolve("src-tauri", targetDir, "release", process.platform === "win32" ? "open-clipper.exe" : "open-clipper");

  if (!existsSync(exe)) {
    console.error(`Missing ${exe}`);
    console.error(
      `Run: npm run tauri:build${variant === "fast" ? ":fast" : ""}`,
    );
    process.exit(1);
  }

  // The app outlives this script, so its output must not go to pipes owned by it.
  const logPath = resolve("src-tauri", targetDir, "release", "preview.log");
  const logFd = openLog(logPath);
  const output = logFd ?? "ignore";
  const child = spawn(exe, [], {
    detached: true,
    stdio: ["ignore", output, output],
  });
  if (logFd !== null) closeSync(logFd);

  await new Promise((resolveDelay) => setTimeout(resolveDelay, 2500));

  if (child.exitCode !== null) {
    console.error(
      `Open Clipper exited immediately (code ${child.exitCode ?? 1}).`,
    );
    const message = logFd === null ? "" : readFileSync(logPath, "utf8").trim();
    if (message) {
      console.error(message);
    }
    process.exit(child.exitCode ?? 1);
  }

  child.unref();
  console.log(`Open Clipper started (${exe}).`);
  if (logFd !== null) console.log(`Logs: ${logPath}`);
}

function openLog(path) {
  try {
    return openSync(path, "w");
  } catch (error) {
    console.warn(`Could not open ${path}, starting without logs: ${error.message}`);
    return null;
  }
}
