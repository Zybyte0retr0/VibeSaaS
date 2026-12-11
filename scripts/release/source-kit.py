#!/usr/bin/env python3
"""Export the committed source tree with sibling prompts for a new Codex or Claude session."""
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[2]


def build(output):
    if output.is_relative_to(ROOT) or output.suffix != '.zip':
        raise ValueError('Escolha um ZIP fora do checkout.')
    if subprocess.check_output(['git', 'status', '--porcelain'], cwd=ROOT):
        raise ValueError('Confirme a revisão em um checkout limpo.')
    commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    # Archive only the committed revision; exclude Git object history and local working files.
    data = subprocess.check_output(['git', 'archive', '--format=zip', '--prefix=TalkByte/', commit], cwd=ROOT)
    with output.open('xb') as archive_file:
        archive_file.write(data)
    try:
        with ZipFile(output, 'a') as archive:
            handoff = archive.read('TalkByte/HANDOFF.md').decode()
            task = handoff.split('**Prompt de retomada**\n', 1)[1].strip().removeprefix('> ')
            for tool, filename in [('Codex Cloud', 'cloud'), ('Claude Code', 'Claude')]:
                text = (f'Continue o TalkByte no {tool}. Abra a pasta TalkByte e leia AGENTS.md, CLAUDE.md '
                        f'e HANDOFF.md. Revisão de origem {commit}. Confira a branch v70-core do '
                        f'repositório privado Zybyte0retr0/VibeSaaS antes de publicar alterações.\n\n{task}\n')
                entry = ZipInfo(f'prompt para continuar projeto no {filename}.txt')
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, text.encode('utf-8'))
    except Exception:
        output.unlink()
        raise


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Uso: python3 scripts/release/source-kit.py /caminho/fora/do/repositorio/TalkByte.zip')
    build(Path(sys.argv[1]).resolve())
