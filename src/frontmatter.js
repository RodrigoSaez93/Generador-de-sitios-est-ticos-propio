/**
 * Lector sencillo de Frontmatter YAML (cero dependencias).
 * Soporta:
 * - Escalares: strings (con o sin comillas), números, booleanos, null, fechas ISO.
 * - Listas en línea: tags: [js, web, ssg]
 * - Listas en bloque:
 *   tags:
 *     - js
 *     - web
 * - Objetos anidados simples por indentación (1 nivel) y comentarios (#).
 */

function parseScalar(raw) {
  const val = raw.trim();
  if (val === '') return '';
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (val === 'null' || val === '~') return null;

  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    return val.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, '\n');
  }

  if (val.startsWith('[') && val.endsWith(']')) {
    const inner = val.slice(1, -1).trim();
    if (!inner) return [];
    return splitInlineArray(inner).map(parseScalar);
  }

  if (/^-?\d+(\.\d+)?$/.test(val)) {
    return Number(val);
  }

  // Quitar comentario al final si no está entre comillas
  const hashIdx = val.indexOf(' #');
  if (hashIdx !== -1) {
    return parseScalar(val.slice(0, hashIdx));
  }

  return val;
}

function splitInlineArray(str) {
  const items = [];
  let current = '';
  let quote = null;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      current += ch;
      if (ch === quote && str[i - 1] !== '\\') quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      items.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() !== '') items.push(current.trim());
  return items;
}

export function parseYaml(yamlText) {
  const result = {};
  const lines = yamlText.split(/\r?\n/);

  let currentKey = null;
  let currentContainer = null; // 'array' | 'object' | null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = line.search(/\S/);

    // Elemento de lista en bloque: "  - item"
    if (trimmed.startsWith('- ') || trimmed === '-') {
      if (currentKey !== null) {
        if (!Array.isArray(result[currentKey])) {
          result[currentKey] = [];
          currentContainer = 'array';
        }
        const itemVal = trimmed === '-' ? '' : trimmed.slice(2);
        result[currentKey].push(parseScalar(itemVal));
        continue;
      }
    }

    // Propiedad anidada (indentada) dentro de un objeto
    if (indent > 0 && currentKey !== null && currentContainer === 'object') {
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx !== -1) {
        const subKey = trimmed.slice(0, colonIdx).trim();
        const subVal = trimmed.slice(colonIdx + 1).trim();
        result[currentKey][subKey] = parseScalar(subVal);
        continue;
      }
    }

    // Par clave: valor de nivel raíz
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx !== -1) {
      const key = trimmed.slice(0, colonIdx).trim();
      const rest = trimmed.slice(colonIdx + 1).trim();

      if (rest === '') {
        currentKey = key;
        // Miramos la siguiente línea no vacía para saber si es lista u objeto
        let nextNonEmpty = '';
        for (let j = i + 1; j < lines.length; j++) {
          const t = lines[j].trim();
          if (t && !t.startsWith('#')) {
            nextNonEmpty = t;
            break;
          }
        }
        if (nextNonEmpty.startsWith('- ') || nextNonEmpty === '-') {
          result[key] = [];
          currentContainer = 'array';
        } else {
          result[key] = {};
          currentContainer = 'object';
        }
      } else {
        currentKey = null;
        currentContainer = null;
        result[key] = parseScalar(rest);
      }
    }
  }

  return result;
}

export function parseFrontmatter(rawContent) {
  // Soporta BOM opcional y delimitador ---
  const content = rawContent.charCodeAt(0) === 0xfeff ? rawContent.slice(1) : rawContent;

  if (!content.startsWith('---')) {
    return { data: {}, body: content };
  }

  const firstNewline = content.indexOf('\n');
  if (firstNewline === -1) {
    return { data: {}, body: content };
  }

  const headerLine = content.slice(0, firstNewline).trim();
  if (headerLine !== '---') {
    return { data: {}, body: content };
  }

  // Buscar cierre "\n---"
  let searchFrom = firstNewline;
  while (true) {
    const endIdx = content.indexOf('\n---', searchFrom);
    if (endIdx === -1) {
      return { data: {}, body: content };
    }
    const afterEnd = endIdx + 4;
    const nextChar = content[afterEnd];
    if (nextChar === undefined || nextChar === '\n' || nextChar === '\r') {
      const yamlBlock = content.slice(firstNewline + 1, endIdx);
      let bodyStart = afterEnd;
      if (content[bodyStart] === '\r') bodyStart++;
      if (content[bodyStart] === '\n') bodyStart++;
      return {
        data: parseYaml(yamlBlock),
        body: content.slice(bodyStart)
      };
    }
    searchFrom = afterEnd;
  }
}
