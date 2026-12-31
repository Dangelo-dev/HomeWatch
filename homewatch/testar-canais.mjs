// Testa os canais brasileiros a partir da internet da sua casa e guarda só os que funcionam.
// Precisa apenas do Node.js 20 ou mais novo. Como usar: veja LEIA-ME.md.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const OUT_DIR = path.join(DIR, 'lista')
const SOURCES = ['br.m3u', 'br_pluto.m3u', 'br_samsung.m3u']
const SOURCE_URL = 'https://raw.githubusercontent.com/iptv-org/iptv/master/streams/'
const API_URL = 'https://iptv-org.github.io/api/'
const TIMEOUT = 15000
const PARALLEL = 12
const MAX_TEXT = 2 * 1024 * 1024
const MAX_VARIANTS = 3
const DEFAULT_AGENT = 'Mozilla/5.0'

const CATEGORIES = {
  news: 'Notícias',
  sports: 'Esportes',
  kids: 'Infantil',
  animation: 'Animação',
  movies: 'Filmes',
  series: 'Séries',
  classic: 'Clássicos',
  comedy: 'Comédia',
  music: 'Música',
  documentary: 'Documentários',
  education: 'Educação',
  culture: 'Cultura',
  science: 'Ciência',
  religious: 'Religiosos',
  legislative: 'Legislativo',
  public: 'Públicos',
  business: 'Negócios',
  cooking: 'Culinária',
  travel: 'Viagem',
  outdoor: 'Natureza e aventura',
  auto: 'Carros',
  lifestyle: 'Estilo de vida',
  family: 'Família',
  entertainment: 'Entretenimento',
  relax: 'Relaxar',
  weather: 'Tempo',
  shop: 'Compras',
  interactive: 'Interativo',
  general: 'TV aberta e geral'
}
const OTHER = 'Outros'

export function parsePlaylist(text, fallbackCategory = OTHER) {
  const links = []
  let current = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('#EXTINF')) {
      const title = line.match(/^#EXTINF:[^"]*(?:"[^"]*"[^",]*)*,(.*)$/)?.[1] ?? ''
      const id = (line.match(/tvg-id="([^"]*)"/)?.[1] ?? '').split('@')[0]
      current = {
        id,
        name: title.replace(/(\s*(\(\d+[pi]\)|\[[^\]]*\]))+$/i, '').trim(),
        quality: Number(title.match(/\((\d+)[pi]\)/i)?.[1] ?? 0),
        fallbackCategory
      }
    } else if (current && line.startsWith('#EXTVLCOPT:')) {
      const [, key, value] = line.match(/^#EXTVLCOPT:([^=]+)=(.*)$/) ?? []
      if (key === 'http-referrer') current.referrer = value
      if (key === 'http-user-agent') current.userAgent = value
    } else if (current && line && !line.startsWith('#')) {
      links.push({ ...current, url: line })
      current = null
    }
  }
  return links
}

async function download(url, link, signal, maxBytes) {
  const headers = { 'User-Agent': link.userAgent || DEFAULT_AGENT }
  if (link.referrer) headers.Referer = link.referrer
  const response = await fetch(url, { headers, signal })
  if (!response.ok) {
    await response.body?.cancel()
    const error = new Error(`HTTP ${response.status}`)
    if (response.status === 429) error.retryAfter = Number(response.headers.get('retry-after')) || 0
    throw error
  }
  const chunks = []
  let size = 0
  // Sair do laço fecha a conexão, então transmissões sem fim não são problema
  for await (const chunk of response.body ?? []) {
    chunks.push(chunk)
    size += chunk.length
    const isPlaylist = Buffer.from(chunks[0]).toString('utf8', 0, 16).includes('#EXTM3U')
    if (size >= (isPlaylist ? MAX_TEXT : maxBytes)) break
  }
  return { url: response.url, body: Buffer.concat(chunks) }
}

const isText = body => /^\uFEFF?\s*(#EXTM3U|<(!doctype|html|head|body|\?xml|error)|\{)/i.test(body.toString('utf8', 0, 256))
const isPlaylist = body => /^\uFEFF?\s*#EXTM3U/.test(body.toString('utf8', 0, 64))
// Pacotes de vídeo MPEG-TS começam com 0x47 a cada 188 bytes; MP4 traz "ftyp"
const isVideo = body =>
  (body[0] === 0x47 && body[188] === 0x47) || body.toString('latin1', 4, 8) === 'ftyp'

function linesAfter(tag, body) {
  const found = []
  let waiting = false
  for (const raw of body.toString().split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith(tag)) waiting = true
    else if (waiting && line && !line.startsWith('#')) {
      found.push(line)
      waiting = false
    }
  }
  return found
}

async function checkSegments(playlist, link, signal) {
  const segments = linesAfter('#EXTINF', playlist.body)
  const segment = segments.at(-3) ?? segments[0]
  if (!segment) throw new Error('sem vídeo')
  const { body } = await download(new URL(segment, playlist.url), link, signal, 4096)
  if (!body.length || isText(body)) throw new Error('sem vídeo')
}

// Segue o link como um aplicativo faria, até receber os primeiros bytes do vídeo
export async function checkLink(link, timeout = TIMEOUT) {
  const signal = AbortSignal.timeout(timeout)
  try {
    const first = await download(link.url, link, signal, 4096)
    if (!isPlaylist(first.body)) {
      if (!isVideo(first.body)) throw new Error('sem vídeo')
      return { ok: true, format: 'direto' }
    }
    const variants = linesAfter('#EXT-X-STREAM-INF', first.body).slice(0, MAX_VARIANTS)
    if (!variants.length) await checkSegments(first, link, signal)
    let error
    for (const [index, variant] of variants.entries()) {
      try {
        const playlist = await download(new URL(variant, first.url), link, signal, MAX_TEXT)
        await checkSegments(playlist, link, signal)
        error = undefined
        break
      } catch (err) {
        error = err
        if (signal.aborted || index === variants.length - 1) break
      }
    }
    if (error) throw error
    return { ok: true, format: 'hls' }
  } catch (err) {
    if (signal.aborted) return { ok: false, reason: 'demorou demais' }
    return { ok: false, reason: err.cause?.code ?? err.message, retryAfter: err.retryAfter }
  }
}

const sleep = ms => new Promise(done => setTimeout(done, ms))

// Espaça os pedidos a um mesmo servidor. Se ele responder "pedidos demais" (HTTP 429),
// espera o tempo que ele pedir e segue mais devagar dali em diante.
export function createTester({ check = checkLink, interval = 250, slowInterval = 2000, pause = 15000, tries = 5 } = {}) {
  const hosts = new Map()
  const waitTurn = async host => {
    for (;;) {
      const wait = host.next - Date.now()
      if (wait <= 0) break
      await sleep(wait)
    }
    host.next = Date.now() + host.interval
  }
  return async link => {
    const name = new URL(link.url).host
    if (!hosts.has(name)) hosts.set(name, { next: 0, interval })
    const host = hosts.get(name)
    let result
    let failures = 0
    for (let attempt = 1; attempt <= tries && failures < 2; attempt++) {
      await waitTurn(host)
      result = await check(link)
      if (result.ok) return result
      if (result.reason === 'HTTP 429') {
        host.interval = slowInterval
        const wait = result.retryAfter ? Math.min(result.retryAfter * 1000, 120000) : pause
        host.next = Math.max(host.next, Date.now() + wait)
      } else failures++
    }
    return result
  }
}

async function mapLimit(items, limit, work) {
  let next = 0
  const run = async () => {
    while (next < items.length) await work(items[next++])
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
}

const channelKey = link =>
  link.id || `nome:${link.name.normalize('NFD').replace(/[^a-z0-9]/gi, '').toLowerCase()}`

export function selectLinks(links, { paid, blocked = new Set(), info = new Map() }) {
  const seen = new Set()
  return links.filter(link => {
    if (seen.has(link.url)) return false
    seen.add(link.url)
    return !paid.has(link.id) && !blocked.has(link.id) && !info.get(link.id)?.is_nsfw
  })
}

export function buildChannels(results, info = new Map()) {
  const channels = new Map()
  for (const { link, format } of results) {
    const key = channelKey(link)
    if (!channels.has(key)) {
      const category = (info.get(link.id)?.categories ?? []).map(id => CATEGORIES[id]).find(Boolean)
      channels.set(key, {
        id: link.id || null,
        name: link.name,
        category: category ?? link.fallbackCategory,
        links: []
      })
    }
    channels.get(key).links.push({
      url: link.url,
      format,
      quality: link.quality,
      ...(link.referrer && { referrer: link.referrer }),
      ...(link.userAgent && { userAgent: link.userAgent })
    })
  }
  const list = [...channels.values()]
  for (const channel of list) channel.links.sort((a, b) => b.quality - a.quality)
  const order = [...Object.values(CATEGORIES), 'Pluto TV', OTHER]
  return list.sort(
    (a, b) =>
      order.indexOf(a.category) - order.indexOf(b.category) || a.name.localeCompare(b.name, 'pt-BR')
  )
}

export function toM3U(channels) {
  const lines = ['#EXTM3U']
  for (const { id, name, category, links } of channels) {
    const [best] = links
    lines.push(`#EXTINF:-1 tvg-id="${id ?? ''}" group-title="${category}",${name}`)
    if (best.referrer) lines.push(`#EXTVLCOPT:http-referrer=${best.referrer}`)
    if (best.userAgent) lines.push(`#EXTVLCOPT:http-user-agent=${best.userAgent}`)
    lines.push(best.url)
  }
  return lines.join('\n') + '\n'
}

async function fetchText(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.text()
}

async function loadLinks() {
  const links = []
  for (const file of SOURCES) {
    let text
    try {
      text = await fetchText(SOURCE_URL + file)
    } catch {
      text = await readFile(path.join(DIR, '..', 'streams', file), 'utf8').catch(() => null)
      console.log(text ? `Usando a cópia local de ${file}.` : `Aviso: não consegui baixar ${file}.`)
    }
    if (text) links.push(...parsePlaylist(text, file === 'br_pluto.m3u' ? 'Pluto TV' : OTHER))
  }
  return links
}

async function loadInfo() {
  try {
    const [channels, blocklist] = await Promise.all(
      ['channels.json', 'blocklist.json'].map(async f => JSON.parse(await fetchText(API_URL + f)))
    )
    return {
      info: new Map(channels.map(channel => [channel.id, channel])),
      blocked: new Set(blocklist.map(item => item.channel))
    }
  } catch {
    return null
  }
}

async function save(file, content) {
  const target = path.join(OUT_DIR, file)
  await writeFile(`${target}.tmp`, content)
  await rename(`${target}.tmp`, target)
}

async function main() {
  console.log('Baixando a lista de canais brasileiros...')
  const paidText = await readFile(path.join(DIR, 'canais-pagos.txt'), 'utf8')
  const paid = new Set(paidText.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')))
  const [all, data] = await Promise.all([loadLinks(), loadInfo()])
  if (!all.length) throw new Error('Não consegui ler nenhuma lista. Confira sua internet.')
  if (!data) {
    throw new Error('Não consegui baixar as categorias. Nada foi alterado. Tente de novo em alguns minutos.')
  }

  const links = selectLinks(all, { paid, ...data })
  console.log(`${links.length} links para testar. Isso leva alguns minutos.\n`)

  const good = []
  const report = []
  let done = 0
  const testLink = createTester()
  const test = async link => {
    const result = await testLink(link)
    if (result.ok) good.push({ link, format: result.format })
    report.push(`${result.ok ? 'FUNCIONA' : 'FALHOU'}\t${link.name}\t${result.reason ?? ''}\t${link.url}`)
    done++
    process.stdout.write(`\r${done} de ${links.length} testados, ${good.length} funcionando   `)
  }
  await mapLimit(links, PARALLEL, test)
  console.log('\n')

  await mkdir(OUT_DIR, { recursive: true })
  await save('relatorio.txt', report.sort().join('\n') + '\n')
  if (!good.length) {
    throw new Error('Nenhum canal funcionou, então a lista anterior foi mantida. Confira sua internet.')
  }

  // Volta à ordem original para que o resultado não dependa de qual teste terminou antes
  good.sort((a, b) => links.indexOf(a.link) - links.indexOf(b.link))
  const channels = buildChannels(good, data.info)
  await save('canais.m3u', toM3U(channels))
  await save('canais.json', JSON.stringify({ testedAt: new Date().toISOString(), channels }, null, 2) + '\n')

  const count = new Map()
  for (const { category } of channels) count.set(category, (count.get(category) ?? 0) + 1)
  for (const [category, total] of count) console.log(`  ${category}: ${total}`)
  console.log(`\nPronto: ${channels.length} canais em ${path.join(OUT_DIR, 'canais.m3u')}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error(`\n${err.message}`)
    process.exitCode = 1
  })
}
