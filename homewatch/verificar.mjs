// Confere o testador contra um servidor local que imita transmissões boas e ruins.
// Como usar: node --test homewatch/verificar.mjs
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { after, before, test } from 'node:test'
import { buildChannels, checkLink, createTester, parsePlaylist, selectLinks, toM3U } from './testar-canais.mjs'

const ts = Buffer.alloc(188 * 4)
for (let i = 0; i < 4; i++) ts[i * 188] = 0x47
const media = '#EXTM3U\n#EXTINF:4,\nseg.ts\n'
const routes = {
  '/media.m3u8': media,
  '/master.m3u8': '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\ngone.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nmedia.m3u8\n',
  '/seg.ts': ts,
  '/html.m3u8': '<!DOCTYPE html><html></html>',
  '/empty.m3u8': '#EXTM3U\n',
  '/noseg.m3u8': '#EXTM3U\n#EXTINF:4,\nmissing.ts\n'
}
let server
let base
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/hang') return
    if (req.url === '/endless') {
      res.write(ts)
      const timer = setInterval(() => res.write(Buffer.concat(Array(8).fill(ts))), 5)
      return res.on('close', () => clearInterval(timer))
    }
    if (req.url === '/redirect') return res.writeHead(302, { Location: '/media.m3u8' }).end()
    if (req.url === '/referrer' && req.headers.referer !== 'https://ok.test') return res.writeHead(403).end()
    const body = req.url === '/referrer' ? media : routes[req.url]
    if (!body) return res.writeHead(404).end()
    res.end(body)
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => {
  server.closeAllConnections()
  server.close()
})

for (const [route, ok] of [
  ['/media.m3u8', true], ['/master.m3u8', true], ['/redirect', true], ['/endless', true],
  ['/html.m3u8', false], ['/empty.m3u8', false], ['/noseg.m3u8', false], ['/404', false], ['/hang', false]
]) {
  test(`${route} ${ok ? 'funciona' : 'falha'}`, async () => {
    assert.equal((await checkLink({ url: base + route }, 1000)).ok, ok)
  })
}

test('envia o referrer', async () => {
  assert.equal((await checkLink({ url: `${base}/referrer`, referrer: 'https://ok.test' })).ok, true)
  assert.equal((await checkLink({ url: `${base}/referrer` })).ok, false)
})

test('lê as listas reais e tira os canais pagos', async () => {
  const text = await readFile(new URL('../streams/br.m3u', import.meta.url), 'utf8')
  const paidText = await readFile(new URL('./canais-pagos.txt', import.meta.url), 'utf8')
  const paid = new Set(paidText.split(/\r?\n/).filter(l => l && !l.startsWith('#')))
  const links = parsePlaylist(text)
  assert.equal(links.length, text.match(/^#EXTINF/gm).length)
  assert.ok(links.every(l => l.name && l.url))
  const kept = selectLinks(links, { paid })
  assert.ok(kept.length < links.length)
  assert.ok(!kept.some(l => /sportv|globonews|telecine|espn/i.test(l.name)))
  assert.ok(kept.some(l => l.id === 'TVCultura.br'))
})

test('junta links repetidos e escolhe a melhor qualidade', () => {
  const links = parsePlaylist(
    '#EXTM3U\n#EXTINF:-1 tvg-id="A.br@SD",Canal A (480p)\nhttp://a/1\n' +
      '#EXTINF:-1 tvg-id="A.br@HD",Canal A (1080p) [Not 24/7]\n#EXTVLCOPT:http-referrer=http://r\nhttp://a/2\n'
  )
  const info = new Map([['A.br', { categories: ['news'] }]])
  const channels = buildChannels(links.map(link => ({ link, format: 'hls' })), info)
  assert.equal(channels.length, 1)
  assert.equal(channels[0].links.length, 2)
  assert.equal(
    toM3U(channels),
    '#EXTM3U\n#EXTINF:-1 tvg-id="A.br" group-title="Notícias",Canal A\n#EXTVLCOPT:http-referrer=http://r\nhttp://a/2\n'
  )
})

test('vai mais devagar quando o servidor recusa por excesso de pedidos', async () => {
  let last = 0
  const check = async () => {
    const now = Date.now()
    const tooFast = now - last < 25
    last = now
    return tooFast ? { ok: false, reason: 'HTTP 429' } : { ok: true }
  }
  const run = createTester({ check, interval: 0, slowInterval: 40, pause: 40 })
  const results = await Promise.all(Array.from({ length: 8 }, () => run({ url: 'http://a.test/x' })))
  assert.ok(results.every(r => r.ok))
})

test('desiste de um link quebrado depois de duas tentativas', async () => {
  let calls = 0
  const run = createTester({ check: async () => (calls++, { ok: false, reason: 'HTTP 404' }), interval: 0 })
  assert.equal((await run({ url: 'http://a.test/x' })).ok, false)
  assert.equal(calls, 2)
})
