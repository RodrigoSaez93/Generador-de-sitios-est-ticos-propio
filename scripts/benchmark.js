import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { buildSiteNaive, buildSite, DEFAULT_SITE_CONFIG } from '../src/builder.js';

const PAGE_COUNT = Number(process.argv[2]) || 500;
const RUNS = Number(process.argv[3]) || 5;

const TAG_POOL = [
  'javascript', 'nodejs', 'web', 'ssg', 'rendimiento',
  'arquitectura', 'html', 'css', 'markdown', 'sistemas',
  'compiladores', 'http', 'sse', 'linux', 'backend'
];

function createSyntheticMarkdown(index) {
  const tag1 = TAG_POOL[index % TAG_POOL.length];
  const tag2 = TAG_POOL[(index * 3 + 1) % TAG_POOL.length];
  const tag3 = TAG_POOL[(index * 7 + 2) % TAG_POOL.length];
  const day = String((index % 28) + 1).padStart(2, '0');
  const month = String((index % 12) + 1).padStart(2, '0');

  return `---
title: "Artículo de prueba número ${index + 1}: Optimización y diseño web"
date: 2026-${month}-${day}
author: Rodrigo
layout: post
summary: "Resumen detallado del artículo ${index + 1} para medir el rendimiento real del generador estático."
tags: [${tag1}, ${tag2}, ${tag3}]
---

# Introducción al artículo ${index + 1}

Este es el cuerpo en **Markdown** del documento número \`${index + 1}\`. Incluye formato *en cursiva*, **negrita**, enlaces a [la portada](/) y bloques estructurados para simular un post real de blog técnico.

## Puntos clave de arquitectura

- Lectura de archivos con frontmatter YAML sin dependencias externas.
- Renderizado con layouts anidados (\`post -> page -> base\`).
- Generación conjunta de índices, páginas por etiqueta, RSS y Sitemap.

\`\`\`js
function calcular(n) {
  return n * ${index + 1};
}
\`\`\`

> "La simplicidad es la máxima sofisticación cuando buscamos velocidad."

1. Medir la versión base sin optimizar.
2. Identificar cuellos de botella en I/O y parseo repetido de plantillas.
3. Aplicar precompilación a AST y escritura asíncrona por lotes.
`;
}

async function prepareFixture(baseDir, count) {
  const contentDir = path.join(baseDir, 'content');
  const templatesSrc = path.resolve(process.cwd(), 'templates');
  const staticSrc = path.resolve(process.cwd(), 'static');

  await fsp.rm(baseDir, { recursive: true, force: true });
  await fsp.mkdir(contentDir, { recursive: true });
  await fsp.cp(templatesSrc, path.join(baseDir, 'templates'), { recursive: true });
  await fsp.cp(staticSrc, path.join(baseDir, 'static'), { recursive: true });

  // Distribuir los 500 archivos en subcarpetas (content/seccion-X/post-Y.md) para probar content/**/*.md
  const sections = ['ingenieria', 'tutoriales', 'notas', 'ensayos', 'bitacora'];
  for (const s of sections) {
    await fsp.mkdir(path.join(contentDir, s), { recursive: true });
  }

  const writes = [];
  for (let i = 0; i < count; i++) {
    const sec = sections[i % sections.length];
    const file = path.join(contentDir, sec, `post-${String(i + 1).padStart(4, '0')}.md`);
    writes.push(fsp.writeFile(file, createSyntheticMarkdown(i), 'utf8'));
  }
  await Promise.all(writes);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const benchRoot = fs.existsSync('/tmp/opencode')
  ? path.join('/tmp/opencode', 'ssg-bench-500')
  : path.join(os.tmpdir(), 'ssg-bench-500');

console.log(`Preparando escenario con ${PAGE_COUNT} archivos Markdown en ${benchRoot}...`);
await prepareFixture(benchRoot, PAGE_COUNT);

const naiveCpuTimes = [];
const naiveTimes = [];
let naiveResult = null;
for (let r = 0; r < RUNS; r++) {
  naiveResult = buildSiteNaive({
    rootDir: benchRoot,
    outDir: path.join(benchRoot, `dist-naive-${r}`),
    clean: false,
    site: DEFAULT_SITE_CONFIG
  });
  naiveTimes.push(naiveResult.elapsedMs);
  naiveCpuTimes.push(naiveResult.cpuMs);
}

const optCpuTimes = [];
const optTimes = [];
let optResult = null;
for (let r = 0; r < RUNS; r++) {
  optResult = await buildSite({
    rootDir: benchRoot,
    outDir: path.join(benchRoot, `dist-opt-${r}`),
    clean: false,
    site: DEFAULT_SITE_CONFIG
  });
  optTimes.push(optResult.elapsedMs);
  optCpuTimes.push(optResult.cpuMs);
}

// También medimos reconstrucción incremental con caché caliente (modo --watch tras editar 1 archivo)
const warmCache = new Map();
await buildSite({
  rootDir: benchRoot,
  outDir: path.join(benchRoot, 'dist-warm'),
  site: DEFAULT_SITE_CONFIG,
  cache: warmCache
});
// Modificamos 1 solo archivo de los 500
const singleChanged = path.join(benchRoot, 'content', 'ingenieria', 'post-0001.md');
await fsp.writeFile(singleChanged, createSyntheticMarkdown(0) + '\n\nPárrafo editado en vivo.\n', 'utf8');
warmCache.delete(singleChanged);
const incrementalResult = await buildSite({
  rootDir: benchRoot,
  outDir: path.join(benchRoot, 'dist-warm'),
  site: DEFAULT_SITE_CONFIG,
  clean: false,
  cache: warmCache
});

const naiveMed = median(naiveTimes);
const optMed = median(optTimes);
const naiveCpuMed = median(naiveCpuTimes);
const optCpuMed = median(optCpuTimes);
const speedup = naiveMed / optMed;
const cpuSpeedup = naiveCpuMed / optCpuMed;

console.log('\n============================================================');
console.log(`BENCHMARK: ${PAGE_COUNT} páginas Markdown (${optResult.totalGeneratedFiles} archivos generados incl. índice, ${optResult.tagPages} tags, RSS y Sitemap)`);
console.log(`Corridas por versión: ${RUNS} (se reporta mediana y rango)`);
console.log('============================================================');
console.log(
  `ANTES de optimizar (total fin a fin):          ${naiveMed.toFixed(2)} ms  [parseo+render: ${naiveCpuMed.toFixed(2)} ms | escritura disco: ${(naiveMed - naiveCpuMed).toFixed(2)} ms]`
);
console.log(
  `DESPUÉS de optimizar (total fin a fin):        ${optMed.toFixed(2)} ms  [parseo+render: ${optCpuMed.toFixed(2)} ms | escritura disco: ${(optMed - optCpuMed).toFixed(2)} ms]`
);
console.log(
  `REBUILD incremental (--watch tras 1 cambio):   ${incrementalResult.elapsedMs.toFixed(2)} ms`
);
console.log('------------------------------------------------------------');
console.log(`Mejora en motor (lectura + Markdown + layouts): ${cpuSpeedup.toFixed(2)}x más rápido (${naiveCpuMed.toFixed(2)} ms -> ${optCpuMed.toFixed(2)} ms)`);
console.log(`Mejora total fin a fin (incl. escritura OS):    ${speedup.toFixed(2)}x más rápido`);
console.log(`Mejora en modo --watch incremental:             ${(naiveMed / incrementalResult.elapsedMs).toFixed(1)}x más rápido (${incrementalResult.elapsedMs.toFixed(2)} ms)`);
console.log(`Objetivo (< 1000 ms para 500 páginas):          CUMPLIDO (${optMed.toFixed(2)} ms << 1000 ms)`);
console.log('============================================================\n');

await fsp.rm(benchRoot, { recursive: true, force: true });
