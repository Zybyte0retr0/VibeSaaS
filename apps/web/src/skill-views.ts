import { hasBidiControls } from './text-safety.ts';
import { brand, escapeHtml, page } from './views.ts';
import {
  limits, reportReasons, skillLicenses, skillTargets, skillVisibilities, targetLabels, textExtensions, visibilityLabels,
  type FileDiff, type SkillFile, type SkillItem, type SkillTarget, type VersionDetail, type VersionSummary, type skillReports
} from './skills.ts';

// Todo texto de skill é mostrado como texto, dentro de <pre>, sempre escapado. Nada é interpretado como
// HTML ou Markdown e nenhum arquivo é executado ou instalado: o dono copia à mão.
const e = escapeHtml;
const dateFormatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

function header(moderator: boolean, current = '/skills') {
  const link = (href: string, label: string) => `<a href="${href}"${href === current ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<header class="feed-title">${brand}<nav aria-label="Skills">
    ${link('/skills', 'Catálogo')}${link('/skills?mine=1', 'Minhas skills')}${link('/skills/new', 'Nova skill')}
    ${moderator ? link('/skills/moderation', 'Moderação') : ''}${link('/', 'Voltar ao workspace')}</nav></header>`;
}
const status = (text?: string, error = false) => text ? `<p class="${error ? 'error' : 'notice'}" role="${error ? 'alert' : 'status'}">${e(text)}</p>` : '';
// Uma skill é texto que a IA obedece depois de copiada: o conteúdo de outra pessoa pode conter instruções hostis.
const thirdPartyWarning = `<p class="notice" role="note"><strong>Atenção:</strong> uma skill é um conjunto de instruções para a IA.
  Leia todo o conteúdo antes de copiar uma skill de outra pessoa e só use as que você entende e aprova.</p>`;
const targetsText = (targets: SkillTarget[]) => targets.map(item => targetLabels[item]).join(' e ');
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');
const shortHash = (hash: string) => hash.slice(0, 12);

export type SkillDraft = { license: string; targets: string[]; visibility: string; files: { path: string; content: string }[] };
export const emptyDraft: SkillDraft = { license: '', targets: ['claude', 'codex'], visibility: 'private', files: [{ path: 'SKILL.md', content: '' }] };
export const extraSlots = 5;

function skillForm(action: string, draft: SkillDraft, submit: string, withVisibility: boolean) {
  const extras = draft.files.filter(file => file.path !== 'SKILL.md');
  const main = draft.files.find(file => file.path === 'SKILL.md')?.content ?? '';
  const slots = Array.from({ length: Math.max(extraSlots, extras.length) }, (_, index) => extras[index] ?? { path: '', content: '' });
  return `<form class="post-compose skill-form" method="post" action="${e(action)}">
    <div class="field"><label for="skill-license">Licença (obrigatória)</label><select id="skill-license" name="license" required>
      <option value="">Escolha…</option>${skillLicenses.map(item => `<option value="${item}"${item === draft.license ? ' selected' : ''}>${item}</option>`).join('')}</select></div>
    <fieldset class="field"><legend>Ferramentas</legend><div class="chip-options">${skillTargets.map(item =>
    `<label><input type="checkbox" name="target" value="${item}"${draft.targets.includes(item) ? ' checked' : ''}> ${targetLabels[item]}</label>`).join('')}</div></fieldset>
    ${withVisibility ? `<div class="field"><label for="skill-visibility">Compartilhamento</label><select id="skill-visibility" name="visibility">${skillVisibilities.map(item =>
    `<option value="${item}"${item === draft.visibility ? ' selected' : ''}>${visibilityLabels[item]}</option>`).join('')}</select></div>` : ''}
    <label class="wide">SKILL.md (comece com o frontmatter: <code>name</code> e <code>description</code>)
      <textarea name="skill_md" required rows="10" spellcheck="false" class="mono" maxlength="${limits.fileBytes}">${e(main)}</textarea></label>
    <details class="wide"${extras.length ? ' open' : ''}><summary>Arquivos de apoio (até ${slots.length}, texto: ${textExtensions.join(' ')})</summary>
      ${slots.map((file, index) => `<div class="skill-extra"><label for="skill-path-${index}">Caminho ${index + 1} (ex.: referencia/guia.md)</label>
        <input id="skill-path-${index}" name="path" maxlength="${limits.pathLength}" value="${e(file.path)}" autocomplete="off" spellcheck="false">
        <label for="skill-content-${index}">Conteúdo ${index + 1}</label>
        <textarea id="skill-content-${index}" name="content" rows="4" spellcheck="false" class="mono" maxlength="${limits.fileBytes}">${e(file.content)}</textarea></div>`).join('')}
    </details>
    <button>${submit}</button>
  </form>`;
}

export function catalogPage(moderator: boolean, items: SkillItem[], options: { query: string; tool: string; mine: boolean }, message = '', error = false) {
  const title = options.mine ? 'Minhas skills' : 'Catálogo de skills';
  return page(title, `<main id="main-content" class="access-panel posts-page skills-page" tabindex="-1">
    ${header(moderator, options.mine ? '/skills?mine=1' : '/skills')}
    <h1>${title}</h1>
    <p class="feed-info">Skills são pastas de texto (SKILL.md e apoio) para Claude Code e Codex. O TalkByte só guarda, mostra e exporta: nada é executado nem instalado.</p>
    ${status(message, error)}
    <form class="post-compose" method="get" action="/skills" role="search">
      ${options.mine ? '<input type="hidden" name="mine" value="1">' : ''}
      <label>Buscar<input name="q" maxlength="60" value="${e(options.query)}" autocomplete="off"></label>
      <div class="field"><label for="skill-tool">Ferramenta</label><select id="skill-tool" name="tool"><option value="">Todas</option>${skillTargets.map(item =>
    `<option value="${item}"${item === options.tool ? ' selected' : ''}>${targetLabels[item]}</option>`).join('')}</select></div>
      <button class="secondary">Filtrar</button>
    </form>
    ${items.length ? `<ul class="community-list skill-list">${items.map(item => `<li data-skill="${item.id}">
      <div><a href="/skills/${item.id}"><strong>${e(item.slug)}</strong></a> <small>v${item.latest_version} · ${e(item.license)} · ${e(targetsText(item.targets))}${options.mine ? ` · ${e(visibilityLabels[item.visibility])}` : ''}</small>
        <p>${e(item.description)}</p><small>por ${e(item.owner)} · ${dateFormatter.format(item.updated_at)}</small></div></li>`).join('')}</ul>`
      : `<p class="empty-state">${options.mine ? 'Você ainda não publicou skills.' : 'Nenhuma skill pública por aqui.'}</p>`}
  </main>`);
}

export function newSkillPage(moderator: boolean, draft: SkillDraft = emptyDraft, message = '', error = false) {
  return page('Nova skill', `<main id="main-content" class="access-panel posts-page skills-page" tabindex="-1">
    ${header(moderator, '/skills/new')}
    <h1>Nova skill</h1>
    <p class="feed-info">Formato de Agent Skills: uma pasta com <code>SKILL.md</code> (frontmatter com <code>name</code> e <code>description</code>, depois o corpo em Markdown) e arquivos de texto de apoio.
      O frontmatter aceita <code>name</code>, <code>description</code>, <code>license</code> (igual à licença escolhida) e <code>compatibility</code>. O nome do arquivo e o hash de cada versão ficam registrados e imutáveis.</p>
    ${status(message, error)}
    ${skillForm('/skills', draft, 'Publicar skill', true)}
  </main>`);
}

const bidiWarning = '<p role="note"><strong>Atenção:</strong> há caracteres invisíveis de direção neste arquivo. O que aparece pode estar em ordem diferente do que uma ferramenta vai ler.</p>';

function fileBlock(file: SkillFile) {
  return `<details class="skill-file" open><summary><code>${e(file.path)}</code> · ${file.size} bytes · sha256 <code>${e(shortHash(file.sha256))}</code></summary>
    ${hasBidiControls(file.content) ? bidiWarning : ''}<pre tabindex="0" aria-label="Conteúdo de ${e(file.path)}"><code>${e(file.content)}</code></pre></details>`;
}

export function skillPage(viewer: string, moderator: boolean, skill: SkillItem, versions: VersionSummary[], latest: VersionDetail | undefined,
  draft: SkillDraft | undefined, message = '', error = false) {
  const own = skill.owner_id === viewer;
  const link = (version: number, extra = '') => `/skills/${skill.id}/v/${version}${extra}`;
  return page(skill.slug, `<main id="main-content" class="access-panel posts-page skills-page" tabindex="-1">
    ${header(moderator)}
    <h1>${e(skill.slug)}</h1>
    <p><a href="/skills">Voltar ao catálogo</a></p>
    ${status(message, error)}
    <p class="post-body">${e(skill.description)}</p>
    ${own ? '' : thirdPartyWarning}
    <p><small>por ${e(skill.owner)} · licença ${e(skill.license)} · ${e(targetsText(skill.targets))} · ${e(visibilityLabels[skill.visibility])}</small></p>
    <section aria-labelledby="skill-versions"><h2 id="skill-versions">Versões</h2>
      <ul class="skill-versions">${versions.map(item => `<li><a href="${link(item.version)}">v${item.version}</a> · ${dateFormatter.format(item.created_at)} ·
        ${e(item.license)} · ${item.total_bytes} bytes · pacote sha256 <code>${e(shortHash(item.sha256))}</code>
        ${item.version > 1 ? `· <a href="/skills/${skill.id}/diff?from=${item.version - 1}&amp;to=${item.version}">diferença com v${item.version - 1}</a>` : ''}</li>`).join('')}</ul>
    </section>
    ${latest ? `<section aria-labelledby="skill-latest"><h2 id="skill-latest">Versão ${latest.version}</h2>${latest.files.map(fileBlock).join('')}
      <p><a class="secondary" href="${link(latest.version)}">Exportar esta versão</a></p></section>` : ''}
    ${own ? `<section aria-labelledby="skill-manage"><h2 id="skill-manage">Gerenciar</h2>
      <form class="post-compose" method="post" action="/skills/${skill.id}/visibility"><div class="field"><label for="manage-visibility">Compartilhamento</label>
        <select id="manage-visibility" name="visibility">${skillVisibilities.map(item =>
    `<option value="${item}"${item === skill.visibility ? ' selected' : ''}>${visibilityLabels[item]}</option>`).join('')}</select></div><button class="secondary">Salvar</button></form>
      ${skill.visibility === 'link' ? `<p>Link para contas autenticadas: <code>/skills/${skill.id}</code></p>` : ''}
      <h3>Nova versão</h3>${draft ? skillForm(`/skills/${skill.id}/versions`, draft, 'Publicar nova versão', false) : ''}
      <form method="post" action="/skills/${skill.id}/remove"><button class="secondary danger">Apagar skill</button></form></section>` : ''}
    ${own ? '' : `<details class="post-report"><summary>Denunciar</summary><form method="post" action="/skills/${skill.id}/report">
      <label for="skill-reason">Motivo</label><select id="skill-reason" name="reason">${Object.entries(reportReasons).map(([value, label]) =>
    `<option value="${value}">${label}</option>`).join('')}</select><button class="secondary">Enviar denúncia</button></form></details>
      ${moderator ? `<form method="post" action="/skills/${skill.id}/remove"><button class="secondary danger">Remover (moderação)</button></form>` : ''}`}
  </main>`);
}

export function versionPage(moderator: boolean, detail: VersionDetail, message = '') {
  const base = `/skills/${detail.skill.id}/v/${detail.version}`;
  const name = detail.skill.slug;
  return page(`${name} v${detail.version}`, `<main id="main-content" class="access-panel posts-page skills-page" tabindex="-1">
    ${header(moderator)}
    <h1>${e(name)} · v${detail.version}</h1>
    <p><a href="/skills/${detail.skill.id}">Voltar à skill</a></p>
    ${status(message)}
    <p class="post-body">${e(detail.description)}</p>
    ${thirdPartyWarning}
    <p><small>Licença ${e(detail.license)} · ${e(targetsText(detail.targets))} · ${detail.total_bytes} bytes · pacote sha256 <code>${e(detail.sha256)}</code></small></p>
    <section aria-labelledby="skill-export"><h2 id="skill-export">Exportar</h2>
      <p>Baixe cada arquivo exatamente como foi enviado e copie para a pasta da ferramenta. Nada é instalado ou executado pelo TalkByte.</p>
      <ul>
        <li>Claude Code: copie para <code>.claude/skills/${e(name)}/SKILL.md</code> (projeto) ou <code>~/.claude/skills/${e(name)}/SKILL.md</code> (pessoal), com os demais arquivos na mesma pasta.</li>
        <li>Codex: copie para <code>.agents/skills/${e(name)}/</code> (no repositório) ou <code>~/.agents/skills/${e(name)}/</code>. Caminho a confirmar no teste do dono.</li>
      </ul>
      <p>Para conferir, rode <code>sha256sum</code> em cada arquivo e compare com o <a href="${base}/manifest.json">manifest.json</a>.</p>
      <ul class="skill-downloads">
        <li><a href="${base}/manifest.json" download="manifest.json">manifest.json</a> (caminho, tamanho e sha256)</li>
        ${detail.files.map(file => `<li><a href="${base}/raw/${e(encodePath(file.path))}" download="${e(file.path.split('/').pop() ?? file.path)}">${e(file.path)}</a>
          · ${file.size} bytes · sha256 <code>${e(file.sha256)}</code></li>`).join('')}
      </ul>
    </section>
    <section aria-labelledby="skill-contents"><h2 id="skill-contents">Conteúdo</h2>${detail.files.map(fileBlock).join('')}</section>
  </main>`);
}

export function diffPage(moderator: boolean, skill: SkillItem, from: number, to: number, diffs: FileDiff[]) {
  return page(`Diferença ${skill.slug}`, `<main id="main-content" class="access-panel posts-page skills-page" tabindex="-1">
    ${header(moderator)}
    <h1>${e(skill.slug)} · v${from} para v${to}</h1>
    <p><a href="/skills/${skill.id}">Voltar à skill</a></p>
    ${diffs.map(item => `<section aria-label="${e(item.path)}"><h2><code>${e(item.path)}</code> · ${item.status}</h2>
      ${item.lines.some(line => hasBidiControls(line.text)) ? bidiWarning : ''}
      ${item.status === 'igual' ? '' : item.tooLarge ? '<p>Arquivo grande demais para comparar linha a linha.</p>'
        : `<pre class="skill-diff" tabindex="0" aria-label="Diferença de ${e(item.path)}"><code>${item.lines.map(line =>
          e((line.kind === ' ' ? '  ' : line.kind + ' ') + line.text)).join('\n')}</code></pre>`}</section>`).join('')}
  </main>`);
}

export function skillModerationPage(reports: NonNullable<Awaited<ReturnType<typeof skillReports>>>, message = '', error = false) {
  return page('Moderação de skills', `<main id="main-content" class="access-panel posts-page skills-page moderation" tabindex="-1">
    ${header(true, '/skills/moderation')}
    <h1>Moderação de skills</h1>
    ${status(message, error)}
    <p><small>Quem denunciou não é exibido. Casos contra você não aparecem aqui.</small></p>
    ${reports.length ? `<ul>${reports.map(item => `<li><div><a href="/skills/${item.skill_id}"><strong>${e(item.slug)}</strong></a> de ${e(item.owner)} · ${reportReasons[item.reason]}</div>
      <form method="post" action="/skills/moderation/${item.id}"><label for="skill-decision-${item.id}">Decisão</label><select id="skill-decision-${item.id}" name="decision">
        <option value="dismiss">Arquivar</option><option value="remove">Remover a skill</option></select><button class="secondary">Decidir</button></form></li>`).join('')}</ul>`
      : '<p>Nenhuma denúncia aberta.</p>'}
  </main>`);
}

// Converte o formulário em rascunho. Navegadores enviam quebras CRLF nos textareas; guardamos LF.
export function draftOf(fields: URLSearchParams): SkillDraft {
  const lf = (value: string) => value.replace(/\r\n?/g, '\n');
  const paths = fields.getAll('path').map(item => item.trim());
  const contents = fields.getAll('content').map(lf);
  const files = [{ path: 'SKILL.md', content: lf(fields.get('skill_md') ?? '') }];
  paths.forEach((path, index) => {
    if (path || (contents[index] ?? '').trim()) files.push({ path, content: contents[index] ?? '' });
  });
  return { license: fields.get('license') ?? '', targets: fields.getAll('target'), visibility: fields.get('visibility') ?? 'private', files };
}
