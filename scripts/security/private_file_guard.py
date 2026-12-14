#!/usr/bin/env python3
"""Check Git index paths and ZIP directory metadata without exposing their contents."""

import argparse
from collections import Counter
from pathlib import Path
import io
import re
import stat
import struct
import subprocess
import sys
import unicodedata
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile

MAX_ARCHIVE_BYTES = 16 * 1024 * 1024
MAX_DIRECTORY_BYTES = 2 * 1024 * 1024
MAX_EXPANDED_BYTES = 128 * 1024 * 1024
MAX_ENTRIES = 4_096
ZIP_MAGIC = (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08")
ARCHIVE_SUFFIXES = (".zip", ".jar", ".tar", ".tgz", ".gz", ".bz2", ".xz", ".zst", ".7z", ".rar")
PRIVATE_DIRECTORIES = {".aws", ".ssh", ".talkbyte", ".talkbyte-bridge", "private"}
PRIVATE_NAMES = {
    ".netrc", "auth.json", "credentials.json", "device.json", "secret.txt",
    "id_dsa", "id_ecdsa", "id_ed25519", "id_rsa", "talkbyte-private-setup.zip", "push-keys.json",
}
PRIVATE_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".db", ".pgdump", ".dump", ".backup", ".log", ".sql.gz")
DOTENV_VARIANT = re.compile(r"\.env\.(?:local|production|development|example|template|sample|test|staging)(?:[.-]|$)")
CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def path_components(path):
    normalized = unicodedata.normalize("NFKC", path).casefold().replace("\\", "/")
    return [component.rstrip(" .") for component in normalized.rstrip("/").split("/")]


def private_path(path):
    for part in path_components(path):
        if part == ".env" or part.startswith((".env.", ".env-")) or part.endswith(".env") or DOTENV_VARIANT.search(part):
            return "dotenv"
        if part in PRIVATE_DIRECTORIES or part in PRIVATE_NAMES or part.endswith(PRIVATE_SUFFIXES) or ".sqlite" in part:
            return "private_state"
    return None


def directory_metadata(data):
    # EOCD is limited to a 22-byte record plus its at-most-65535-byte comment.
    start = max(0, len(data) - 65_557)
    offset = data.rfind(b"PK\x05\x06", start)
    if offset < 0 or len(data) - offset < 22:
        raise BadZipFile
    _, disk, directory_disk, disk_count, count, size, directory, comment = struct.unpack_from("<4s4H2IH", data, offset)
    if disk or directory_disk or disk_count != count or offset + 22 + comment != len(data):
        raise BadZipFile
    if count > MAX_ENTRIES or size > MAX_DIRECTORY_BYTES or directory + size != offset:
        raise BadZipFile
    return count, directory


def member_header_matches(data, member, boundary):
    offset = member.header_offset
    if offset < 0 or offset + 30 > boundary:
        return False
    header = struct.unpack_from("<4s5H3I2H", data, offset)
    signature, flags, method = header[0], header[2], header[3]
    name_length, extra_length = header[-2:]
    name_start = offset + 30
    name_end = name_start + name_length
    if name_end + extra_length + member.compress_size > boundary:
        return False
    encoded = member.orig_filename.encode("utf-8" if flags & 0x800 else "cp437")
    return signature == ZIP_MAGIC[0] and flags == member.flag_bits and method == member.compress_type and data[name_start:name_end] == encoded


def inspect_zip(data):
    if len(data) > MAX_ARCHIVE_BYTES:
        return {"zip_limit"}
    try:
        count, directory = directory_metadata(data)
        with ZipFile(io.BytesIO(data)) as archive:
            members = sorted(archive.infolist(), key=lambda member: member.header_offset)
    except (BadZipFile, NotImplementedError, UnicodeError, ValueError, struct.error):
        return {"zip_invalid"}
    if len(members) != count or sum(member.file_size for member in members) > MAX_EXPANDED_BYTES:
        return {"zip_limit"}

    issues = set()
    paths = set()
    boundaries = [member.header_offset for member in members[1:]] + [directory]
    for member, boundary in zip(members, boundaries):
        path = member.orig_filename
        parts = path_components(path)
        canonical = "/".join(parts)
        if not all(parts) or CONTROL.search(path) or ":" in unicodedata.normalize("NFKC", path) or canonical in paths:
            issues.add("zip_invalid")
        paths.add(canonical)
        reason = private_path(path)
        if reason:
            issues.add(reason)
        if not member.is_dir() and canonical.endswith(ARCHIVE_SUFFIXES):
            issues.add("zip_nested")
        if member.flag_bits & 0x41 or stat.S_ISLNK(member.external_attr >> 16):
            issues.add("zip_opaque")
        if member.compress_type not in (ZIP_DEFLATED, ZIP_STORED):
            issues.add("zip_opaque")
        try:
            if not member_header_matches(data, member, boundary):
                issues.add("zip_invalid")
        except UnicodeError:
            issues.add("zip_invalid")
    return issues


def tracked_entries():
    raw = subprocess.check_output(["git", "ls-files", "--cached", "--stage", "-z"], stderr=subprocess.DEVNULL)
    for record in raw.split(b"\0"):
        if record:
            attributes, path = record.split(b"\t", 1)
            mode, oid, _ = attributes.decode("ascii").split()
            yield mode, oid, path.decode("utf-8", errors="surrogateescape")


def inspect_blob(oid, expect_zip):
    with subprocess.Popen(["git", "cat-file", "blob", oid], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        prefix = process.stdout.read(4)
        if expect_zip or prefix in ZIP_MAGIC:
            return inspect_zip(prefix + process.stdout.read(MAX_ARCHIVE_BYTES - 3))
        # Large non-archive blobs need only a signature. Closing the pipe stops cat-file's transfer.
        had_data = bool(prefix)
        process.stdout.close()
        if not had_data and process.wait() != 0:
            raise OSError


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", metavar="ZIP", help="verify ZIP metadata of a published artifact before upload")
    args = parser.parse_args(argv)
    findings = Counter()
    try:
        if args.archive:
            reason = private_path(Path(args.archive).name)
            if reason:
                findings[reason] += 1
            else:
                with open(args.archive, "rb") as archive:
                    findings.update(inspect_zip(archive.read(MAX_ARCHIVE_BYTES + 1)))
        else:
            for mode, oid, path in tracked_entries():
                reason = private_path(path)
                if reason:
                    findings[reason] += 1
                else:
                    name = path_components(path)[-1]
                    if name.endswith(ARCHIVE_SUFFIXES[1:]):
                        findings["archive_unsupported"] += 1
                    elif mode in ("100644", "100755"):
                        findings.update(inspect_blob(oid, name.endswith(".zip")) or ())
    except (OSError, ValueError, subprocess.SubprocessError):
        print("private-file guard: verification could not be completed", file=sys.stderr)
        return 2

    if findings:
        summary = ", ".join(f"{reason}={count}" for reason, count in sorted(findings.items()))
        print(f"private-file guard: policy violation ({summary})", file=sys.stderr)
        return 1
    print("private-file guard: paths and ZIP metadata verified")
    return 0


if __name__ == "__main__":
    sys.exit(main())
