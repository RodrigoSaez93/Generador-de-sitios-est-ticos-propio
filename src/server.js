/**
 * Servidor de desarrollo HTTP + vigilancia de archivos (--watch)
 * con recarga automática en el navegador vía Server-Sent Events (SSE).
 * Sin dependencias externas (usa node:http y node:fs).
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildSite, DEFAULT_SITE_CONFIG } from './builder.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

export async function startWatchServer({
  rootDir = process.cwd(),
  port = 3000,
  site = DEFAULT_SITE_CONFIG
} = {}) {
  const contentDir = path.join(rootDir, 'content');
  const templatesDir = path.join(rootDir, 'templates');
  const staticDir = path.join(rootDir, 'static');
  const outDir = path.join(rootDir, 'dist');

  const markdownCache = new Map();
  const sseClients = new Set();

  // Primera compilación con snippet SSE inyectado
  const initial = await buildSite({
    rootDir,
    site,
    liveReload: true,
    cache: markdownCache
  });

  console.log(
    `[build] ${initial.markdownPages} páginas (${initial.totalGeneratedFiles} archivos) en ${initial.elapsedMs.toFixed(1)} ms`
  );

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(reqUrl.pathname);

    // Endpoint Server-Sent Events
    if (pathname === '/__sse') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      });
      res.write('retry: 1000\n: conectado a live-reload\n\n');
      sseClients.add(res);

      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    // Resolver archivo estático dentro de dist/
    const safeRel = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
    let candidate = path.join(outDir, safeRel);

    try {
      const stat = await fsp.stat(candidate).catch(() => null);
      if (stat && stat.isDirectory()) {
        candidate = path.join(candidate, 'index.html');
      } else if (!stat && !path.extname(candidate)) {
        candidate = path.join(candidate, 'index.html');
      }

      const data = await fsp.readFile(candidate);
      const ext = path.extname(candidate).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
      });
      res.end(data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 - Página no encontrada');
    }
  });

  // Mantener conexiones vivas con latido periódico
  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      client.write(': ping\n\n');
    }
  }, 15000);
  heartbeat.unref();

  function notifyReload(changedFile) {
    const payload = JSON.stringify({ file: changedFile, ts: Date.now() });
    for (const client of sseClients) {
      client.write(`event: reload\ndata: ${payload}\n\n`);
    }
  }

  // Vigilancia recursiva con debounce para agrupar guardados rápidos
  let debounceTimer = null;
  let building = false;
  let pendingRebuild = false;
  let lastChanged = '';

  async function triggerRebuild() {
    if (building) {
      pendingRebuild = true;
      return;
    }
    building = true;
    try {
      // Si cambió una plantilla, limpiamos o mantenemos caché de MD (el HTML final sí se regenera completo)
      const stats = await buildSite({
        rootDir,
        site,
        liveReload: true,
        clean: false,
        cache: markdownCache
      });
      console.log(
        `[watch] Cambio en "${lastChanged}" -> reconstruido en ${stats.elapsedMs.toFixed(1)} ms (${sseClients.size} navegador/es conectado/s)`
      );
      notifyReload(lastChanged);
    } catch (err) {
      console.error(`[watch] Error durante el build:`, err.message);
    } finally {
      building = false;
      if (pendingRebuild) {
        pendingRebuild = false;
        triggerRebuild();
      }
    }
  }

  const watchers = [];
  for (const dir of [contentDir, templatesDir, staticDir]) {
    if (!fs.existsSync(dir)) continue;
    const watcher = fs.watch(dir, { recursive: true }, (_eventType, filename) => {
      lastChanged = filename ? path.join(path.basename(dir), String(filename)) : path.basename(dir);
      if (filename && String(filename).endsWith('.md')) {
        markdownCache.delete(path.join(dir, String(filename)));
      }
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(triggerRebuild, 50);
    });
    watchers.push(watcher);
  }

  await new Promise((resolve) => server.listen(port, resolve));
  console.log(`[watch] Servidor activo en http://localhost:${port} (SSE en /__sse)`);

  return {
    server,
    port,
    close: () =>
      new Promise((resolve) => {
        clearInterval(heartbeat);
        for (const w of watchers) w.close();
        for (const c of sseClients) c.end();
        server.close(resolve);
      })
  };
}
