import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../release_automation/release_manager.py", import.meta.url));
const [command, ...args] = process.argv.slice(2);
const platformIndex = args.indexOf("--platform");
const platformArgs = platformIndex >= 0 ? args.splice(platformIndex, 2) : [];
const python = process.platform === "win32" ? "python" : "python3";
const result = spawnSync(python, [script, ...platformArgs, command, ...args], { stdio: "inherit" });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
