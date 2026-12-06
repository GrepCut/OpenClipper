import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const scriptsDir = import.meta.dirname;
const root = join(scriptsDir, "..");
const tauriDir = join(root, "src-tauri");
const tauriConfigPath = join(tauriDir, "tauri.conf.json");
const masDir = join(root, "packaging", "mas");
const entitlementsPath = join(masDir, "entitlements.plist");
const lsregisterBin =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

function tryLsregister(args) {
  if (!existsSync(lsregisterBin)) return;
  spawnSync(lsregisterBin, args, { cwd: root, stdio: "ignore" });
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

function run(executable, args, env = process.env) {
  const result = spawnSync(executable, args, { cwd: root, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${executable} ${args[0] ?? ""} failed (${result.signal ?? result.status}).`);
  }
}

function collectDylibs(dir, found = []) {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      collectDylibs(fullPath, found);
    } else if (entry.endsWith(".dylib") || entry.endsWith(".so")) {
      found.push(fullPath);
    }
  }
  return found;
}

function codesign(target, identity, { entitlements, timestamp } = {}) {
  const args = ["--force", "--sign", identity];
  if (timestamp) args.push("--timestamp");
  if (entitlements) args.push("--entitlements", entitlements);
  args.push(target);
  run("codesign", args);
}

function prepareSigningEntitlements(stage, provisioningProfile) {
  const stagedEntitlements = join(stage, "entitlements.plist");
  copyFileSync(entitlementsPath, stagedEntitlements);
  if (!provisioningProfile) return stagedEntitlements;

  const decodedProfile = join(stage, "profile.plist");
  const cms = spawnSync(
    "security",
    ["cms", "-D", "-i", provisioningProfile, "-o", decodedProfile],
    { cwd: root, encoding: "utf8" },
  );
  if (cms.error) throw cms.error;
  if (cms.status !== 0) {
    throw new Error(
      `Failed to decode provisioning profile (${cms.status}): ${cms.stderr?.trim() || "unknown error"}`,
    );
  }

  for (const key of ["com.apple.application-identifier", "com.apple.developer.team-identifier"]) {
    const read = spawnSync(
      "/usr/libexec/PlistBuddy",
      ["-c", `Print :Entitlements:${key}`, decodedProfile],
      { cwd: root, encoding: "utf8" },
    );
    const value = read.status === 0 ? read.stdout.trim() : "";
    if (!value) continue;
    const set = spawnSync(
      "/usr/libexec/PlistBuddy",
      ["-c", `Set :${key} ${value}`, stagedEntitlements],
      { cwd: root, stdio: "ignore" },
    );
    if (set.status !== 0) {
      run("/usr/libexec/PlistBuddy", ["-c", `Add :${key} string ${value}`, stagedEntitlements]);
    }
  }

  return stagedEntitlements;
}

function buildMas() {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error("The Mac App Store release requires an Apple Silicon (arm64) macOS host.");
  }

  const { values } = parseArgs({
    options: {
      "local-sandbox": { type: "boolean", default: false },
      "build-number": { type: "string" },
      "skip-build": { type: "boolean", default: false },
    },
  });

  const localSandbox = Boolean(values["local-sandbox"]);
  const mergedEnv = {
    ...parseEnvFile(resolve(root, ".env")),
    ...parseEnvFile(resolve(root, ".env.production")),
    ...process.env,
  };

  if (!existsSync(entitlementsPath)) {
    throw new Error(`Missing MAS entitlements file: ${entitlementsPath}`);
  }

  const tauriConfig = JSON.parse(readFileSync(tauriConfigPath, "utf8"));
  const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const cargoToml = readFileSync(join(tauriDir, "Cargo.toml"), "utf8");
  const cargoVersion = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  const { version, productName } = tauriConfig;

  if (version !== packageJson.version || version !== cargoVersion) {
    throw new Error("App versions disagree across package.json, Cargo.toml, and tauri.conf.json.");
  }

  const appSigningIdentity = localSandbox
    ? mergedEnv.APPLE_MAS_LOCAL_SIGNING_IDENTITY?.trim() || "-"
    : mergedEnv.APPLE_MAS_APP_SIGNING_IDENTITY?.trim();
  const installerSigningIdentity = mergedEnv.APPLE_MAS_INSTALLER_SIGNING_IDENTITY?.trim();
  const provisioningProfile = mergedEnv.APPLE_MAS_PROVISIONING_PROFILE?.trim();
  const buildNumber = values["build-number"]?.trim() || mergedEnv.APPLE_MAS_BUILD_NUMBER?.trim();

  if (!localSandbox) {
    if (!appSigningIdentity) {
      throw new Error(
        "Missing APPLE_MAS_APP_SIGNING_IDENTITY (e.g. 'Apple Distribution: ...'). Use --local-sandbox for unsigned local sandbox testing.",
      );
    }
    if (!installerSigningIdentity) {
      throw new Error(
        "Missing APPLE_MAS_INSTALLER_SIGNING_IDENTITY (e.g. '3rd Party Mac Developer Installer: ...').",
      );
    }
    if (!provisioningProfile || !existsSync(provisioningProfile)) {
      throw new Error(
        `Missing or unreadable APPLE_MAS_PROVISIONING_PROFILE: ${provisioningProfile || "(unset)"}`,
      );
    }
  }

  const targetDir = resolve(tauriDir, mergedEnv.CARGO_TARGET_DIR || "target");
  const builtAppPath = join(targetDir, "release", "bundle", "macos", `${productName}.app`);

  if (!values["skip-build"]) {
    const buildEnv = {
      ...mergedEnv,
      CARGO_TARGET_DIR: targetDir,
      ...(localSandbox ? { OPEN_CLIPPER_SENTRY_UPLOAD: "0" } : {}),
    };
    run(process.execPath, [join(scriptsDir, "run-tauri.mjs"), "build", "--mas"], buildEnv);
  }

  if (!existsSync(builtAppPath)) {
    throw new Error(`Expected built app bundle not found: ${builtAppPath}`);
  }

  const outDir = join(masDir, "out");
  mkdirSync(outDir, { recursive: true });
  const stage = mkdtempSync(join(outDir, ".stage-"));

  try {
    const stagedApp = join(stage, `${productName}.app`);
    cpSync(builtAppPath, stagedApp, { recursive: true });

    const leakedMcpBinary = join(stagedApp, "Contents", "MacOS", "open-clipper-mcp");
    if (existsSync(leakedMcpBinary)) {
      rmSync(leakedMcpBinary, { force: true });
    }

    const leakedYoutubeResources = join(
      stagedApp,
      "Contents",
      "Resources",
      "resources",
      "youtube-import",
    );
    if (existsSync(leakedYoutubeResources)) {
      throw new Error(`Unexpected youtube-import resources found in MAS bundle: ${leakedYoutubeResources}`);
    }

    const infoPlist = join(stagedApp, "Contents", "Info.plist");
    if (buildNumber) {
      run("/usr/libexec/PlistBuddy", ["-c", `Set :CFBundleVersion ${buildNumber}`, infoPlist]);
    }
    const setEncryption = spawnSync(
      "/usr/libexec/PlistBuddy",
      ["-c", "Set :ITSAppUsesNonExemptEncryption false", infoPlist],
      { cwd: root, stdio: "ignore" },
    );
    if (setEncryption.status !== 0) {
      run("/usr/libexec/PlistBuddy", [
        "-c",
        "Add :ITSAppUsesNonExemptEncryption bool false",
        infoPlist,
      ]);
    }

    if (!localSandbox && provisioningProfile) {
      copyFileSync(provisioningProfile, join(stagedApp, "Contents", "embedded.provisionprofile"));
    }

    // Ensure every file/dir inside the bundle is readable by non-root users (App Store 90255).
    run("chmod", ["-R", "a+rX,go-w", stagedApp]);

    const signingEntitlements = prepareSigningEntitlements(
      stage,
      localSandbox ? null : provisioningProfile,
    );

    const useTimestamp = appSigningIdentity !== "-";
    const dylibs = collectDylibs(join(stagedApp, "Contents", "Frameworks"));
    for (const library of dylibs) {
      codesign(library, appSigningIdentity, { timestamp: useTimestamp });
    }

    codesign(stagedApp, appSigningIdentity, {
      entitlements: signingEntitlements,
      timestamp: useTimestamp,
    });

    run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", stagedApp]);

    if (localSandbox) {
      const localAppOut = join(outDir, `${productName}.app`);
      rmSync(localAppOut, { recursive: true, force: true });
      renameSync(stagedApp, localAppOut);
      // Avoid duplicate unsigned bundle in Launch Services claiming openclipper://
      tryLsregister(["-u", builtAppPath]);
      if (!values["skip-build"]) {
        rmSync(builtAppPath, { recursive: true, force: true });
      }
      tryLsregister(["-f", localAppOut]);
      console.log(`\nLocal App Sandbox test bundle: ${localAppOut}`);
      console.log("Inspect entitlements: codesign -d --entitlements - --xml \"" + localAppOut + "\"");
      return;
    }

    const pkgPath = join(outDir, `OpenClipper_${version}_arm64.pkg`);
    const stagedPkg = join(stage, `OpenClipper_${version}_arm64.pkg`);
    run("xcrun", [
      "productbuild",
      "--component",
      stagedApp,
      "/Applications",
      "--sign",
      installerSigningIdentity,
      stagedPkg,
    ]);
    run("pkgutil", ["--check-signature", stagedPkg]);
    renameSync(stagedPkg, pkgPath);
    console.log(`\nMac App Store package: ${pkgPath}`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

try {
  buildMas();
} catch (error) {
  console.error(`[release:mas] ${error.message}`);
  process.exitCode = 1;
}
