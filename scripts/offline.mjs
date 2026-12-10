import { cp, readdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

await writeFile('dist/.nojekyll', '')
// The fresh URL is outside older workers' cached navigation paths.
await cp('dist/index.html', 'dist/open.html')
for (const file of ['nutrition-schema-v1.json', 'ChatGPT-Nutrition-Diary-prompt.md']) await cp('docs/' + file, 'dist/' + file)
const assets = (await readdir('dist', { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile() && !['.nojekyll', 'sw.js'].includes(entry.name))
  .map(entry => entry.parentPath.replace(/^dist\/?/, '') + (entry.parentPath === 'dist' ? '' : '/') + entry.name).sort()
const digest = createHash('sha256')
for (const file of assets) digest.update(await readFile('dist/' + file))
const cacheName = 'vitatrack-static-' + digest.digest('hex').slice(0, 16)
await writeFile('dist/sw.js', `
const scope = new URL(self.registration.scope)
const prefix = 'vitatrack:' + scope.pathname + ':'
const cacheName = prefix + ${JSON.stringify(cacheName)}
const assets = ${JSON.stringify(assets)}.map(path => new URL(path, scope).href)
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets.map(url => new Request(url, { cache: 'reload' })))))
})
self.addEventListener('message', event => {
  if (event.data === 'activate-update') self.skipWaiting()
})
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)))))
})
self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return
  if (request.mode === 'navigate' && url.pathname === scope.pathname + 'open.html') {
    event.respondWith(fetch(new Request(request, { cache: 'reload' }))
      .catch(() => caches.open(cacheName).then(cache => cache.match(new URL('open.html', scope)))))
  } else if (request.mode === 'navigate' && [scope.pathname, scope.pathname + 'index.html'].includes(url.pathname)) {
    event.respondWith(caches.open(cacheName).then(cache => cache.match(new URL('index.html', scope)).then(response => response || fetch(request))))
  } else if (assets.includes(url.href)) {
    event.respondWith(caches.open(cacheName).then(cache => cache.match(request).then(response => response || fetch(request))))
  }
})
`)
