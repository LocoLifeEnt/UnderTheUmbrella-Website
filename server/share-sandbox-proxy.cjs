const http = require('http');
const crypto = require('crypto');

const HOST = process.env.UTU_SHARE_HOST || '127.0.0.1';
const PORT = Number(process.env.UTU_SHARE_PORT || 8891);
const TOKEN = process.env.UTU_SHARE_TOKEN || crypto.randomBytes(18).toString('hex');
const FRONTEND = new URL(process.env.UTU_SHARE_FRONTEND || 'http://127.0.0.1:4173');
const BACKEND = new URL(process.env.UTU_SHARE_BACKEND || 'http://127.0.0.1:8790');
const AVAILABILITY = new URL(process.env.UTU_SHARE_AVAILABILITY || 'http://127.0.0.1:8787');

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    ...headers,
  });
  res.end(body);
}

function notFound(res) {
  send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
}

function targetFor(pathname) {
  if (pathname === '/api/availability' || pathname.startsWith('/availability/')) return AVAILABILITY;
  if (pathname === '/health' || pathname.startsWith('/api/')) return BACKEND;
  return FRONTEND;
}

function filteredHeaders(reqHeaders, target) {
  const headers = { ...reqHeaders };
  delete headers.host;
  delete headers.connection;
  delete headers['proxy-connection'];
  delete headers['upgrade'];
  headers.host = target.host;
  headers['accept-encoding'] = 'identity';
  return headers;
}

function rewriteHtml(body, externalBase, tokenBase) {
  const apiBase = `${externalBase}${tokenBase}`;
  const modeParam = `mode=development&api=${encodeURIComponent(apiBase)}`;
  let html = body.toString('utf8');
  html = html.replace(/<head>/i, `<head>\n  <base href="${tokenBase}/">`);
  html = html.replace(/href="pages\//g, `href="${tokenBase}/pages/`);
  html = html.replace(/href="\.\.\//g, `href="${tokenBase}/`);
  html = html.replace(/href="\/pages\//g, `href="${tokenBase}/pages/`);
  html = html.replace(/src="\/assets\//g, `src="${tokenBase}/assets/`);
  html = html.replace(/href="\/assets\//g, `href="${tokenBase}/assets/`);
  html = html.replace('</head>', `  <script>try{localStorage.setItem('utu-api-mode','development');localStorage.setItem('utu-api-base','${apiBase}');}catch(e){}</script>\n</head>`);
  html = html.replace(/href="([^"#?]+\.html)"/g, (m, href) => `href="${href}?${modeParam}"`);
  return Buffer.from(html, 'utf8');
}

function proxy(req, res, pathname, externalBase, tokenBase) {
  const target = targetFor(pathname);
  const targetUrl = new URL(pathname + req.url.split('?').slice(1).join('?'), target);
  const upstream = http.request(targetUrl, {
    method: req.method,
    headers: filteredHeaders(req.headers, target),
  }, (upstreamRes) => {
    const chunks = [];
    upstreamRes.on('data', (chunk) => chunks.push(chunk));
    upstreamRes.on('end', () => {
      let body = Buffer.concat(chunks);
      const headers = { ...upstreamRes.headers };
      delete headers['content-length'];
      delete headers['content-encoding'];
      headers['Access-Control-Allow-Origin'] = externalBase;
      headers['Access-Control-Allow-Credentials'] = 'true';
      headers['X-Robots-Tag'] = 'noindex, nofollow';
      const type = String(headers['content-type'] || '');
      if (type.includes('text/html')) body = rewriteHtml(body, externalBase, tokenBase);
      res.writeHead(upstreamRes.statusCode || 502, headers);
      res.end(body);
    });
  });
  upstream.on('error', (error) => send(res, 502, `Sandbox proxy upstream error: ${error.message}`, { 'Content-Type': 'text/plain; charset=utf-8' }));
  req.pipe(upstream);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
  const tokenBase = `/t/${TOKEN}`;
  const externalProto = req.headers['x-forwarded-proto'] || 'http';
  const externalHost = req.headers['x-forwarded-host'] || req.headers.host || `${HOST}:${PORT}`;
  const externalBase = `${externalProto}://${externalHost}`;

  if (url.pathname === '/favicon.ico') return send(res, 204, '');
  if (url.pathname === '/') return notFound(res);
  if (url.pathname === `${tokenBase}/share-health`) {
    return send(res, 200, JSON.stringify({ ok: true, tokenProtected: true, frontend: FRONTEND.href, backend: BACKEND.href }, null, 2), { 'Content-Type': 'application/json; charset=utf-8' });
  }
  if (!url.pathname.startsWith(`${tokenBase}/`)) return notFound(res);
  const stripped = url.pathname.slice(tokenBase.length) || '/';
  req.url = stripped + url.search;
  proxy(req, res, stripped, externalBase, tokenBase);
});

server.listen(PORT, HOST, () => {
  console.log(`UDA share sandbox proxy listening at http://${HOST}:${PORT}/t/${TOKEN}/`);
  console.log(`Health: http://${HOST}:${PORT}/t/${TOKEN}/share-health`);
  console.log('Root intentionally returns 404. Keep this temporary tunnel private.');
});
