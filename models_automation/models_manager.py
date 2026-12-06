#!/usr/bin/env python3
"""Prepare a verified R2 mirror for Open Clipper model assets."""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parent.parent
AUTOMATION_DIR = Path(__file__).resolve().parent
MODEL_ROOT = ROOT / "public" / "models"
MANIFEST_PATH = AUTOMATION_DIR / "model-manifest.json"
PREPARED_PATH = AUTOMATION_DIR / "prepared_models.json"
HISTORY_PATH = AUTOMATION_DIR / "models_history.json"
MIRROR_ROOT = AUTOMATION_DIR / "r2_mirror"
MACOS_MIRROR_ROOT = AUTOMATION_DIR / "r2_mirror_macos" / "v1"
ACTIVE_ROOT = MIRROR_ROOT / "v1"
ROLLBACK_ROOT = MIRROR_ROOT / "_rollback" / "previous"

# Only browser/Tauri download-on-demand assets belong in the CDN. Native
# clipper-vision models are deliberately bundled under src-tauri/resources.
MODEL_DIRECTORIES = (
    "nemo-parakeet-tdt-0.6b-v3-int8",
    "uvr-mdx-net-voc-ft",
    "whisper-large-v3-turbo-dml",
)
# Platform-only assets (Core ML packages), same layout as the CDN:
# public/models/macos/<model>/ -> v1/models/macos/<model>/. They can only be
# generated on a Mac, so `prepare` keeps their published manifest entries when
# the sources are absent, and `prepare-macos` publishes them on their own.
MACOS_DIRECTORIES = (
    "macos/nemo-parakeet-tdt-0.6b-v3-int8",
    "macos/uvr-mdx-net-voc-ft",
    "macos/whisper-large-v3-turbo-dml",
)
MACOS_PREFIX = "models/macos/"
EXCLUDED_PARTS = {"test_wavs"}
EXCLUDED_NAMES = {".gitkeep", "README.md", ".DS_Store"}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_json_if_changed(path: Path, value: Any) -> None:
    content = json.dumps(value, indent=2, ensure_ascii=False) + "\n"
    if path.is_file() and path.read_text(encoding="utf-8") == content:
        return
    # Keep the file's line endings so Windows and macOS runs diff cleanly.
    newline = "\r\n" if path.is_file() and b"\r\n" in path.read_bytes() else "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8", newline=newline)


def has_sources(relative_dir: str) -> bool:
    source_dir = MODEL_ROOT / relative_dir
    return source_dir.is_dir() and any(
        path.is_file() and path.name not in EXCLUDED_NAMES for path in source_dir.rglob("*")
    )


def collect_files(directories: tuple[str, ...] = MODEL_DIRECTORIES) -> list[tuple[Path, str]]:
    collected: dict[str, Path] = {}
    for relative_dir in directories:
        source_dir = MODEL_ROOT / relative_dir
        if not has_sources(relative_dir):
            raise RuntimeError(f"Missing required model source: {source_dir}")
        for source in sorted(path for path in source_dir.rglob("*") if path.is_file()):
            relative = source.relative_to(MODEL_ROOT)
            if source.name in EXCLUDED_NAMES or EXCLUDED_PARTS.intersection(relative.parts):
                continue
            remote = f"models/{relative.as_posix()}"
            previous = collected.get(remote)
            if previous and sha256_file(previous) != sha256_file(source):
                raise RuntimeError(f"Conflicting sources for CDN path {remote}")
            collected[remote] = source
    return [(source, remote) for remote, source in sorted(collected.items())]


def build_manifest(
    files: list[tuple[Path, str]], kept: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    entries = [
        {"path": remote, "size": source.stat().st_size, "sha256": sha256_file(source)}
        for source, remote in files
    ] + (kept or [])
    entries.sort(key=lambda entry: entry["path"])
    return {"version": 1, "totalSize": sum(entry["size"] for entry in entries), "files": entries}


def published_entries(prefixes: tuple[str, ...]) -> list[dict[str, Any]]:
    """Entries of the committed manifest under `prefixes` (already on the CDN)."""
    if not MANIFEST_PATH.is_file():
        return []
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    return [entry for entry in manifest["files"] if entry["path"].startswith(prefixes)]


def manifest_hash(manifest: dict[str, Any]) -> str:
    payload = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(payload).hexdigest()


def generate_manifest() -> tuple[list[tuple[Path, str]], dict[str, Any]]:
    present = tuple(d for d in MACOS_DIRECTORIES if has_sources(d))
    absent = tuple(f"models/{d}/" for d in MACOS_DIRECTORIES if d not in present)
    files = collect_files(MODEL_DIRECTORIES + present)
    manifest = build_manifest(files, published_entries(absent) if absent else None)
    write_json_if_changed(MANIFEST_PATH, manifest)
    return files, manifest


def load_json(path: Path, description: str) -> dict[str, Any]:
    if not path.is_file():
        raise RuntimeError(f"{description} not found: run `npm run models:prepare` first.")
    return json.loads(path.read_text(encoding="utf-8"))


def command_manifest(_: argparse.Namespace) -> None:
    files, manifest = generate_manifest()
    print(f"Model manifest: {len(files)} files, {manifest['totalSize']} bytes -> {MANIFEST_PATH}")


def command_prepare(_: argparse.Namespace) -> None:
    files, manifest = generate_manifest()
    prepared = {
        "schemaVersion": 1,
        "preparedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "manifestSha256": manifest_hash(manifest),
        "fileCount": len(files),
        "totalSize": manifest["totalSize"],
    }
    write_json_if_changed(PREPARED_PATH, prepared)
    print(f"Prepared {prepared['fileCount']} model files ({prepared['totalSize']} bytes).")


def verify_prepared() -> tuple[list[tuple[Path, str]], dict[str, Any], dict[str, Any]]:
    prepared = load_json(PREPARED_PATH, "Prepared model set")
    files, manifest = generate_manifest()
    if prepared.get("manifestSha256") != manifest_hash(manifest):
        raise RuntimeError("Model sources changed after prepare; run `npm run models:prepare` again.")
    return files, manifest, prepared


def command_verify(_: argparse.Namespace) -> None:
    files, manifest, _ = verify_prepared()
    print(f"Verified {len(files)} files and SHA-256 manifest ({manifest_hash(manifest)}).")


def copy_model_set(destination: Path, files: list[tuple[Path, str]], manifest: dict[str, Any]) -> None:
    if destination.exists():
        shutil.rmtree(destination)
    destination.mkdir(parents=True)
    for source, remote in files:
        target = destination / remote
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
    write_json_if_changed(destination / "model-manifest.json", manifest)


def command_promote(_: argparse.Namespace) -> None:
    files, manifest, prepared = verify_prepared()
    next_root = MIRROR_ROOT / "v1.next"
    copy_model_set(next_root, files, manifest)
    ROLLBACK_ROOT.parent.mkdir(parents=True, exist_ok=True)
    if ROLLBACK_ROOT.exists():
        shutil.rmtree(ROLLBACK_ROOT)
    if ACTIVE_ROOT.exists():
        shutil.move(str(ACTIVE_ROOT), str(ROLLBACK_ROOT))
    shutil.move(str(next_root), str(ACTIVE_ROOT))

    history = {"schemaVersion": 1, "promotions": []}
    if HISTORY_PATH.is_file():
        history = json.loads(HISTORY_PATH.read_text(encoding="utf-8"))
    history.setdefault("promotions", []).append(
        {
            "promotedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
            "manifestSha256": prepared["manifestSha256"],
            "fileCount": len(files),
            "totalSize": manifest["totalSize"],
            "cdnBaseUrl": "https://models.openclipper.grepcut.com/v1",
        }
    )
    write_json_if_changed(HISTORY_PATH, history)
    print(f"Promoted local mirror: {ACTIVE_ROOT}")


def command_prepare_macos(_: argparse.Namespace) -> None:
    """Publishes only the macOS assets: their files plus the committed manifest
    with the macOS entries replaced, laid out like the bucket (`v1/...`)."""
    files = collect_files(MACOS_DIRECTORIES)
    manifest = build_manifest(files, [
        entry for entry in published_entries(("models/",))
        if not entry["path"].startswith(MACOS_PREFIX)
    ])
    write_json_if_changed(MANIFEST_PATH, manifest)
    copy_model_set(MACOS_MIRROR_ROOT, files, manifest)
    for source, remote in files:
        if sha256_file(MACOS_MIRROR_ROOT / remote) != sha256_file(source):
            raise RuntimeError(f"Copy verification failed: {remote}")
    size = sum(source.stat().st_size for source, _ in files)
    print(f"macOS overlay: {len(files)} files ({size} bytes) + manifest -> {MACOS_MIRROR_ROOT}")
    print("Upload v1/models/macos/ first, then v1/model-manifest.json; keep the rest of the bucket.")


def command_rollback(_: argparse.Namespace) -> None:
    if not ROLLBACK_ROOT.is_dir():
        raise RuntimeError("No previous local model mirror is available for rollback.")
    failed_root = MIRROR_ROOT / "_rollback" / "replaced"
    if failed_root.exists():
        shutil.rmtree(failed_root)
    if ACTIVE_ROOT.exists():
        shutil.move(str(ACTIVE_ROOT), str(failed_root))
    shutil.move(str(ROLLBACK_ROOT), str(ACTIVE_ROOT))
    print(f"Restored previous local mirror: {ACTIVE_ROOT}")


def command_status(_: argparse.Namespace) -> None:
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8")) if MANIFEST_PATH.is_file() else None
    print(f"Manifest: {'present' if manifest else 'missing'}")
    if manifest:
        print(f"Files: {len(manifest['files'])}; bytes: {manifest['totalSize']}")
    print(f"Active mirror: {'present' if ACTIVE_ROOT.is_dir() else 'missing'}")
    print(f"Rollback mirror: {'present' if ROLLBACK_ROOT.is_dir() else 'missing'}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare an Open Clipper R2 model mirror.")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, handler, help_text in [
        ("manifest", command_manifest, "Generate the deterministic model manifest."),
        ("prepare", command_prepare, "Hash and prepare the current model set."),
        ("verify", command_verify, "Verify sources have not changed since prepare."),
        ("promote", command_promote, "Copy the verified model set into the local R2 mirror."),
        ("rollback", command_rollback, "Restore the preceding local model mirror."),
        ("prepare-macos", command_prepare_macos, "Build the macOS-only upload overlay (Core ML packages + manifest)."),
        ("status", command_status, "Show local model automation state."),
    ]:
        subparser = commands.add_parser(name, help=help_text)
        subparser.set_defaults(handler=handler)
    args = parser.parse_args()
    try:
        args.handler(args)
    except RuntimeError as error:
        print(f"models automation: {error}", file=sys.stderr)
        raise SystemExit(1) from error


if __name__ == "__main__":
    main()
