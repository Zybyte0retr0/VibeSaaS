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
                text = (f'Continue o TalkByte no {tool}. Abra a pasta TalkByte. Leia HANDOFF.md primeiro e '
                        'depois CLAUDE.md e AGENTS.md. Consulte as seções relevantes de docs/PROJECT_STATE.md '
                        'e docs/CLAUDE_ROADMAP.md. Preserve o trabalho válido e as alterações locais. '
                        f'Confira a branch indicada no HANDOFF.md e o commit de origem {commit} em Zybyte0retr0/VibeSaaS. '
                        'Sem .git, trate a extração como uma cópia de fontes e confira a revisão no clone privado. '
                        'Se a revisão avançou, confira o novo HANDOFF.md. Evite repetir investigações concluídas. '
                        'Execute a próxima tarefa em incrementos seguros. Implemente, teste, corrija e atualize os '
                        'documentos. Respeite a aprovação local e a privacidade. Termine com evidências e aguarde '
                        f'a seleção da tarefa seguinte.\n\n{task}\n')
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
