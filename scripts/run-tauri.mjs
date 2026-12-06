import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { configureMacBuild } from "./macos-build-env.mjs";

const rootDir = process.cwd();
const mode = process.argv[2];
const mac = process.platform === "darwin";
const windows = process.platform === "win32";
const signedRelease = process.argv.includes("--signed-release");
const masBuild = process.argv.includes("--mas");
const forwardedArgs = process.argv
  .slice(3)
  .filter((arg) => arg !== "--signed-release" && arg !== "--mas");

if (!mode || !["build", "dev"].includes(mode)) {
  console.error("Usage: node scripts/run-tauri.mjs <build|dev> [args...]");
  process.exit(1);
}

function parseEnvFile(filePath) {
  if (!existsSync(filePath)) return {};

  const parsed = {};
  const contents = readFileSync(filePath, "utf8");

  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const equalsIndex = line.indexOf("=");
    if (equalsIndex === -1) continue;

    const key = line.slice(0, equalsIndex).trim();
    let value = line.slice(equalsIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    parsed[key] = value;
  }

  return parsed;
}

const productionEnv = parseEnvFile(resolve(rootDir, ".env.production"));
const localEnv = parseEnvFile(resolve(rootDir, ".env"));
const mergedEnv = {
  ...localEnv,
  ...productionEnv,
  ...process.env,
};

const updaterPubkey = mergedEnv.OPEN_CLIPPER_UPDATER_PUBKEY?.trim();
const updaterEndpoint = mergedEnv.OPEN_CLIPPER_UPDATER_ENDPOINT?.trim();
const hasUpdaterConfig = Boolean(updaterPubkey) && Boolean(updaterEndpoint);

const skipsBundle = forwardedArgs.includes("--no-bundle");

if (masBuild && !mac) {
  console.error("The --mas build is only supported on macOS.");
  process.exit(1);
}
if (masBuild && signedRelease) {
  console.error("Cannot combine --mas with --signed-release.");
  process.exit(1);
}

const publishingBuild = mode === "build" && !skipsBundle && !masBuild && (windows || signedRelease);
const adHocRelease = mac && publishingBuild && process.env.OPEN_CLIPPER_MACOS_AD_HOC === "1";
const appleId = ["APPLE_ID", "APPLE_PASSWORD", "APPLE_TEAM_ID"];
const appleApi = ["APPLE_API_KEY", "APPLE_API_ISSUER", "APPLE_API_KEY_PATH"];

if (publishingBuild) {
  if (!hasUpdaterConfig) {
    console.error(
      "Missing OPEN_CLIPPER_UPDATER_PUBKEY or OPEN_CLIPPER_UPDATER_ENDPOINT in .env/.env.production.",
    );
    process.exit(1);
  }

  const inlinePrivateKey = mergedEnv.TAURI_SIGNING_PRIVATE_KEY?.trim();
  const privateKeyPath = mergedEnv.TAURI_SIGNING_PRIVATE_KEY_PATH?.trim();

  if (!inlinePrivateKey && !privateKeyPath) {
    console.error(
      "Missing TAURI_SIGNING_PRIVATE_KEY or TAURI_SIGNING_PRIVATE_KEY_PATH in .env/.env.production.",
    );
    process.exit(1);
  }
}

if (mac && publishingBuild && !adHocRelease) {
  if (![appleId, appleApi].some((fields) => fields.every((key) => mergedEnv[key]?.trim()))) {
    console.error("Configure Apple notarization credentials for a signed macOS release.");
    process.exit(1);
  }
  if (mergedEnv.APPLE_SIGNING_IDENTITY === "-") {
    console.error("Use a Developer ID Application identity for a signed macOS release.");
    process.exit(1);
  }
}

const preparedReleasePath = resolve(
  rootDir,
  "release_automation",
  "prepared_release.json",
);
const tauriConfigPath = resolve(rootDir, "src-tauri", "tauri.conf.json");

function readJsonIfExists(filePath) {
  if (!existsSync(filePath)) return null;

  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    console.warn(
      `[release] Failed to parse ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

function warnIfReleaseVersionWasNotPrepared() {
  const preparedRelease = readJsonIfExists(preparedReleasePath);
  const tauriConfig = readJsonIfExists(tauriConfigPath);
  const preparedVersion = preparedRelease?.version;
  const manifestVersion = tauriConfig?.version;

  if (!preparedVersion) {
    console.warn(
      "[release] No prepared desktop release metadata found. `npm run tauri:build` is a low-level build; use `npm run release:desktop` for release builds.",
    );
    return;
  }

  if (!manifestVersion || preparedVersion !== manifestVersion) {
    console.warn(
      `[release] Prepared version (${preparedVersion ?? "missing"}) does not match src-tauri/tauri.conf.json (${manifestVersion ?? "missing"}). Release builds should start with \`npm run release:prepare\`.`,
    );
  }
}

const overlay = { bundle: {} };
const childEnv = { ...mergedEnv };
if (windows) {
  childEnv.VCPKG_ROOT ||= "C:\\ffmpeg\\vcpkg";
  childEnv.VCPKG_DEFAULT_TRIPLET ||= "x64-windows-static";
  childEnv.VCPKGRS_TRIPLET ||= childEnv.VCPKG_DEFAULT_TRIPLET;
  childEnv.FFMPEG_DIR ||= resolve(childEnv.VCPKG_ROOT, "installed", childEnv.VCPKG_DEFAULT_TRIPLET);
  childEnv.SHERPA_ONNX_LIB_DIR ||= resolve(rootDir, "third_party", "sherpa-onnx-directml", "install", "lib");
}
if (mac) {
  try {
    const targetFlag = forwardedArgs.find((arg) => arg === "--target" || arg.startsWith("--target="));
    const target = targetFlag === "--target"
      ? forwardedArgs[forwardedArgs.indexOf(targetFlag) + 1]
      : targetFlag?.split("=")[1];
    if (targetFlag && target !== "aarch64-apple-darwin") {
      throw new Error("The macOS build supports aarch64-apple-darwin.");
    }
    if (target) childEnv.OPEN_CLIPPER_CARGO_TARGET = target;
    configureMacBuild(rootDir, childEnv, overlay);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  if (masBuild) {
    overlay.build = {
      ...overlay.build,
      beforeBuildCommand: "npm run build:tauri",
    };
    overlay.bundle.createUpdaterArtifacts = false;
    overlay.bundle.macOS = {
      ...overlay.bundle.macOS,
      signingIdentity: null,
      hardenedRuntime: false,
      files: {
        "MacOS/open-clipper-mcp": null,
      },
    };
    for (const variable of [
      "OPEN_CLIPPER_UPDATER_PUBKEY",
      "OPEN_CLIPPER_UPDATER_ENDPOINT",
      "TAURI_SIGNING_PRIVATE_KEY",
      "TAURI_SIGNING_PRIVATE_KEY_PATH",
      "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
      ...appleId,
      ...appleApi,
      "APPLE_CERTIFICATE",
      "APPLE_CERTIFICATE_PASSWORD",
      "APPLE_SIGNING_IDENTITY",
    ]) {
      delete childEnv[variable];
    }
  } else if (publishingBuild) {
    overlay.bundle.createUpdaterArtifacts = true;
    overlay.bundle.macOS.signingIdentity = adHocRelease ? "-" : null;
    overlay.bundle.macOS.hardenedRuntime = !adHocRelease;
    if (adHocRelease) {
      for (const variable of [...appleId, ...appleApi, "APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD"]) {
        delete childEnv[variable];
      }
      childEnv.APPLE_SIGNING_IDENTITY = "-";
      childEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= "";
    }
  } else {
    delete childEnv.OPEN_CLIPPER_UPDATER_PUBKEY;
    delete childEnv.OPEN_CLIPPER_UPDATER_ENDPOINT;
  }
}
if (hasUpdaterConfig && !masBuild && (!mac || publishingBuild)) {
  overlay.plugins = { updater: { pubkey: updaterPubkey, endpoints: [updaterEndpoint] } };
}

const tauriArgs = [mode, "--config", JSON.stringify(overlay)];
if (masBuild) {
  if (mode === "build") tauriArgs.push("--no-sign");
  tauriArgs.push("--features", "mas");
}
const cargoSeparatorIndex = forwardedArgs.indexOf("--");
if (masBuild) {
  if (cargoSeparatorIndex === -1) {
    tauriArgs.push(...forwardedArgs, "--", "--no-default-features");
  } else {
    tauriArgs.push(
      ...forwardedArgs.slice(0, cargoSeparatorIndex),
      "--",
      "--no-default-features",
      ...forwardedArgs.slice(cargoSeparatorIndex + 1),
    );
  }
} else {
  tauriArgs.push(...forwardedArgs);
}
if (publishingBuild) warnIfReleaseVersionWasNotPrepared();

// Upload only for packaged releases; local preview builds keep their own artifacts.
if ((publishingBuild || masBuild) && childEnv.SENTRY_AUTH_TOKEN?.trim()
  && childEnv.OPEN_CLIPPER_SENTRY_UPLOAD !== "0") {
  childEnv.OPEN_CLIPPER_SENTRY_UPLOAD = "1";
}

for (const key of Object.keys(childEnv)) {
  if (key.startsWith("VITE_")) {
    delete childEnv[key];
  }
}

if (!skipsBundle && (!mac || publishingBuild) && !childEnv.TAURI_SIGNING_PRIVATE_KEY?.trim()) {
  const privateKeyPath = childEnv.TAURI_SIGNING_PRIVATE_KEY_PATH?.trim();
  if (privateKeyPath) {
    if (!existsSync(privateKeyPath)) {
      console.error(`Private key file not found: ${privateKeyPath}`);
      process.exit(1);
    }

    childEnv.TAURI_SIGNING_PRIVATE_KEY = readFileSync(
      privateKeyPath,
      "utf8",
    ).trim();
  }
}

const tauriCliEntrypoint = resolve(
  rootDir,
  "node_modules",
  "@tauri-apps",
  "cli",
  "tauri.js",
);

const result = spawnSync(process.execPath, [tauriCliEntrypoint, ...tauriArgs], {
  cwd: rootDir,
  env: childEnv,
  stdio: "inherit",
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 1);
