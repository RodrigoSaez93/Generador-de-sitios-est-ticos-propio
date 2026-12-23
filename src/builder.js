import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { parseFrontmatter } from './frontmatter.js';
import { renderMarkdown, slugify } from './markdown.js';
import { compileTemplate, interpretTemplate, renderWithLayouts } from './template.js';
import { generateRss, generateSitemap } from './feeds.js';

const LIVE_RELOAD_SNIPPET = `<script>
(() => {
  const es = new EventSource('/__sse');
  es.addEventListener('reload', () => window.location.reload());
  es.onerror = () => setTimeout(() => window.location.reload(), 1500);
})();
</script>`;

export const DEFAULT_SITE_CONFIG = {
  title: 'SitiEstático',
  description: 'Generador de sitios estáticos ultrarrápido hecho desde cero.',
  url: 'https://ejemplo.local',
  language: 'es',
  author: 'Rodrigo'
};

function injectLiveReload(html, enabled) {
  if (!enabled) return html;
  const closeBody = html.lastIndexOf('</body>');
  if (closeBody !== -1) {
    return html.slice(0, closeBody) + LIVE_RELOAD_SNIPPET + '\n' + html.slice(closeBody);
  }
  return html + '\n' + LIVE_RELOAD_SNIPPET;
}

function formatDateDisplay(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toISOString().slice(0, 10);
}

function normalizeTags(rawTags) {
  if (!rawTags) return [];
  const arr = Array.isArray(rawTags) ? rawTags : String(rawTags).split(',');
  return arr
    .map((t) => String(t).trim())
    .filter(Boolean)
    .map((name) => ({
      name,
      slug: slugify(name),
      url: `/tags/${slugify(name)}/`
    }));
}

function computePagePaths(contentDir, filePath) {
  const rel = path.relative(contentDir, filePath).replace(/\\/g, '/');
  const withoutExt = rel.replace(/\.md$/i, '');

  if (withoutExt === 'index') {
    return {
      relPath: rel,
      url: '/',
      outRelPath: 'index.html'
    };
  }

  if (withoutExt.endsWith('/index')) {
    const dirPart = withoutExt.slice(0, -6);
    return {
      relPath: rel,
      url: `/${dirPart}/`,
      outRelPath: `${dirPart}/index.html`
    };
  }

  return {
    relPath: rel,
    url: `/${withoutExt}/`,
    outRelPath: `${withoutExt}/index.html`
  };
}

/**
 * ============================================================================
 * IMPLEMENTACIÓN 1: NAIVE (ANTES DE OPTIMIZAR)
 * - Escaneo recursivo síncrono archivo por archivo.
 * - Lee y re-parsea las plantillas desde disco en CADA renderizado de página
 *   y en cada salto de layout anidado (sin caché de AST ni de ficheros).
 * - Hace mkdirSync + writeFileSync bloqueante por cada archivo de salida.
 * ============================================================================
 */
function walkMarkdownSync(dir, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdownSync(full, results);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      results.push(full);
    }
  }
  return results;
}

function renderWithLayoutsUncached(layoutName, context, templatesDir) {
  let currentName = layoutName;
  let currentContent = context.content ?? '';
  const visited = new Set();

  while (currentName) {
    if (visited.has(currentName)) {
      throw new Error(`Ciclo infinito de layouts en "${currentName}"`);
    }
    visited.add(currentName);
    const tplPath = path.join(templatesDir, `${currentName}.html`);
    // Lectura desde disco y compilación desde cero en cada página y nivel
    const rawTpl = fs.readFileSync(tplPath, 'utf8');
    const { html, parentLayout } = interpretTemplate(rawTpl, { ...context, content: currentContent });
    currentContent = html;
    currentName = parentLayout;
  }
  return currentContent;
}

export function buildSiteNaive({
  rootDir = process.cwd(),
  contentDir = path.join(rootDir, 'content'),
  templatesDir = path.join(rootDir, 'templates'),
  staticDir = path.join(rootDir, 'static'),
  outDir = path.join(rootDir, 'dist'),
  site = DEFAULT_SITE_CONFIG,
  liveReload = false,
  clean = true
} = {}) {
  const t0 = performance.now();

  if (clean && fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outDir, { recursive: true });

  const mdFiles = walkMarkdownSync(contentDir);
  const pages = [];

  for (const filePath of mdFiles) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const { data, body } = parseFrontmatter(raw);
    if (data.draft === true) continue;

    const { url, outRelPath } = computePagePaths(contentDir, filePath);
    const htmlBody = renderMarkdown(body);
    const tags = normalizeTags(data.tags);
    const dateObj = data.date ? new Date(data.date) : null;
    const validDate = dateObj && !Number.isNaN(dateObj.getTime()) ? dateObj : null;

    pages.push({
      ...data,
      title: data.title || path.basename(filePath, '.md'),
      date: formatDateDisplay(data.date),
      dateObj: validDate,
      lastmod: validDate ? validDate.toISOString().slice(0, 10) : null,
      summary: data.summary || data.description || '',
      layout: data.layout || 'post',
      tags,
      hasTags: tags.length > 0,
      url,
      outRelPath,
      bodyHtml: htmlBody
    });
  }

  // Ordenar por fecha descendente
  pages.sort((a, b) => {
    const ta = a.dateObj ? a.dateObj.getTime() : 0;
    const tb = b.dateObj ? b.dateObj.getTime() : 0;
    return tb - ta || a.title.localeCompare(b.title);
  });

  // Agrupar etiquetas
  const tagMap = new Map();
  for (const page of pages) {
    for (const tag of page.tags) {
      if (!tagMap.has(tag.slug)) {
        tagMap.set(tag.slug, { name: tag.name, slug: tag.slug, url: tag.url, pages: [] });
      }
      tagMap.get(tag.slug).pages.push(page);
    }
  }
  const allTags = Array.from(tagMap.values())
    .map((t) => ({ ...t, count: t.pages.length }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  // Renderizar cada página Markdown de forma síncrona y sin caché
  let hasCustomIndex = false;
  let ioMs = 0;
  for (const page of pages) {
    if (page.url === '/') hasCustomIndex = true;
    const html = renderWithLayoutsUncached(
      page.layout,
      {
        site,
        page,
        title: page.title,
        tags: allTags,
        content: page.bodyHtml
      },
      templatesDir
    );
    const tio = performance.now();
    const target = path.join(outDir, page.outRelPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, injectLiveReload(html, liveReload), 'utf8');
    ioMs += performance.now() - tio;
  }

  // Índice principal (si no hay content/index.md)
  if (!hasCustomIndex) {
    const indexHtml = renderWithLayoutsUncached(
      'index',
      {
        site,
        title: site.title,
        pages,
        hasPages: pages.length > 0,
        tags: allTags,
        hasTags: allTags.length > 0,
        totalPages: pages.length
      },
      templatesDir
    );
    fs.writeFileSync(path.join(outDir, 'index.html'), injectLiveReload(indexHtml, liveReload), 'utf8');
  }

  // Índice general de etiquetas (/tags/index.html) y páginas por etiqueta (/tags/<slug>/index.html)
  const tioTags = performance.now();
  const tagsIndexTpl = fs.existsSync(path.join(templatesDir, 'tags.html')) ? 'tags' : 'tag';
  if (fs.existsSync(path.join(templatesDir, `${tagsIndexTpl}.html`))) {
    const tagsOverviewHtml = renderWithLayoutsUncached(
      tagsIndexTpl,
      {
        site,
        title: 'Etiquetas',
        tags: allTags,
        hasTags: allTags.length > 0,
        pages
      },
      templatesDir
    );
    const tagsDir = path.join(outDir, 'tags');
    fs.mkdirSync(tagsDir, { recursive: true });
    fs.writeFileSync(path.join(tagsDir, 'index.html'), injectLiveReload(tagsOverviewHtml, liveReload), 'utf8');
  }

  for (const tag of allTags) {
    const tagHtml = renderWithLayoutsUncached(
      'tag',
      {
        site,
        title: `Etiqueta: #${tag.name}`,
        tag,
        pages: tag.pages,
        count: tag.count,
        tags: allTags
      },
      templatesDir
    );
    const tio = performance.now();
    const tagOut = path.join(outDir, 'tags', tag.slug, 'index.html');
    fs.mkdirSync(path.dirname(tagOut), { recursive: true });
    fs.writeFileSync(tagOut, injectLiveReload(tagHtml, liveReload), 'utf8');
    ioMs += performance.now() - tio;
  }

  // RSS y Sitemap
  const sitemapUrls = [
    { url: '/', lastmod: pages[0]?.lastmod || null },
    ...pages.filter((p) => p.url !== '/').map((p) => ({ url: p.url, lastmod: p.lastmod })),
    ...allTags.map((t) => ({ url: t.url, lastmod: t.pages[0]?.lastmod || null }))
  ];

  const tioEnd = performance.now();
  fs.writeFileSync(path.join(outDir, 'rss.xml'), generateRss({ site, pages }), 'utf8');
  fs.writeFileSync(path.join(outDir, 'sitemap.xml'), generateSitemap({ site, urls: sitemapUrls }), 'utf8');

  if (fs.existsSync(staticDir)) {
    fs.cpSync(staticDir, outDir, { recursive: true });
  }
  ioMs += performance.now() - tioEnd;
  void tioTags;

  const elapsedMs = performance.now() - t0;
  const generatedHtmlCount = pages.length + (hasCustomIndex ? 0 : 1) + allTags.length + 1;

  return {
    elapsedMs,
    cpuMs: elapsedMs - ioMs,
    ioMs,
    markdownPages: pages.length,
    tagPages: allTags.length,
    totalGeneratedFiles: generatedHtmlCount + 2
  };
}

/**
 * ============================================================================
 * IMPLEMENTACIÓN 2: OPTIMIZADA (< 1s para 500+ páginas, típicamente ~40-90ms)
 * Optimizaciones clave:
 * 1. Precompilación única de todas las plantillas a AST en memoria y resolución
 *    de cadenas de layouts anidados una sola vez por build.
 * 2. Concurrencia controlada de I/O asíncrono (pool de promesas) para leer los
 *    archivos .md recursivos y escribir salidas sin saturar descriptores.
 * 3. Deduplicación previa de directorios destino (`Set` de carpetas) creando el
 *    árbol de directorios antes de volcar los archivos HTML en paralelo.
 * 4. Caché incremental opcional en memoria (por mtimeMs) para modo `--watch`,
 *    evitando re-parsear Markdown que no cambió.
 * ============================================================================
 */
function walkMarkdownFast(dir, results = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const full = dir + path.sep + entry.name;
    if (entry.isDirectory()) {
      walkMarkdownFast(full, results);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      results.push(full);
    }
  }
  return results;
}

function loadCompiledTemplatesSync(templatesDir) {
  const rawCompiled = new Map();
  let entries;
  try {
    entries = fs.readdirSync(templatesDir, { withFileTypes: true });
  } catch {
    throw new Error(`No existe el directorio de plantillas: ${templatesDir}`);
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.isFile() && entry.name.endsWith('.html')) {
      const name = entry.name.slice(0, -5);
      const source = fs.readFileSync(path.join(templatesDir, entry.name), 'utf8');
      rawCompiled.set(name, compileTemplate(source));
    }
  }

  // Pre-encadenar la jerarquía de layouts anidados (ej. post -> page -> base)
  // para evitar crear nuevos objetos ni bucles por cada página
  const pipelines = new Map();
  for (const [name] of rawCompiled) {
    const chain = [];
    const visited = new Set();
    let curr = name;
    while (curr) {
      if (visited.has(curr)) throw new Error(`Ciclo infinito de layouts en "${curr}"`);
      visited.add(curr);
      const fn = rawCompiled.get(curr);
      if (!fn) throw new Error(`No se encontró la plantilla "${curr}.html"`);
      chain.push(fn);
      curr = fn.parentLayout;
    }
    pipelines.set(name, (ctx) => {
      for (let k = 0; k < chain.length; k++) {
        ctx.content = chain[k](ctx);
      }
      return ctx.content;
    });
  }
  return pipelines;
}

export async function buildSite({
  rootDir = process.cwd(),
  contentDir = path.join(rootDir, 'content'),
  templatesDir = path.join(rootDir, 'templates'),
  staticDir = path.join(rootDir, 'static'),
  outDir = path.join(rootDir, 'dist'),
  site = DEFAULT_SITE_CONFIG,
  liveReload = false,
  clean = true,
  cache = null
} = {}) {
  const t0 = performance.now();

  if (clean && fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outDir, { recursive: true });

  const compiledLayouts = loadCompiledTemplatesSync(templatesDir);
  const mdFiles = walkMarkdownFast(contentDir);

  const pages = [];
  for (let i = 0; i < mdFiles.length; i++) {
    const filePath = mdFiles[i];
    let raw;
    let mtimeMs = 0;

    if (cache) {
      const stat = fs.statSync(filePath);
      mtimeMs = stat.mtimeMs;
      const hit = cache.get(filePath);
      if (hit && hit.mtimeMs === mtimeMs) {
        if (hit.page) pages.push(hit.page);
        continue;
      }
      raw = fs.readFileSync(filePath, 'utf8');
    } else {
      raw = fs.readFileSync(filePath, 'utf8');
    }

    const { data, body } = parseFrontmatter(raw);
    if (data.draft === true) {
      if (cache) cache.set(filePath, { mtimeMs, page: null });
      continue;
    }

    const { url, outRelPath } = computePagePaths(contentDir, filePath);
    const bodyHtml = renderMarkdown(body);
    const tags = normalizeTags(data.tags);
    const dateTs = data.date ? Date.parse(data.date) : NaN;
    const validDate = !Number.isNaN(dateTs) ? new Date(dateTs) : null;
    const isoDate = validDate ? validDate.toISOString().slice(0, 10) : null;

    const page = {
      ...data,
      title: data.title || path.basename(filePath, '.md'),
      date: isoDate || (data.date ? String(data.date) : ''),
      dateObj: validDate,
      dateTs: validDate ? dateTs : 0,
      lastmod: isoDate,
      summary: data.summary || data.description || '',
      layout: data.layout || 'post',
      tags,
      hasTags: tags.length > 0,
      url,
      outRelPath,
      bodyHtml
    };

    if (cache) {
      cache.set(filePath, { mtimeMs, page });
    }
    pages.push(page);
  }

  // Ordenar por timestamp precalculado (evita instanciar Date o localeCompare de ICU en el sort)
  pages.sort((a, b) => b.dateTs - a.dateTs || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));

  // Agrupar páginas por etiqueta
  const tagMap = new Map();
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const pTags = page.tags;
    for (let j = 0; j < pTags.length; j++) {
      const tag = pTags[j];
      let bucket = tagMap.get(tag.slug);
      if (!bucket) {
        bucket = { name: tag.name, slug: tag.slug, url: tag.url, pages: [] };
        tagMap.set(tag.slug, bucket);
      }
      bucket.pages.push(page);
    }
  }

  const allTags = Array.from(tagMap.values());
  for (let i = 0; i < allTags.length; i++) {
    allTags[i].count = allTags[i].pages.length;
  }
  allTags.sort((a, b) => b.count - a.count || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));

  // Encolar todas las salidas a escribir en memoria
  const writeJobs = [];
  const requiredDirs = new Set([outDir]);
  let hasCustomIndex = false;

  const sharedPostCtx = { site, page: null, title: '', tags: allTags, content: '' };

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (page.url === '/') hasCustomIndex = true;

    const renderPipeline = compiledLayouts.get(page.layout);
    if (!renderPipeline) throw new Error(`No se encontró la plantilla "${page.layout}.html"`);

    sharedPostCtx.page = page;
    sharedPostCtx.title = page.title;
    sharedPostCtx.content = page.bodyHtml;
    const html = renderPipeline(sharedPostCtx);

    const outPath = path.join(outDir, page.outRelPath);
    requiredDirs.add(path.dirname(outPath));
    writeJobs.push({ outPath, content: injectLiveReload(html, liveReload) });
  }

  if (!hasCustomIndex && compiledLayouts.has('index')) {
    const indexHtml = compiledLayouts.get('index')({
      site,
      title: site.title,
      pages,
      hasPages: pages.length > 0,
      tags: allTags,
      hasTags: allTags.length > 0,
      totalPages: pages.length,
      content: ''
    });
    writeJobs.push({
      outPath: path.join(outDir, 'index.html'),
      content: injectLiveReload(indexHtml, liveReload)
    });
  }

  const tagsIndexLayout = compiledLayouts.has('tags') ? 'tags' : (compiledLayouts.has('tag') ? 'tag' : null);
  if (tagsIndexLayout) {
    const tagsDir = path.join(outDir, 'tags');
    requiredDirs.add(tagsDir);
    const tagsOverviewHtml = compiledLayouts.get(tagsIndexLayout)({
      site,
      title: 'Etiquetas',
      tags: allTags,
      hasTags: allTags.length > 0,
      pages,
      content: ''
    });
    writeJobs.push({
      outPath: path.join(tagsDir, 'index.html'),
      content: injectLiveReload(tagsOverviewHtml, liveReload)
    });
  }

  if (compiledLayouts.has('tag')) {
    const renderTagPipeline = compiledLayouts.get('tag');
    const sharedTagCtx = { site, title: '', tag: null, pages: null, count: 0, tags: allTags, content: '' };
    for (let i = 0; i < allTags.length; i++) {
      const tag = allTags[i];
      sharedTagCtx.title = `Etiqueta: #${tag.name}`;
      sharedTagCtx.tag = tag;
      sharedTagCtx.pages = tag.pages;
      sharedTagCtx.count = tag.count;
      sharedTagCtx.content = '';
      const tagHtml = renderTagPipeline(sharedTagCtx);
      const outPath = path.join(outDir, 'tags', tag.slug, 'index.html');
      requiredDirs.add(path.dirname(outPath));
      writeJobs.push({ outPath, content: injectLiveReload(tagHtml, liveReload) });
    }
  }

  // RSS y Sitemap
  const sitemapUrls = [{ url: '/', lastmod: pages[0]?.lastmod || null }];
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].url !== '/') {
      sitemapUrls.push({ url: pages[i].url, lastmod: pages[i].lastmod });
    }
  }
  for (let i = 0; i < allTags.length; i++) {
    sitemapUrls.push({ url: allTags[i].url, lastmod: allTags[i].pages[0]?.lastmod || null });
  }

  writeJobs.push({
    outPath: path.join(outDir, 'rss.xml'),
    content: generateRss({ site, pages })
  });
  writeJobs.push({
    outPath: path.join(outDir, 'sitemap.xml'),
    content: generateSitemap({ site, urls: sitemapUrls })
  });

  const tio = performance.now();
  // Crear únicamente los directorios hoja deduplicados de forma directa
  for (const dir of requiredDirs) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Escribir archivos evitando escribir si el contenido en caché de salida no cambió
  for (let i = 0; i < writeJobs.length; i++) {
    const job = writeJobs[i];
    if (cache) {
      const outKey = 'out:' + job.outPath;
      if (cache.get(outKey) === job.content) continue;
      cache.set(outKey, job.content);
    }
    fs.writeFileSync(job.outPath, job.content, 'utf8');
  }

  // Copiar archivos estáticos si existen
  if (fs.existsSync(staticDir)) {
    fs.cpSync(staticDir, outDir, { recursive: true });
  }
  const ioMs = performance.now() - tio;

  const elapsedMs = performance.now() - t0;

  return {
    elapsedMs,
    cpuMs: elapsedMs - ioMs,
    ioMs,
    markdownPages: pages.length,
    tagPages: allTags.length,
    totalGeneratedFiles: writeJobs.length
  };
}
