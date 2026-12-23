/**
 * Motor de plantillas propio y minimalista.
 * Únicamente soporta:
 * 1. Interpolación:
 *    - {{ variable }} o {{ obj.prop }} (escapa HTML por seguridad)
 *    - {{{ rawHtml }}} (sin escapar, para incrustar contenido HTML / layouts)
 * 2. Condicionales:
 *    - {% if condicion %} ... {% else %} ... {% endif %}
 *      (también soporta negación simple: {% if !condicion %})
 * 3. Bucles:
 *    - {% for item in lista %} ... {% endfor %}
 *
 * Incluye tanto:
 * - renderString(template, context): intérprete directo (usado en la versión base sin optimizar)
 * - compileTemplate(template): compilador a AST pre-parseado en memoria (usado en la versión optimizada)
 */

import { escapeHtml } from './markdown.js';

/**
 * Resuelve una ruta tipo "post.author.name" o "." sobre una pila de ámbitos o un objeto.
 */
export function lookupPath(scopes, pathExpr) {
  const clean = pathExpr.trim();
  if (clean === '.') {
    return scopes[scopes.length - 1];
  }

  const parts = clean.split('.');
  const first = parts[0];

  let base = undefined;
  for (let i = scopes.length - 1; i >= 0; i--) {
    const scope = scopes[i];
    if (scope !== null && typeof scope === 'object' && first in scope) {
      base = scope[first];
      break;
    }
  }

  for (let j = 1; j < parts.length; j++) {
    if (base === null || base === undefined) return undefined;
    base = base[parts[j]];
  }
  return base;
}

export function isTruthy(val) {
  if (Array.isArray(val)) return val.length > 0;
  return Boolean(val);
}

/**
 * Extrae metadatos de layout superior en una plantilla:
 * Ejemplo en primera línea: <!-- layout: base --> o frontmatter --- layout: base ---
 */
export function extractTemplateLayout(source) {
  const commentMatch = /^\s*<!--\s*layout:\s*([a-zA-Z0-9_-]+)\s*-->\s*\r?\n?/.exec(source);
  if (commentMatch) {
    return {
      parentLayout: commentMatch[1],
      templateBody: source.slice(commentMatch[0].length)
    };
  }
  return {
    parentLayout: null,
    templateBody: source
  };
}

/**
 * Tokeniza una plantilla en tokens planos:
 * - { type: 'text', value }
 * - { type: 'raw', expr }      -> {{{ expr }}}
 * - { type: 'interp', expr }   -> {{ expr }}
 * - { type: 'if', expr, negate }
 * - { type: 'else' }
 * - { type: 'endif' }
 * - { type: 'for', item, list }
 * - { type: 'endfor' }
 */
const TOKEN_REGEX = /(\{\{\{[\s\S]*?\}\}\}|\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\})/g;

export function tokenize(source) {
  const tokens = [];
  let lastIndex = 0;
  TOKEN_REGEX.lastIndex = 0;

  let match;
  while ((match = TOKEN_REGEX.exec(source)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', value: source.slice(lastIndex, match.index) });
    }
    const raw = match[0];

    if (raw.startsWith('{{{')) {
      tokens.push({ type: 'raw', expr: raw.slice(3, -3).trim() });
    } else if (raw.startsWith('{{')) {
      tokens.push({ type: 'interp', expr: raw.slice(2, -2).trim() });
    } else {
      const tag = raw.slice(2, -2).trim();
      if (tag.startsWith('if ')) {
        let expr = tag.slice(3).trim();
        let negate = false;
        if (expr.startsWith('!')) {
          negate = true;
          expr = expr.slice(1).trim();
        }
        tokens.push({ type: 'if', expr, negate });
      } else if (tag === 'else') {
        tokens.push({ type: 'else' });
      } else if (tag === 'endif') {
        tokens.push({ type: 'endif' });
      } else if (tag.startsWith('for ')) {
        const m = /^for\s+([a-zA-Z_$][\w$]*)\s+in\s+([a-zA-Z_$][\w$.]*)$/.exec(tag);
        if (!m) {
          throw new Error(`Sintaxis inválida en bucle: {% ${tag} %}`);
        }
        tokens.push({ type: 'for', item: m[1], list: m[2] });
      } else if (tag === 'endfor') {
        tokens.push({ type: 'endfor' });
      } else {
        throw new Error(`Etiqueta de plantilla desconocida: {% ${tag} %}`);
      }
    }

    lastIndex = TOKEN_REGEX.lastIndex;
  }

  if (lastIndex < source.length) {
    tokens.push({ type: 'text', value: source.slice(lastIndex) });
  }

  return tokens;
}

/**
 * Construye el árbol AST a partir de los tokens.
 */
export function parseAST(tokens) {
  const root = [];
  const stack = [{ type: 'root', children: root }];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const current = stack[stack.length - 1];

    if (tok.type === 'text' || tok.type === 'raw' || tok.type === 'interp') {
      current.children.push({
        ...tok,
        parts: tok.expr ? tok.expr.split('.') : null
      });
    } else if (tok.type === 'if') {
      const node = {
        type: 'if',
        expr: tok.expr,
        parts: tok.expr.split('.'),
        negate: tok.negate,
        consequent: [],
        alternate: []
      };
      current.children.push(node);
      stack.push({ type: 'if-branch', node, children: node.consequent });
    } else if (tok.type === 'else') {
      if (current.type !== 'if-branch') {
        throw new Error('{% else %} inesperado fuera de {% if %}');
      }
      current.children = current.node.alternate;
    } else if (tok.type === 'endif') {
      if (current.type !== 'if-branch') {
        throw new Error('{% endif %} sin {% if %} correspondiente');
      }
      stack.pop();
    } else if (tok.type === 'for') {
      const node = {
        type: 'for',
        item: tok.item,
        list: tok.list,
        parts: tok.list.split('.'),
        body: []
      };
      current.children.push(node);
      stack.push({ type: 'for', node, children: node.body });
    } else if (tok.type === 'endfor') {
      if (current.type !== 'for') {
        throw new Error('{% endfor %} sin {% for %} correspondiente');
      }
      stack.pop();
    }
  }

  if (stack.length !== 1) {
    const unclosed = stack[stack.length - 1];
    throw new Error(`Bloque sin cerrar en plantilla: ${unclosed.type}`);
  }

  return root;
}

function lookupParts(scopes, parts) {
  if (parts.length === 1 && parts[0] === '.') {
    return scopes[scopes.length - 1];
  }
  const first = parts[0];
  let base = undefined;
  for (let i = scopes.length - 1; i >= 0; i--) {
    const scope = scopes[i];
    if (scope !== null && typeof scope === 'object' && first in scope) {
      base = scope[first];
      break;
    }
  }
  for (let j = 1; j < parts.length; j++) {
    if (base === null || base === undefined) return undefined;
    base = base[parts[j]];
  }
  return base;
}

function evalNodes(nodes, scopes, out) {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    switch (node.type) {
      case 'text':
        out.push(node.value);
        break;
      case 'raw': {
        const val = lookupParts(scopes, node.parts);
        if (val !== undefined && val !== null) out.push(String(val));
        break;
      }
      case 'interp': {
        const val = lookupParts(scopes, node.parts);
        if (val !== undefined && val !== null) out.push(escapeHtml(String(val)));
        break;
      }
      case 'if': {
        const rawVal = lookupParts(scopes, node.parts);
        const cond = node.negate ? !isTruthy(rawVal) : isTruthy(rawVal);
        if (cond) {
          evalNodes(node.consequent, scopes, out);
        } else if (node.alternate.length > 0) {
          evalNodes(node.alternate, scopes, out);
        }
        break;
      }
      case 'for': {
        const list = lookupParts(scopes, node.parts);
        if (Array.isArray(list) && list.length > 0) {
          const loopScope = {};
          scopes.push(loopScope);
          for (let j = 0; j < list.length; j++) {
            loopScope[node.item] = list[j];
            loopScope.loop = {
              index: j + 1,
              index0: j,
              first: j === 0,
              last: j === list.length - 1
            };
            evalNodes(node.body, scopes, out);
          }
          scopes.pop();
        }
        break;
      }
    }
  }
}

/**
 * Compila una plantilla directamente a una función JavaScript JIT (`new Function`)
 * para eliminar cualquier sobrecarga de interpretación o recorridos de AST por página.
 */
function jsPathExpr(parts) {
  if (parts.length === 1 && parts[0] === '.') {
    return '_s[_s.length - 1]';
  }
  const first = JSON.stringify(parts[0]);
  const rest = JSON.stringify(parts.slice(1));
  return `_lookup(_s, ${first}, ${rest})`;
}

export function lookupFast(scopes, first, rest) {
  let base = undefined;
  for (let i = scopes.length - 1; i >= 0; i--) {
    const scope = scopes[i];
    if (scope !== null && typeof scope === 'object' && first in scope) {
      base = scope[first];
      break;
    }
  }
  for (let j = 0; j < rest.length; j++) {
    if (base === null || base === undefined) return undefined;
    base = base[rest[j]];
  }
  return base;
}

function emitJsNodes(nodes, code, varCounter) {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.type === 'text') {
      code.push(`_o += ${JSON.stringify(node.value)};`);
    } else if (node.type === 'raw') {
      const expr = jsPathExpr(node.parts);
      code.push(`{ const _v = ${expr}; if (_v !== undefined && _v !== null) _o += _v; }`);
    } else if (node.type === 'interp') {
      const expr = jsPathExpr(node.parts);
      code.push(`{ const _v = ${expr}; if (_v !== undefined && _v !== null) _o += _esc(String(_v)); }`);
    } else if (node.type === 'if') {
      const expr = jsPathExpr(node.parts);
      const cond = node.negate ? `!_truthy(${expr})` : `_truthy(${expr})`;
      code.push(`if (${cond}) {`);
      emitJsNodes(node.consequent, code, varCounter);
      if (node.alternate.length > 0) {
        code.push(`} else {`);
        emitJsNodes(node.alternate, code, varCounter);
      }
      code.push(`}`);
    } else if (node.type === 'for') {
      const id = ++varCounter.n;
      const listVar = `_l${id}`;
      const idxVar = `_i${id}`;
      const scopeVar = `_sc${id}`;
      const expr = jsPathExpr(node.parts);
      code.push(`{ const ${listVar} = ${expr}; if (Array.isArray(${listVar}) && ${listVar}.length > 0) {`);
      code.push(`  const ${scopeVar} = {}; _s.push(${scopeVar});`);
      code.push(`  for (let ${idxVar} = 0; ${idxVar} < ${listVar}.length; ${idxVar}++) {`);
      code.push(`    ${scopeVar}[${JSON.stringify(node.item)}] = ${listVar}[${idxVar}];`);
      code.push(`    _s[_s.length - 1] = ${scopeVar};`);
      emitJsNodes(node.body, code, varCounter);
      code.push(`  } _s.pop(); } }`);
    }
  }
}

export function compileTemplate(source) {
  const { parentLayout, templateBody } = extractTemplateLayout(source);
  const ast = parseAST(tokenize(templateBody));

  const code = ['let _o = ""; const _s = [ctx];'];
  emitJsNodes(ast, code, { n: 0 });
  code.push('return _o;');

  const compiledFn = new Function('_esc', '_truthy', '_lookup', 'ctx', code.join('\n'));
  const renderFn = (context) => compiledFn(escapeHtml, isTruthy, lookupFast, context);

  renderFn.parentLayout = parentLayout;
  return renderFn;
}

/**
 * Intérprete directo sin compilación JIT (para comparar con la versión sin optimizar).
 */
export function interpretTemplate(source, context) {
  const { parentLayout, templateBody } = extractTemplateLayout(source);
  const ast = parseAST(tokenize(templateBody));
  const out = [];
  evalNodes(ast, [context], out);
  return { html: out.join(''), parentLayout };
}

/**
 * Renderiza una cadena de plantilla parseándola al vuelo (sin caché).
 */
export function renderTemplateString(source, context) {
  const fn = compileTemplate(source);
  return fn(context);
}

/**
 * Renderiza un layout aplicando anidamiento arbitrario (p. ej. post -> page -> base).
 * @param {string} layoutName Nombre del layout inicial (ej. "post")
 * @param {object} context Variables disponibles en las plantillas
 * @param {Map<string, Function>} compiledLayouts Mapa nombre -> función compilada
 */
export function renderWithLayouts(layoutName, context, compiledLayouts) {
  let currentName = layoutName;
  let currentContent = context.content ?? '';
  const visited = new Set();

  while (currentName) {
    if (visited.has(currentName)) {
      throw new Error(`Ciclo infinito de layouts detectado en "${currentName}"`);
    }
    visited.add(currentName);

    const tpl = compiledLayouts.get(currentName);
    if (!tpl) {
      throw new Error(`No se encontró la plantilla "${currentName}.html"`);
    }

    currentContent = tpl({ ...context, content: currentContent });
    currentName = tpl.parentLayout;
  }

  return currentContent;
}
