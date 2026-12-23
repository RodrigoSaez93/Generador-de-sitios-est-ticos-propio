---
title: Acerca de este generador
date: 2026-12-20
layout: post
summary: Cómo funciona SitiEstático por dentro sin usar ningún framework.
tags: [arquitectura, ssg]
---

# Acerca de SitiEstático

Este sitio está generado con **cero dependencias externas**, usando únicamente los módulos nativos de Node.js (`node:fs`, `node:path`, `node:http`).

## Características incluidas

- Lector propio de **Frontmatter YAML** y conversor **Markdown a HTML**.
- Motor de plantillas propio con **layouts anidados** (`post` -> `page` -> `base`).
- Generación automática de índice, páginas de etiquetas, `rss.xml` y `sitemap.xml`.
- Servidor de desarrollo `--watch` con **Server-Sent Events (SSE)**.
