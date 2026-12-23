// 앱 파일을 저장해 인터넷 없이 실행한다. 앱을 고치면 VERSION을 올린다.
const VERSION = 'txt-reader-7';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'core.js', 'db.js', 'reader.js', 'backup.js',
  'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
// 글꼴은 크고 바뀌지 않으므로 따로 두고 새 버전에서도 다시 받지 않는다. 글꼴 파일을 바꾸면 이름의 숫자를 올린다.
const FONTS = 'txt-reader-fonts-1';
const FONT_FILES = ['nanum-myeongjo-400', 'nanum-myeongjo-700', 'gowun-batang-400', 'gowun-batang-700',
  'nanum-gothic-400', 'nanum-gothic-700', 'gowun-dodum-400', 'nanum-pen-script-400'].map(n => `font-${n}.woff2`);

self.addEventListener('install', e => e.waitUntil((async () => {
  await (await caches.open(VERSION)).addAll(FILES.map(f => new Request(f, { cache: 'reload' })));
  const fonts = await caches.open(FONTS);
  // 글꼴을 못 받아도 앱은 설치한다. 못 받은 것은 처음 쓸 때 저장한다
  await Promise.all(FONT_FILES.map(async f => { if (!await fonts.match(f)) await fonts.add(f).catch(() => {}); }));
})()));

self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('txt-reader-') && k !== VERSION && k !== FONTS) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  const font = e.request.url.endsWith('.woff2');
  e.respondWith((async () => {
    const cache = await caches.open(font ? FONTS : VERSION);
    const hit = await cache.match(e.request.mode === 'navigate' ? 'index.html' : e.request, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(e.request);
    if (font && res.status === 200) e.waitUntil(cache.put(e.request, res.clone()));
    return res;
  })());
});