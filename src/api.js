const BASE = '/api'

export class ApiError extends Error {
  constructor(message, { status, data } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.data = data
  }
}

export async function api(path, { method = 'GET', body, headers = {}, ...rest } = {}) {
  const isStr = typeof body === 'string'
  const h = { ...(isStr ? {} : { 'Content-Type': 'application/json' }), ...headers }
  let res
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : (isStr ? body : JSON.stringify(body)),
      ...rest,
    })
  } catch (e) {
    throw new ApiError('Network request failed', { status: 0, data: null })
  }
  const text = await res.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (!res.ok) {
    const msg = (data && (data.error || data.message || data.detail)) || `Request failed (${res.status})`
    if (res.status === 401 && typeof window !== 'undefined' && !String(path).startsWith('/auth/')) {
      try { window.dispatchEvent(new CustomEvent('ym-auth-expired')) } catch {}
    }
    throw new ApiError(typeof msg === 'string' ? msg : JSON.stringify(msg), { status: res.status, data })
  }
  return data
}

export const authApi = {
  status: () => api('/auth/status'),
  options: () => api('/auth/options'),
  start: () => api('/auth/start', { method: 'POST' }),
  poll: () => api('/auth/poll', { method: 'POST' }),
  logout: () => api('/auth/logout', { method: 'POST' }).catch(() => {}),
}

export const ym = {
  get: (path, params = {}) => {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v))
    const qs = q.toString()
    return api(`/ym${path}${qs ? `?${qs}` : ''}`)
  },
  post: (path, body) => api(`/ym${path}`, { method: 'POST', body }),
  postForm: (path, params = {}) => {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v))
    return api(`/ym${path}`, { method: 'POST', body: q.toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
  },
}

export function coverUrl(uri, size = 200) {
  if (!uri) return ''
  if (uri.startsWith('http')) return uri.replace('%%', `${size}x${size}`)
  return `https://${uri.replace('%%', `${size}x${size}`)}`
}

export function normalizeTrack(t) {
  if (!t) return null
  const id = t.id || t.trackId || t.realId
  const artists = (t.artists || []).map(a => ({ id: a.id, name: a.name }))
  const albums = (t.albums || [])
  const coverUri = t.coverUri || t.ogImage || albums[0]?.coverUri || ''
  return {
    id,
    realId: t.realId || id,
    title: t.title || 'Без названия',
    artists,
    artistText: artists.length ? artists.map(a => a.name).join(', ') : (t.matchedTrack?.artists?.map(a=>a.name).join(', ') || 'Неизвестный исполнитель'),
    duration: Math.round((t.durationMs || 0) / 1000) || (t.duration || 0),
    coverUri,
    cover: coverUrl(coverUri, 200),
    coverBig: coverUrl(coverUri, 400),
    ogImage: t.ogImage ? coverUrl(t.ogImage, 400) : coverUrl(coverUri, 400),
    albums,
    albumId: albums[0]?.id || null,
    available: t.available !== false,
    lyricsAvailable: !!t.lyricsAvailable,
    contentWarning: t.contentWarning,
    explicit: !!t.explicit || t.contentWarning === 'explicit',
    type: t.type || 'music',
  }
}

export function normalizePlaylist(p) {
  if (!p) return null
  const coverUri = p.cover?.uri || p.ogImage || p.coverUri || ''
  return {
    kind: p.kind,
    uid: p.uid || p.owner?.uid,
    title: p.title || 'Плейлист',
    description: p.description || '',
    cover: coverUrl(coverUri, 300),
    trackCount: p.trackCount || (p.tracks?.length || 0),
    owner: p.owner?.name || p.owner?.login || '',
    tracks: Array.isArray(p.tracks) ? p.tracks.map(x => normalizeTrack(x.track || x)).filter(Boolean) : null,
  }
}

export function normalizeAlbum(a) {
  if (!a) return null
  const coverUri = a.coverUri || a.ogImage || ''
  return {
    id: a.id,
    title: a.title || 'Альбом',
    year: a.year,
    cover: coverUrl(coverUri, 300),
    artists: (a.artists || []).map(x => ({ id: x.id, name: x.name })),
    artistText: (a.artists || []).map(x => x.name).join(', '),
    trackCount: a.trackCount,
    genre: a.genre,
  }
}

export function normalizeArtist(a) {
  if (!a) return null
  const coverUri = a.cover?.uri || a.ogImage || ''
  return {
    id: a.id,
    name: a.name || 'Артист',
    cover: coverUrl(coverUri, 300),
    coverSmall: coverUrl(coverUri, 200),
    genres: a.genres || [],
    counts: a.counts || {},
    likesCount: a.likesCount,
    available: a.available !== false,
  }
}

export const audioSrc = (trackId) => `${BASE}/audio/${encodeURIComponent(trackId)}`

const prefetchedDirect = new Set()
const prefetchedInflight = new Map()

export async function prefetchTrackDirect(trackId) {
  if (!trackId) return null
  const key = String(trackId)
  if (prefetchedDirect.has(key)) return { cached: true }
  if (prefetchedInflight.has(key)) return prefetchedInflight.get(key)
  const p = api(`/track/${encodeURIComponent(trackId)}/direct`, { method: 'GET' })
    .then((res) => {
      if (res && !res.error) prefetchedDirect.add(key)
      return res
    })
    .catch(() => null)
    .finally(() => {
      prefetchedInflight.delete(key)
    })
  prefetchedInflight.set(key, p)
  return p
}

// Почему трек не играет: 'gone' — его нет в Яндексе, 'offline' — сбой связи или сервера.
export async function checkTrack(trackId) {
  try {
    await api(`/track/${encodeURIComponent(trackId)}/direct`)
    return 'ok'
  } catch (e) {
    if (e?.status === 401) return 'auth'
    return [400, 403, 404, 410, 451].includes(e?.status) ? 'gone' : 'offline'
  }
}

function normalizeRotorTracks(data) {
  // Yandex Rotor station responses can store tracks in result.sequence,
  // result.tracks, result.station?.tracks, or top-level sequence/tracks.
  const seq = data?.result?.sequence || data?.sequence || data?.result?.tracks || data?.tracks || data?.result?.station?.tracks || []
  const out = []
  for (const item of (Array.isArray(seq) ? seq : [])) {
    const raw = item?.track || item?.data?.track || item
    const t = normalizeTrack(raw)
    if (t?.id && t.available !== false) out.push(t)
  }
  return out
}

export async function getLikedTrackIds(uid) {
  const liked = await ym.get(`/users/${uid}/likes/tracks`)
  const lib = liked?.result?.library || liked?.result
  const list = Array.isArray(lib) ? lib : lib?.tracks
  if (!Array.isArray(list)) throw new Error('Unexpected likes response')
  return list.map(t => (t && typeof t === 'object') ? (t.id || t.trackId) : t).filter(Boolean).map(String)
}

// Альбомы и плейлисты тоже имеют id и title, но длительность есть только у трека.
function asTrack(x) {
  return x?.track || x?.data?.track || (x?.durationMs != null && x.trackCount == null && x.kind == null ? x : null)
}

async function fetchTracksByIds(ids) {
  const list = (d) => (Array.isArray(d?.result) ? d.result : (Array.isArray(d) ? d : []))
  const viaPost = list(await ym.post('/tracks', { trackIds: ids }).catch(() => null))
  if (viaPost.length) return viaPost
  return list(await ym.get('/tracks', { 'track-ids': ids.join(',') }).catch(() => null))
}

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

export async function getWaveTracks({ queueTrackId = null } = {}) {
  // Build a rich personal mix so "Моя волна" always has many tracks.
  // Rotor station often returns only ~5 tracks per request, so we always
  // supplement from chart/feed/landing/likes.
  const uid = typeof window !== 'undefined' ? window.__YM_UID__ : null
  const mix = []
  const seen = new Set()
  const idOnly = new Set() // треки, от которых Яндекс прислал только номер
  const add = (raw) => {
    const src = raw?.track || raw
    const t = normalizeTrack(src)
    if (!t?.id || t.available === false || seen.has(String(t.id))) return
    if (!src.title) { idOnly.add(String(t.id)); return }
    seen.add(String(t.id)); idOnly.delete(String(t.id)); mix.push(t)
  }
  const addMany = (arr) => { for (const x of (Array.isArray(arr) ? arr : [])) add(x) }

  // 1. Rotor (personalized seed; usually 5 tracks).
  let batchId = null
  try {
    const data = await ym.get('/rotor/station/user:onyourwave/tracks', { settings2: 'true', ...(queueTrackId ? { queue: String(queueTrackId) } : {}) })
    addMany(normalizeRotorTracks(data))
    batchId = data?.result?.batchId || data?.batchId || null
  } catch {}

  // 2. Chart (reliable full track objects).
  try {
    const chart = await ym.get('/landing3/chart').catch(() => null)
    const chartTracks = chart?.result?.chart?.tracks || chart?.result?.tracks || chart?.chart?.tracks || []
    for (const item of (Array.isArray(chartTracks) ? chartTracks : [])) add(item?.track || item)
  } catch {}

  // 3. Landing blocks (new releases / chart / personal playlists etc.).
  try {
    const landing = await ym.get('/landing3', { blocks: 'chart,new-releases,new-playlists,personalplaylists' }).catch(() => null)
    const blocks = landing?.result?.blocks || landing?.blocks || []
    for (const b of (Array.isArray(blocks) ? blocks : [])) {
      const entities = b?.entities || b?.data?.entities || []
      for (const e of (Array.isArray(entities) ? entities : [])) {
        add(asTrack(e) || asTrack(e?.data))
        addMany(e?.data?.tracks)
      }
      const items = b?.data?.items || b?.items || []
      for (const it of (Array.isArray(items) ? items : [])) {
        add(asTrack(it))
      }
    }
  } catch {}

  // 4. Feed (daily generated events often contain full track objects).
  try {
    const feed = await ym.get('/feed').catch(() => null)
    const days = feed?.result?.days || []
    for (const day of (Array.isArray(days) ? days : [])) {
      for (const ev of (Array.isArray(day?.events) ? day.events : [])) {
        addMany(ev?.tracks)
        for (const it of (Array.isArray(ev?.items) ? ev.items : [])) add(asTrack(it))
      }
    }
    // fallback older shape
    const blocks = feed?.result?.blocks || feed?.blocks || []
    for (const b of (Array.isArray(blocks) ? blocks : [])) {
      for (const it of (Array.isArray(b?.data?.items) ? b.data.items : [])) add(asTrack(it))
    }
  } catch {}

  // 5. User likes/playlists (best-effort; likes API may return ids only).
  try {
    if (uid) {
      const liked = await ym.get(`/users/${uid}/likes/tracks`, { 'rich-info': 'true' }).catch(() => null)
      const likedTracks = liked?.result?.library?.tracks || liked?.result?.tracks || liked?.tracks || (Array.isArray(liked?.result) ? liked.result : [])
      for (const x of (Array.isArray(likedTracks) ? likedTracks : [])) add(x?.track || x)

      const playlists = await ym.get(`/users/${uid}/playlists/list`).catch(() => ym.get(`/users/${uid}/playlists`).catch(() => null))
      const plArr = Array.isArray(playlists?.result) ? playlists.result : (Array.isArray(playlists) ? playlists : [])
      for (const pl of plArr.slice(0, 6)) {
        const kind = pl?.kind ?? pl?.playlistUuid
        if (kind == null) continue
        const pdet = await ym.get(`/users/${uid}/playlists/${kind}`).catch(() => null)
        const tracks = pdet?.result?.tracks || pdet?.tracks || []
        for (const tr of (Array.isArray(tracks) ? tracks : [])) add(tr?.track || tr)
        if (mix.length >= 180) break
      }
    }
  } catch {}

  // 6. Likes usually arrive as ids only: load details for a random part of them.
  const sample = shuffleInPlace([...idOnly]).slice(0, 60)
  if (sample.length) for (const tr of await fetchTracksByIds(sample)) add(tr)

  // Shuffle whole list for wave feel.
  const finalTracks = shuffleInPlace(mix).slice(0, 100)

  if (finalTracks.length) {
    return { tracks: finalTracks, batchId: batchId || 'fallback-mix' }
  }
  return { tracks: [], batchId: null }
}

export async function getTrackLyrics(trackId) {
  if (!trackId) return { text: 'Текст песни недоступен', synced: [], hasSync: false }
  try {
    const res = await api(`/track/${encodeURIComponent(trackId)}/lyrics`)
    if (typeof res === 'string') {
      const text = res.trim()
      return { text: text || 'Текст песни недоступен', synced: [], hasSync: false }
    }
    const text = String(res?.text || res?.fullLyrics || res?.lyrics || res?.lyric || '').trim()
    const synced = Array.isArray(res?.synced)
      ? res.synced
          .map(x => ({ time: Number(x?.time), text: String(x?.text ?? '') }))
          .filter(x => Number.isFinite(x.time) && x.time >= 0)
          .sort((a, b) => a.time - b.time)
      : []
    if (text || synced.length) {
      return {
        text: text || synced.map(x => x.text).join('\n'),
        synced,
        hasSync: !!res?.hasSync && synced.length > 0,
      }
    }
    return { text: 'Текст песни недоступен', synced: [], hasSync: false }
  } catch (e) {
    if (e?.status === 404) return { text: 'Текст песни недоступен для этого трека', synced: [], hasSync: false }
    if (e?.status === 401) return { text: 'Нужно войти в аккаунт, чтобы увидеть текст', synced: [], hasSync: false }
    return { text: 'Не удалось загрузить текст песни', synced: [], hasSync: false }
  }
}
