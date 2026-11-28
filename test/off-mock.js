// Faux serveur Open Food Facts pour les tests : aucun appel Internet.
import http from 'node:http';
const PRODUCTS = {
  '050200500145': { product_name: 'Tangy Original', brands: 'SunnyD', categories: 'Beverages, Fruit juices', categories_tags: ['en:beverages', 'en:fruit-juices'] },
  '3017620422003': { product_name: 'Nutella', brands: 'Nutella, Ferrero', categories_tags: ['en:spreads'] }
};
export async function startOffMock() {
  const calls = [];
  const srv = http.createServer((req, res) => {
    calls.push({ url: req.url, ua: req.headers['user-agent'] });
    const code = (req.url.match(/\/api\/v0\/product\/(\w+)\.json/) || [])[1];
    if (code === '1111111111111') { res.statusCode = 500; return res.end('erreur'); }
    if (code === '2222222222222') { res.setHeader('content-type', 'application/json'); return res.end('{pas du json'); }
    if (code === '3333333333333') return setTimeout(() => res.end('{"status":1,"product":{"product_name":"Trop tard"}}'), 1500);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(PRODUCTS[code] ? { status: 1, code, product: PRODUCTS[code] } : { status: 0, status_verbose: 'product not found' }));
  }).listen(0);
  await new Promise((ok) => srv.once('listening', ok));
  process.env.OFF_URL = `http://127.0.0.1:${srv.address().port}`;
  process.env.OFF_TIMEOUT_MS = '500';
  return { calls, close: () => srv.close() };
}
