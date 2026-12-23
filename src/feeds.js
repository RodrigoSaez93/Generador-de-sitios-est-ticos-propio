/**
 * Generadores XML desde cero para RSS 2.0 y Sitemap.xml
 */

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function generateRss({ site, pages, limit = 30 }) {
  const baseUrl = site.url.replace(/\/+$/, '');
  const nowRfc = new Date().toUTCString();
  const items = pages.slice(0, limit);

  const itemsXml = items
    .map((page) => {
      const fullUrl = `${baseUrl}${page.url}`;
      const pubDate = page.dateObj ? page.dateObj.toUTCString() : nowRfc;
      const desc = page.summary || page.description || '';
      return `    <item>
      <title>${escapeXml(page.title)}</title>
      <link>${escapeXml(fullUrl)}</link>
      <guid isPermaLink="true">${escapeXml(fullUrl)}</guid>
      <pubDate>${pubDate}</pubDate>
      <description>${escapeXml(desc)}</description>
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(site.title)}</title>
    <link>${escapeXml(baseUrl)}/</link>
    <description>${escapeXml(site.description)}</description>
    <language>${escapeXml(site.language || 'es')}</language>
    <lastBuildDate>${nowRfc}</lastBuildDate>
    <atom:link href="${escapeXml(baseUrl)}/rss.xml" rel="self" type="application/rss+xml"/>
${itemsXml}
  </channel>
</rss>
`;
}

export function generateSitemap({ site, urls }) {
  const baseUrl = site.url.replace(/\/+$/, '');

  const entriesXml = urls
    .map(({ url, lastmod }) => {
      const loc = `${baseUrl}${url}`;
      const lastmodTag = lastmod ? `\n    <lastmod>${escapeXml(lastmod)}</lastmod>` : '';
      return `  <url>
    <loc>${escapeXml(loc)}</loc>${lastmodTag}
  </url>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entriesXml}
</urlset>
`;
}
