import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

export function configureMacBuild(root, env, overlay) {
  if (process.arch !== "arm64") {
    throw new Error("Use a native arm64 version of Node on Apple Silicon.");
  }

  const deps = join(root, "third_party", "macos-arm64");
  if (!existsSync(join(deps, "ready"))) {
    throw new Error("Run npm run setup:macos first.");
  }
  const clang = execFileSync("xcrun", ["--find", "clang"], { encoding: "utf8" }).trim();
  Object.assign(env, {
    PATH: [join(env.CARGO_HOME || join(homedir(), ".cargo"), "bin"), env.PATH].join(delimiter),
    FFMPEG_DIR: join(deps, "ffmpeg"),
    LIBCLANG_PATH: env.LIBCLANG_PATH || resolve(clang, "..", "..", "lib"),
    SHERPA_ONNX_LIB_DIR: join(deps, "sherpa", "lib"),
    MACOSX_DEPLOYMENT_TARGET: "15.5",
  });
  overlay.bundle.resources = { [join(deps, "FFmpeg-LICENSE.txt")]: "FFmpeg-LICENSE.txt" };
  const runtime = join(deps, "runtime");
  overlay.bundle.macOS = {
    ...overlay.bundle.macOS,
    frameworks: readdirSync(runtime)
      .filter((name) => name.endsWith(".dylib"))
      .map((name) => join(runtime, name)),
  };
}
