#!/usr/bin/env python3
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[2]
FIXED_FILES = {
    "package.json",
    "apps/bridge/bridge.mjs",
    "apps/bridge/desktop.mjs",
    "apps/bridge/private-device.mjs",
    "apps/bridge/privilege.mjs",
    "apps/bridge/providers.mjs",
    "docs/BRIDGE_INSTALLATION.md",
    "docs/BRIDGE_LOCAL_TESTING.md",
    "scripts/bridge/install.mjs",
    "scripts/bridge/install.ps1",
    "scripts/bridge/install.sh",
}
REQUIRED_FILES = FIXED_FILES - {"apps/bridge/providers.mjs"}


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def write_entry(archive, name, data, executable=False):
    entry = ZipInfo(name)
    entry.create_system = 3
    entry.external_attr = (0o755 if executable else 0o644) << 16
    archive.writestr(entry, data, ZIP_DEFLATED)


def build(destination):
    output = destination.resolve()
    if output.is_relative_to(ROOT) or output.suffix != ".zip":
        raise ValueError("Informe um arquivo .zip fora do repositório.")
    checksum = output.with_name(output.name + ".sha256")
    if output.exists() or checksum.exists():
        raise ValueError("Escolha um novo caminho para o pacote e seu checksum.")
    tracked = set(git("ls-files", "-z").decode().rstrip("\0").split("\0"))
    if not REQUIRED_FILES <= tracked:
        raise ValueError("Inclua os arquivos do Bridge no Git antes de empacotar.")
    allowed = (FIXED_FILES & tracked) | {
        name for name in tracked if re.fullmatch(r"apps/bridge/adapters/[\w-]+\.mjs", name)
    }
    files = {}
    for name in sorted(allowed):
        path = ROOT / name
        if not stat.S_ISREG(path.lstat().st_mode):
            raise ValueError("O pacote aceita apenas arquivos comuns.")
        files[name] = path.read_bytes()
    version = json.loads(files["package.json"])["version"]
    manifest = {
        "version": version,
        "sourceCommit": git("rev-parse", "HEAD").decode().strip(),
        "sourceHasChanges": bool(git("status", "--porcelain", "--untracked-files=no")),
        "files": {name: digest(data) for name, data in files.items()},
    }
    os.umask(0o077)
    with ZipFile(output, "x") as archive:
        for name, data in files.items():
            write_entry(archive, name, data, name.endswith(".sh"))
        write_entry(archive, "BRIDGE-SHA256SUMS.json", json.dumps(manifest, indent=2).encode() + b"\n")
    with checksum.open("x", encoding="utf-8") as handle:
        handle.write(f"{digest(output.read_bytes())}  {output.name}\n")
    return output, checksum


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Uso: python3 scripts/bridge/package.py /caminho/privado/TalkByte-Bridge.zip")
    try:
        for result in build(Path(sys.argv[1])):
            print(result)
    except (OSError, ValueError) as error:
        raise SystemExit(str(error))
