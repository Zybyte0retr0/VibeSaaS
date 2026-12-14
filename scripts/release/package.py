#!/usr/bin/env python3
"""Build the local server and Bridge ZIPs from a clean TalkByte checkout."""

import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[2]
LAUNCHERS = {"Linux": "start-talkbyte.sh", "Windows": "Start-TalkByte.cmd"}
POLICY = ROOT / "scripts/security/private_file_guard.py"


def verify_private_files(*args):
    subprocess.run([sys.executable, "-B", POLICY, *args], cwd=ROOT, check=True)


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def write_entry(archive, name, data):
    entry = ZipInfo(f"TalkByte/{name}")
    entry.create_system = 3
    entry.external_attr = (0o755 if name.endswith(".sh") else 0o644) << 16
    archive.writestr(entry, data, ZIP_DEFLATED)


def write_checksum(archive):
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    archive.with_name(archive.name + ".sha256").write_text(f"{digest}  {archive.name}\n", encoding="ascii")


def tracked_public_files(commit):
    entries = git("ls-tree", "-r", "-z", commit, "apps/web/public").decode().split("\0")
    for entry in filter(None, entries):
        metadata, name = entry.split("\t", 1)
        mode, kind, _ = metadata.split()
        parts = tuple(part.lower() for part in PurePosixPath(name).parts)
        if kind != "blob" or mode not in {"100644", "100755"} or "node_modules" in parts:
            raise ValueError("O diretório público contém um caminho privado ou um arquivo não regular.")
        yield name


def build(destination):
    if destination.is_relative_to(ROOT) or not destination.is_dir() or any(destination.iterdir()):
        raise ValueError("Informe um diretório vazio fora do repositório.")
    if git("status", "--porcelain"):
        raise ValueError("Empacote somente um checkout limpo.")

    verify_private_files()
    commit = git("rev-parse", "HEAD").decode().strip()
    tracked = git("ls-tree", "-r", "--name-only", "-z", commit, "apps/web").decode().split("\0")
    static = list(tracked_public_files(commit))
    sources = [Path(name) for name in tracked if name.startswith("apps/web/src/") and name.endswith(".ts")]
    if not static or Path("apps/web/src/main.ts") not in sources:
        raise ValueError("O checkout precisa conter o servidor e os arquivos web.")

    npm = shutil.which("npm")
    if not npm:
        raise ValueError("Instale Node.js 24 e npm para gerar os pacotes.")
    with TemporaryDirectory(prefix="talkbyte-build-") as directory:
        output = Path(directory)
        subprocess.run([npm, "run", "build", "--", "--outDir", str(output)], cwd=ROOT, check=True)
        bridge = output / "TalkByte-Bridge.zip"
        subprocess.run([sys.executable, ROOT / "scripts/bridge/package.py", bridge], check=True)
        with ZipFile(bridge) as archive:
            payload = {entry.filename: archive.read(entry) for entry in archive.infolist()}
        for name in ["package-lock.json", "SECURITY.md", "docs/RELEASE_INSTALLATION.md", "scripts/release/launch.mjs", *static]:
            payload[name] = git("show", f"{commit}:{name}")
        for source in sources:
            compiled = source.with_suffix(".js")
            payload[f"dist/{compiled.as_posix()}"] = (output / compiled).read_bytes()
        version = json.loads(payload["package.json"])["version"]

        for platform, launcher in LAUNCHERS.items():
            path = output / f"TalkByte-{platform}.zip"
            with ZipFile(path, "x") as archive:
                for name, data in sorted(payload.items()):
                    write_entry(archive, name, data)
                launcher_data = git("show", f"{commit}:scripts/release/{launcher}")
                if platform == "Windows":
                    launcher_data = launcher_data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
                write_entry(archive, launcher, launcher_data)
                metadata = {"version": version, "sourceCommit": commit, "platform": platform}
                write_entry(archive, "RELEASE.json", json.dumps(metadata, indent=2).encode() + b"\n")
        packages = [bridge, *(output / f"TalkByte-{platform}.zip" for platform in LAUNCHERS)]
        for path in packages:
            verify_private_files("--archive", path)
        for path in packages:
            target = destination / path.name
            with path.open("rb") as source, target.open("xb") as final:
                shutil.copyfileobj(source, final)
            write_checksum(target)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Uso: python3 scripts/release/package.py /caminho/privado/diretorio-vazio")
    try:
        build(Path(sys.argv[1]).resolve())
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
