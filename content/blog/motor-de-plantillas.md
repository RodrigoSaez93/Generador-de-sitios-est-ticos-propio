---
title: Construyendo un motor de plantillas minimalista
date: 2026-12-21
author: Rodrigo
summary: Cómo compilar interpolaciones, condicionales y bucles a un AST ligero en memoria.
tags:
  - javascript
  - plantillas
  - rendimiento
---

Un motor de plantillas no necesita miles de líneas de código si nos centramos en tres primitivas limpias:

1. **Interpolación**: `{{ variable }}` con escape HTML y `{{{ html }}}` sin escapar.
2. **Condicionales**: bloques `if` / `else` / `endif`.
3. **Bucles**: iteración sobre colecciones con `for item in lista`.

```js
const tpl = compileTemplate('<h1>{{ title }}</h1>');
console.log(tpl({ title: 'Hola mundo' }));
```

> Precompilar cada plantilla a un árbol AST una sola vez evita volver a leer y tokenizar el HTML en cada página.
