---
title: Recarga en vivo con Server-Sent Events
date: 2026-12-19
author: Rodrigo
summary: Por qué SSE es ideal para recargar el navegador en modo --watch sin necesitar WebSockets.
tags: [sse, node, web]
---

Para recargar el navegador automáticamente cuando guardas un archivo `.md` o `.html`, **Server-Sent Events (SSE)** es mucho más simple que WebSockets:

- Funciona sobre una conexión HTTP estándar (`text/event-stream`).
- El navegador reconecta solo usando la API nativa `EventSource('/__sse')`.
- No requiere implementar el handshake binario ni el framing de WebSockets.
