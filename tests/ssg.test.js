import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { parseFrontmatter } from '../src/frontmatter.js';
import { renderMarkdown } from '../src/markdown.js';
import { compileTemplate, renderWithLayouts } from '../src/template.js';
import { buildSite } from '../src/builder.js';
import { startWatchServer } from '../src/server.js';

test('parseFrontmatter lee escalares, arrays inline y bloques YAML', () => {
  const raw = `---
title: "Hola Mundo"
date: 2026-12-21
draft: false
order: 3
tags:
  - js
  - web
inline: [uno, dos]
---
Contenido **markdown**.`;

  const { data, body } = parseFrontmatter(raw);
  assert.equal(data.title, 'Hola Mundo');
  assert.equal(data.date, '2026-12-21');
  assert.equal(data.draft, false);
  assert.equal(data.order, 3);
  assert.deepEqual(data.tags, ['js', 'web']);
  assert.deepEqual(data.inline, ['uno', 'dos']);
  assert.equal(body.trim(), 'Contenido **markdown**.');
});

test('motor de plantillas soporta interpolación, condicionales, bucles y layouts anidados', () => {
  const layouts = new Map([
    ['base', compileTemplate('<html><body>{{{ content }}}</body></html>')],
    ['section', compileTemplate('<!-- layout: base -->\n<main>{{{ content }}}</main>')],
    [
      'post',
      compileTemplate(
        '<!-- layout: section -->\n<h1>{{ title }}</h1>{% if showList %}<ul>{% for x in items %}<li>{{ x }}</li>{% endfor %}</ul>{% else %}<p>Vacío</p>{% endif %}{{{ content }}}'
      )
    ]
  ]);

  const html = renderWithLayouts(
    'post',
    {
      title: 'A & B',
      showList: true,
      items: ['uno', 'dos'],
      content: '<p>Cuerpo</p>'
    },
    layouts
  );

  assert.equal(
    html,
    '<html><body><main><h1>A &amp; B</h1><ul><li>uno</li><li>dos</li></ul><p>Cuerpo</p></main></body></html>'
  );
});

test('buildSite genera índice, posts anidados, etiquetas, RSS y Sitemap', async () => {
  const tmpBase = fs.existsSync('/tmp/opencode') ? '/tmp/opencode' : os.tmpdir();
  const dir = await fsp.mkdtemp(path.join(tmpBase, 'ssg-test-'));

  try {
    await fsp.cp(path.resolve('templates'), path.join(dir, 'templates'), { recursive: true });
    await fsp.mkdir(path.join(dir, 'content', 'guia'), { recursive: true });
    await fsp.writeFile(
      path.join(dir, 'content', 'guia', 'inicio.md'),
      `---\ntitle: Guía Inicial\ndate: 2026-12-21\ntags: [Node, Web]\nsummary: Intro\n---\nHola **mundo**`,
      'utf8'
    );

    const stats = await buildSite({ rootDir: dir });
    assert.equal(stats.markdownPages, 1);
    assert.equal(stats.tagPages, 2);

    const indexHtml = await fsp.readFile(path.join(dir, 'dist', 'index.html'), 'utf8');
    const postHtml = await fsp.readFile(path.join(dir, 'dist', 'guia', 'inicio', 'index.html'), 'utf8');
    const tagHtml = await fsp.readFile(path.join(dir, 'dist', 'tags', 'node', 'index.html'), 'utf8');
    const rssXml = await fsp.readFile(path.join(dir, 'dist', 'rss.xml'), 'utf8');
    const sitemapXml = await fsp.readFile(path.join(dir, 'dist', 'sitemap.xml'), 'utf8');

    assert.match(indexHtml, /Guía Inicial/);
    assert.match(postHtml, /<strong>mundo<\/strong>/);
    assert.match(tagHtml, /Etiqueta: #Node/);
    assert.match(rssXml, /<rss version="2.0"/);
    assert.match(sitemapXml, /\/guia\/inicio\//);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('modo --watch emite evento SSE reload al modificar un archivo Markdown', async () => {
  const tmpBase = fs.existsSync('/tmp/opencode') ? '/tmp/opencode' : os.tmpdir();
  const dir = await fsp.mkdtemp(path.join(tmpBase, 'ssg-watch-'));

  await fsp.cp(path.resolve('templates'), path.join(dir, 'templates'), { recursive: true });
  await fsp.mkdir(path.join(dir, 'content'), { recursive: true });
  const mdFile = path.join(dir, 'content', 'hola.md');
  await fsp.writeFile(mdFile, `---\ntitle: Hola\ndate: 2026-12-21\n---\nVersión 1`, 'utf8');

  const srv = await startWatchServer({ rootDir: dir, port: 0 });
  const actualPort = srv.server.address().port;

  try {
    // Verificar que el HTML servido tiene el script EventSource('/__sse')
    const pageRes = await fetch(`http://127.0.0.1:${actualPort}/hola/`);
    const pageHtml = await pageRes.text();
    assert.match(pageHtml, /EventSource\('\/__sse'\)/);

    // Conectar al stream SSE y provocar un cambio en disco
    const controller = new AbortController();
    const sseRes = await fetch(`http://127.0.0.1:${actualPort}/__sse`, {
      signal: controller.signal
    });
    assert.equal(sseRes.headers.get('content-type'), 'text/event-stream; charset=utf-8');

    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();

    // Leer mensaje inicial de conexión
    const firstChunk = await reader.read();
    assert.match(decoder.decode(firstChunk.value), /conectado/);

    // Modificar archivo Markdown para disparar fs.watch -> rebuild -> SSE reload
    await fsp.writeFile(mdFile, `---\ntitle: Hola\ndate: 2026-12-21\n---\nVersión 2`, 'utf8');

    let accumulated = '';
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !accumulated.includes('event: reload')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      accumulated += decoder.decode(chunk.value);
    }

    controller.abort();
    assert.match(accumulated, /event: reload/);
  } finally {
    await srv.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
