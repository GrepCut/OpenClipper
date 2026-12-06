import { existsSync } from "node:fs";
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

  const child = spawn(exe, [], {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  await new Promise((resolveDelay) => setTimeout(resolveDelay, 2500));

  if (child.exitCode !== null) {
    console.error(
      `Open Clipper exited immediately (code ${child.exitCode ?? 1}).`,
    );
    const message = stderr.trim();
    if (message) {
      console.error(message);
    }
    process.exit(child.exitCode ?? 1);
  }

  child.stdout?.resume();
  child.stdout?.unref();
  child.stderr?.unref();
  child.unref();
  console.log(`Open Clipper started (${exe}).`);
}
