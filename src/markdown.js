/**
 * Conversor Markdown -> HTML desde cero (cero dependencias).
 * Soporta:
 * - Encabezados (# a ######) con id automático
 * - Bloques de código cercados (```lang ... ```)
 * - Citas en bloque (> ...)
 * - Listas desordenadas (- o *) y ordenadas (1.)
 * - Reglas horizontales (---, ***)
 * - Párrafos
 * - Formato en línea: código (`code`), imágenes (![alt](url)), enlaces ([txt](url)),
 *   negrita (**txt**), cursiva (*txt* o _txt_).
 */

export function escapeHtml(str) {
  let out = '';
  let last = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    let rep = null;
    if (code === 38) rep = '&amp;';       // &
    else if (code === 60) rep = '&lt;';   // <
    else if (code === 62) rep = '&gt;';   // >
    else if (code === 34) rep = '&quot;'; // "
    else if (code === 39) rep = '&#39;';  // '
    if (rep !== null) {
      if (i > last) out += str.slice(last, i);
      out += rep;
      last = i + 1;
    }
  }
  if (last === 0) return str;
  if (last < str.length) out += str.slice(last);
  return out;
}

export function slugify(text) {
  const s = String(text);
  // Fast path para ASCII puro (evita normalize('NFD') que es muy costoso en cadenas cortas repetidas)
  let isAscii = true;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 127) {
      isAscii = false;
      break;
    }
  }
  const base = isAscii ? s : s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseInline(text) {
  // Extraemos segmentos de código en línea primero para no procesar markdown dentro de ellos
  const codePlaceholders = [];
  let processed = text.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<code>${escapeHtml(code)}</code>`);
    return `\x00CODE${idx}\x00`;
  });

  // Escapamos HTML básico en el texto restante
  processed = escapeHtml(processed);

  // Imágenes: ![alt](src)
  processed = processed.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" loading="lazy">');

  // Enlaces: [texto](href)
  processed = processed.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');

  // Negrita + cursiva / Negrita / Cursiva
  processed = processed.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  processed = processed.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  processed = processed.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  processed = processed.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  processed = processed.replace(/(^|[\s(])_([^_]+)_(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');

  // Restaurar fragmentos de código en línea
  if (codePlaceholders.length > 0) {
    processed = processed.replace(/\x00CODE(\d+)\x00/g, (_, idx) => codePlaceholders[Number(idx)]);
  }

  return processed;
}

export function renderMarkdown(md) {
  const lines = md.split(/\r?\n/);
  const out = [];

  let i = 0;
  const len = lines.length;

  while (i < len) {
    const line = lines[i];
    const trimmed = line.trim();

    // Línea vacía
    if (trimmed === '') {
      i++;
      continue;
    }

    // Bloque de código ```
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines = [];
      i++;
      while (i < len && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < len) i++; // saltar cierre ```
      const classAttr = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      out.push(`<pre><code${classAttr}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Regla horizontal
    if (/^(---|\*\*\*|___)\s*$/.test(trimmed)) {
      out.push('<hr>');
      i++;
      continue;
    }

    // Encabezados (# .. ######)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawText = headingMatch[2].replace(/\s+#+\s*$/, '');
      const id = slugify(rawText);
      out.push(`<h${level} id="${id}">${parseInline(rawText)}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote (> ...)
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < len && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${renderMarkdown(quoteLines.join('\n'))}</blockquote>`);
      continue;
    }

    // Lista desordenada (- o *)
    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < len && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(`<li>${parseInline(lines[i].trim().replace(/^[-*+]\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ul>\n${items.join('\n')}\n</ul>`);
      continue;
    }

    // Lista ordenada (1. ...)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < len && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${parseInline(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ol>\n${items.join('\n')}\n</ol>`);
      continue;
    }

    // Párrafo normal (acumula líneas contiguas que no inicien otro bloque)
    const paraLines = [trimmed];
    i++;
    while (i < len) {
      const next = lines[i].trim();
      if (
        next === '' ||
        next.startsWith('```') ||
        next.startsWith('#') ||
        next.startsWith('>') ||
        /^[-*+]\s+/.test(next) ||
        /^\d+\.\s+/.test(next) ||
        /^(---|\*\*\*|___)\s*$/.test(next)
      ) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    out.push(`<p>${parseInline(paraLines.join(' '))}</p>`);
  }

  return out.join('\n');
}
