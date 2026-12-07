// What search engines and link previews read (site audit F10): each public page names its address on the main host
// (a canonical link), the landing page's preview image is a full URL, and /sitemap.xml lists the pages meant to be
// found. The sign-in, trial, checkout and admin pages are left out; they carry "noindex" themselves.

// the pages meant to be found, by path
export const PUBLIC_PAGES = ['/', '/demo', '/help', '/legal'];

// the site's address: the main host when one is set (CANONICAL_HOST), otherwise the host asked
export function origin(canonical, url) { return 'https://' + (canonical || url.host); }

const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// a page's head with its canonical link (and, where it has them, og:url and full-URL og:image / twitter:image).
// The inline scripts are not touched, so the page's CSP hashes stay valid.
export function withCanonical(html, base, path) {
  const href = base + path;
  let out = html.replace(/(<meta (?:property|name)="(?:og|twitter):image" content=")\/(?!\/)/g, (_, a) => a + base + '/');
  const tags = '\n<link rel="canonical" href="' + esc(href) + '">' + (/property="og:title"/.test(out) && !/property="og:url"/.test(out) ? '\n<meta property="og:url" content="' + esc(href) + '">' : '');
  return out.replace('<head>', () => '<head>' + tags);
}

export function sitemap(base) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    PUBLIC_PAGES.map(p => '  <url><loc>' + esc(base + p) + '</loc></url>\n').join('') + '</urlset>\n';
}

// crawlers may read every page but the API; the sitemap is named here
export function robots(base) {
  return 'User-agent: *\nDisallow: /api/\n\nSitemap: ' + base + '/sitemap.xml\n';
}
