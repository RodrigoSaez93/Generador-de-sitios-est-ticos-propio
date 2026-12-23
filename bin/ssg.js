#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { buildSite, DEFAULT_SITE_CONFIG } from '../src/builder.js';
import { startWatchServer } from '../src/server.js';

function parseArgs(argv) {
  const opts = {
    watch: false,
    port: 3000,
    rootDir: process.cwd()
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--watch' || arg === '-w' || arg === 'watch') {
      opts.watch = true;
    } else if (arg === '--port' || arg === '-p') {
      opts.port = Number(argv[++i]) || 3000;
    } else if (arg === '--dir' || arg === '-d') {
      opts.rootDir = path.resolve(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Uso: ssg [build] [--watch] [--port 3000] [--dir ./ruta]

Opciones:
  build          Genera el sitio estático en dist/ (por defecto)
  --watch, -w    Inicia servidor HTTP con recarga vía Server-Sent Events (SSE)
  --port, -p     Puerto para el servidor --watch (por defecto: 3000)
  --dir, -d      Directorio raíz del proyecto`);
      process.exit(0);
    }
  }
  return opts;
}

function loadSiteConfig(rootDir) {
  const cfgPath = path.join(rootDir, 'site.json');
  if (fs.existsSync(cfgPath)) {
    return { ...DEFAULT_SITE_CONFIG, ...JSON.parse(fs.readFileSync(cfgPath, 'utf8')) };
  }
  return DEFAULT_SITE_CONFIG;
}

const opts = parseArgs(process.argv.slice(2));
const site = loadSiteConfig(opts.rootDir);

if (opts.watch) {
  await startWatchServer({ rootDir: opts.rootDir, port: opts.port, site });
} else {
  const stats = await buildSite({ rootDir: opts.rootDir, site });
  console.log(
    `Sitio generado en dist/: ${stats.markdownPages} páginas Markdown, ${stats.tagPages} etiquetas, ${stats.totalGeneratedFiles} archivos totales en ${stats.elapsedMs.toFixed(2)} ms.`
  );
}
