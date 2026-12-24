#!/usr/bin/env python3
"""Assemble the paper-agent DSH bundle and compute its deterministic digest (R03, FR-001).

The assembly mirrors the already validated logic in workers/rsi/validate.mjs:
  copy services/agents/paper-agent/bundle            -> <out>
  copy services/agents/paper-agent/AGENTS.md         -> <out>/plugins/paper-instructions/AGENTS.md
  copy services/agents/paper-agent/.dsh/skills       -> <out>/plugins/paper-instructions/skills

Digest algorithm (canonical, reproduced by SandboxRunner and any caller):
  for every regular file under <out>, sorted by relative POSIX path (bytewise):
      update("relativePath" + "\0" + sha256hex(fileBytes) + "\n")
  bundleDigest = sha256hex(that concatenation)

Usage:
  python3 scripts/prepare-bundle.py --repo-root <repo> --out <build-context-dir>
  python3 scripts/prepare-bundle.py --bundle-dir <assembled-dir> --digest-only
"""
from __future__ import annotations

import argparse
import hashlib
import shutil
import sys
from pathlib import Path


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def compute_bundle_digest(bundle_dir: Path) -> str:
    root = bundle_dir.resolve()
    files = []
    for p in root.rglob("*"):
        if p.is_symlink():
            raise SystemExit(f"bundle contains symlink, refusing: {p}")
        if p.is_file():
            files.append(p.relative_to(root).as_posix())
    files.sort(key=lambda s: s.encode("utf-8"))
    h = hashlib.sha256()
    for rel in files:
        h.update(rel.encode("utf-8"))
        h.update(b"\0")
        h.update(sha256_file(root / rel).encode("ascii"))
        h.update(b"\n")
    return h.hexdigest()


def assemble(repo_root: Path, out_dir: Path) -> dict:
    source = repo_root / "services" / "agents" / "paper-agent"
    bundle_src = source / "bundle"
    instructions = bundle_src / "plugins" / "paper-instructions"
    if not bundle_src.is_dir() or not instructions.is_dir():
        raise SystemExit(f"paper-agent bundle sources not found under {source}")
    if not (source / "AGENTS.md").is_file():
        raise SystemExit(f"AGENTS.md not found under {source}")
    if not (source / ".dsh" / "skills").is_dir():
        raise SystemExit(f".dsh/skills not found under {source}")

    if out_dir.exists():
        shutil.rmtree(out_dir)
    bundle_dir = out_dir / "bundle"
    bundle_dir.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(bundle_src, bundle_dir)
    plugin = bundle_dir / "plugins" / "paper-instructions"
    shutil.copyfile(source / "AGENTS.md", plugin / "AGENTS.md")
    shutil.copytree(source / ".dsh" / "skills", plugin / "skills")
    return {
        "bundleDir": str(bundle_dir),
        "bundleDigest": compute_bundle_digest(bundle_dir),
        "fileCount": sum(1 for p in bundle_dir.rglob("*") if p.is_file()),
        "skillCount": len([d for d in (plugin / "skills").iterdir() if d.is_dir()]),
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo-root", type=Path)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--bundle-dir", type=Path)
    parser.add_argument("--digest-only", action="store_true")
    args = parser.parse_args(argv)
    if args.bundle_dir is not None:
        print(compute_bundle_digest(args.bundle_dir))
        return 0
    if args.repo_root is None or args.out is None:
        parser.error("--repo-root and --out are required unless --bundle-dir is given")
    info = assemble(args.repo_root, args.out)
    print(f"bundleDir={info['bundleDir']}")
    print(f"bundleDigest={info['bundleDigest']}")
    print(f"fileCount={info['fileCount']}")
    print(f"skillCount={info['skillCount']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
