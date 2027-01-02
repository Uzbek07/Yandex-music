import React, { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { ym, authApi, audioSrc, prefetchTrackDirect, getWaveTracks, getLikedTrackIds, checkTrack } from './api.js'
import { createAudioFx, FX_MODES } from './audioFx.js'

const PlayerCtx = createContext(null)
const AuthCtx = createContext(null)
const ToastCtx = createContext(null)

export function usePlayer() { return useContext(PlayerCtx) }
export function useAuth() { return useContext(AuthCtx) }
export function useToast() { return useContext(ToastCtx) }

function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) return '0:00'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

function normalizeTrack(t) {
  if (!t) return null
  const id = t.id ?? t.trackId ?? t.realId
  const artists = (t.artists || []).map(a => ({ id: a.id, name: a.name }))
  const artistText = artists.map(a => a.name).join(', ') || t.artist || ''
  const albums = (t.albums || []).map(a => ({ id: a.id, title: a.title }))
  const coverUri = t.coverUri || t.ogImage || t.cover?.uri || (albums[0]?.coverUri) || ''
  const cover = coverUri ? ('https://' + coverUri.replace('%%', '200x200')) : null
  const coverBig = coverUri ? ('https://' + coverUri.replace('%%', '1000x1000')) : null
  const duration = t.durationMs ? Math.round(t.durationMs / 1000) : (t.duration || 0)
  return {
    id, title: t.title || t.name || 'Без названия', artists, artistText, albums,
    cover, coverBig, duration,
    available: t.available !== false,
    contentWarning: t.contentWarning,
    lyricsAvailable: !!t.lyricsAvailable,
  }
}

const STORAGE_KEY = 'ym-player-state-v1'
const OWNER_KEY = 'ym-state-uid' // чьи очередь и лайки лежат в этом браузере

// Mobile browsers (especially iOS Safari) are strict about media loading/autoplay:
// never preload on mount, keep the element rendered offscreen (not display:none),
// and avoid issuing competing prefetch requests before playback starts.
const IS_TOUCH = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0)

function readSaved() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') } catch { return null }
}

function savePlayerState(state) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)) } catch {}
}

// Перемешивание очереди (Fisher-Yates), чтобы shuffle реально менял порядок
function shuffleArray(arr) {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function clamp(n, min, max) { return Math.min(max, Math.max(min, n)) }

// 0 — это осознанно выключенный звук, а не «нет сохранённого значения».
function readSavedVolume() {
  let raw = null
  try { raw = localStorage.getItem('ym-volume') } catch {}
  const v = raw === null || raw === '' ? NaN : Number(raw)
  return Number.isFinite(v) ? clamp(v, 0, 1) : 0.9
}

export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null)
  useEffect(() => {
    const onToast = (e) => {
      const d = e?.detail || {}
      if (!d.msg) return
      setToast({ msg: d.msg, kind: d.kind || 'error' })
      window.clearTimeout(onToast._t)
      onToast._t = window.setTimeout(() => setToast(null), 5000)
    }
    window.addEventListener('ym-toast', onToast)
    return () => { window.removeEventListener('ym-toast', onToast); window.clearTimeout(onToast._t) }
  }, [])
  const value = useMemo(() => ({
    show: (msg, kind='error') => {
      setToast({ msg, kind })
      window.clearTimeout(value._t)
      value._t = window.setTimeout(() => setToast(null), 5000)
    }
  }), [])
  return (
    <ToastCtx.Provider value={value}>
      {children}
      {toast ? <div className={`toast toast-${toast.kind}`}>{toast.msg}</div> : null}
    </ToastCtx.Provider>
  )
}

export function PlayerProvider({ children }) {
  const { status: authStatus, account } = useAuth()
  const accountUid = account?.uid ? String(account.uid) : ''
  const savedRef = useRef(readSaved())
  const audioRef = useRef(null)
  const fxRef = useRef(null)
  const [current, setCurrent] = useState(null)
  const [queue, setQueue] = useState([])
  const [index, setIndex] = useState(-1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [isBuffering, setIsBuffering] = useState(false)
  const [progress, setProgress] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(readSavedVolume)
  const [shuffle, setShuffle] = useState(() => readSaved()?.shuffle ?? false)
  const [repeat, setRepeat] = useState(() => readSaved()?.repeat ?? false)
  const [fxMode, setFxModeState] = useState(() => readSavedFxMode())
  const [likedIds, setLikedIds] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('ym-liked-ids')||'[]')) } catch { return new Set() }
  })
  const likedRef = useRef(likedIds)
  const likeChangesRef = useRef(new Map()) // id -> liked, нажатия с начала синхронизации
  const likeBusyRef = useRef(new Set())
  const [waveActive, setWaveActive] = useState(false)
  const waveRef = useRef({ active: false, batchId: null, loading: false, station: 'user:onyourwave' })
  const waveSeedRef = useRef(null)
  const maybeExtendWaveRef = useRef(null)
  const lastPosRef = useRef(0)
  const resumePosRef = useRef(null)
  const tryResumeRef = useRef(null)
  const wantPlayingRef = useRef(false)
  const queueRef = useRef(queue); queueRef.current = queue
  const indexRef = useRef(index); indexRef.current = index
  const shuffleRef = useRef(shuffle); shuffleRef.current = shuffle
  const repeatRef = useRef(repeat); repeatRef.current = repeat
  const fxModeRef = useRef(fxMode); fxModeRef.current = fxMode
  const volumeRef = useRef(volume); volumeRef.current = volume
  const currentRef = useRef(current); currentRef.current = current
  const playIndexRef = useRef(null)
  const playListRef = useRef(null)
  const retryRef = useRef({ trackId: null, count: 0 })
  const restoreAppliedRef = useRef(false)
  const startTimeoutRef = useRef(null)
  const playPendingRef = useRef(false)
  const preloadTimerRef = useRef(null)
  const lastRetryAtRef = useRef(0)
  const skipsRef = useRef(0) // сколько недоступных песен пропущено подряд
  const originalOrderRef = useRef(Array.isArray(savedRef.current?.originalOrder) ? savedRef.current.originalOrder : null) // id до перемешивания
  const advanceRef = useRef(null)

  function readSavedFxMode() {
    try {
      const v = localStorage.getItem('ym-fx')
      return FX_MODES.some(m => m.id === v) ? v : 'off'
    } catch { return 'off' }
  }

  const clearStartTimeout = useCallback(() => {
    if (startTimeoutRef.current) { clearTimeout(startTimeoutRef.current); startTimeoutRef.current = null }
  }, [])

  const showToast = useCallback((msg, kind='error') => {
    try { window.dispatchEvent(new CustomEvent('ym-toast', { detail: { msg, kind } })) } catch {}
  }, [])
  const showToastRef = useRef(showToast); showToastRef.current = showToast

  // WebAudio FX graph создаём только когда FX включён (по умолчанию off).
  const ensureFx = useCallback((force = false) => {
    const a = audioRef.current
    if (!a) return null
    if (!force && fxModeRef.current === 'off') return null
    if (fxRef.current) return fxRef.current
    try {
      const fx = createAudioFx(a)
      fx.setMode(fxModeRef.current)
      fx.setVolume(volumeRef.current)
      fxRef.current = fx
      a.volume = 1
      return fx
    } catch (err) {
      console.warn('Audio effects unavailable', err)
      a.volume = volumeRef.current
      return null
    }
  }, [])

  const applyVolumeToOutput = useCallback(() => {
    const a = audioRef.current
    if (!a) return
    if (fxRef.current) { fxRef.current.setVolume(volumeRef.current); a.volume = 1 }
    else a.volume = volumeRef.current
  }, [])

  const setFxMode = useCallback((mode) => {
    const v = FX_MODES.some(m => m.id === mode) ? mode : 'off'
    setFxModeState(v); fxModeRef.current = v
    try { localStorage.setItem('ym-fx', v) } catch {}
    if (v === 'off') {
      if (fxRef.current) { fxRef.current.setMode('off'); fxRef.current.setVolume(volumeRef.current) }
      applyVolumeToOutput()
      return
    }
    const fx = ensureFx(true)
    if (fx) { fx.setMode(v); fx.resume(); if (audioRef.current) audioRef.current.volume = 1; fx.setVolume(volumeRef.current) }
  }, [ensureFx, applyVolumeToOutput])

  // Единственный способ осознанно сменить позицию: вместе с самим <audio> обновляем и
  // запомненную позицию, иначе обработчики canplay/playing вернут трек на старое место.
  const moveTo = useCallback((sec) => {
    const a = audioRef.current
    lastPosRef.current = sec
    resumePosRef.current = null
    if (a) { try { a.currentTime = sec } catch {} }
    setProgress(sec)
  }, [])

  const persistState = useCallback(() => {
    if (!currentRef.current) return
    const q = queueRef.current || []
    const a = audioRef.current
    savePlayerState({
      queue: q.slice(0, 400),
      index: indexRef.current,
      current: currentRef.current,
      progress: a?.ended ? 0 : (lastPosRef.current || 0),
      duration: a?.duration || duration || 0,
      volume: volumeRef.current,
      shuffle: shuffleRef.current,
      originalOrder: originalOrderRef.current,
      repeat: repeatRef.current,
      fxMode: fxModeRef.current,
      savedAt: Date.now(),
    })
  }, [duration])

  const persistLiked = (set) => { try { localStorage.setItem('ym-liked-ids', JSON.stringify([...set])) } catch {} }

  const preloadNext = useCallback((q, currentIndex) => {
    if (!q || !q.length) return
    const indices = []
    for (let step = 1; step <= 2; step++) {
      let ni = currentIndex + step
      if (ni >= q.length) {
        if (!repeatRef.current) break
        ni = ni % q.length
      }
      if (!indices.includes(ni)) indices.push(ni)
    }
    for (const idx of indices) {
      const t = q[idx]
      if (t?.id) prefetchTrackDirect(t.id)
    }
  }, [])

  const startPlayback = useCallback((trackId, { reuse = false, seekPos = null } = {}) => {
    const a = audioRef.current
    if (!a) return
    const expected = audioSrc(trackId)
    const absolute = new URL(expected, window.location.href).href
    const canReuse = reuse && a.src === absolute && !a.error && a.readyState >= 1
    if (!canReuse) {
      if (!a.paused) { try { a.pause() } catch {} }
      a.src = expected
    }
    const targetPos = seekPos != null ? seekPos : (lastPosRef.current > 0.5 ? lastPosRef.current : null)
    if (targetPos != null && targetPos > 0.5) {
      try { a.currentTime = targetPos } catch {}
    }
    playPendingRef.current = true
    const p = a.play()
    const settle = () => { playPendingRef.current = false }
    if (p && typeof p.then === 'function') {
      p.then(() => {
        settle()
        if (targetPos != null && targetPos > 0.5) {
          try { if (Math.abs(a.currentTime - targetPos) > 0.8) a.currentTime = targetPos } catch {}
        }
      }, (err) => {
        settle()
        console.warn('Audio play failed', err)
        const name = err?.name || ''
        if (name === 'AbortError') return
        if (name === 'NotAllowedError') {
          wantPlayingRef.current = true
          setIsBuffering(false)
          setIsPlaying(false)
          showToast('Нажмите Play для воспроизведения.', 'error')
          return
        }
        setIsBuffering(true)
      })
    } else settle()
  }, [showToast])

  const playIndex = useCallback((i, qOverride, opts = {}) => {
    const q = qOverride || queueRef.current
    const t = q[i]
    if (!t) return
    const a = audioRef.current
    if (!a) return
    lastPosRef.current = 0
    resumePosRef.current = null
    // Keep wave when explicitly requested, or when navigating inside the current queue (no queue override).
    const keepWave = opts.keepWave ?? (waveRef.current.active && qOverride == null)
    if (!keepWave && waveRef.current.active) {
      waveRef.current.active = false
      waveRef.current.loading = false
      setWaveActive(false)
    }
    retryRef.current = { trackId: String(t.id), count: 0 }
    clearStartTimeout()
    if (preloadTimerRef.current) { clearTimeout(preloadTimerRef.current); preloadTimerRef.current = null }
    wantPlayingRef.current = true
    setIsBuffering(true)
    setIndex(i); indexRef.current = i
    setCurrent(t); currentRef.current = t
    setProgress(0); setDuration(Number(t.duration) || 0)
    if (fxModeRef.current !== 'off') {
      const fx = ensureFx(true)
      if (fx) fx.resume()
    } else {
      applyVolumeToOutput()
    }

    // Set src and call play() synchronously inside the user gesture.
    // No competing prefetch/load(): /api/audio resolves the direct link on demand.
    startPlayback(t.id)

    // Mobile Safari can leave play() pending forever with no error event when a
    // request stalls. Retry the SAME track with a fresh URL; never auto-skip.
    clearStartTimeout()
    startTimeoutRef.current = setTimeout(() => {
      startTimeoutRef.current = null
      const a2 = audioRef.current
      if (!a2 || !wantPlayingRef.current || !a2.paused || String(currentRef.current?.id) !== String(t.id)) return
      if (Date.now() - lastRetryAtRef.current < 6000) return
      if (retryRef.current.trackId !== String(t.id)) retryRef.current = { trackId: String(t.id), count: 0 }
      if (retryRef.current.count < 2) {
        retryRef.current.count += 1
        setIsBuffering(true)
        wantPlayingRef.current = true
        lastRetryAtRef.current = Date.now()
        startPlayback(t.id)
        return
      }
      setIsBuffering(false)
      setIsPlaying(false)
      wantPlayingRef.current = false
      showToast('Не удалось запустить трек. Нажмите Play ещё раз.', 'error')
    }, 12000)

    document.title = `${t.title} — ${t.artistText} | Моя Музыка`
    persistState()
  }, [ensureFx, persistState, applyVolumeToOutput, clearStartTimeout, startPlayback, showToast])

    playIndexRef.current = playIndex

  const playList = useCallback((list, startIndex=0, doShuffle=false, opts = {}) => {
    const all = (list || []).filter(t => t?.id)
    const playable = all.filter(t => t.available !== false)
    if (playable.length === 0) { showToast('Эти песни сейчас недоступны.', 'error'); return }
    let start = 0
    if (!doShuffle) {
      // Недоступные песни выпадают из очереди, поэтому ищем саму песню, а не её номер.
      const wanted = list[startIndex]
      const following = list.slice(Math.max(0, startIndex)).find(t => t?.id && t.available !== false)
      start = Math.max(0, playable.indexOf(following))
      if (wanted?.id && wanted.available === false) showToast(`«${wanted.title}» недоступна, включаю другую.`, 'info')
    }
    let q = playable
    if (doShuffle || shuffleRef.current) {
      originalOrderRef.current = playable.map(t => String(t.id))
      q = doShuffle ? shuffleArray(playable) : [playable[start], ...shuffleArray(playable.filter((_, i) => i !== start))]
      start = 0
    } else {
      originalOrderRef.current = null
    }
    setQueue(q); queueRef.current = q
    playIndex(start, q, opts)
  }, [playIndex, showToast])
  playListRef.current = playList

  const playTrack = useCallback((track, list) => {
    if (list && list.length) {
      const idx = list.findIndex(t => String(t.id) === String(track.id))
      const safeIdx = idx >= 0 ? idx : 0
      // If selecting from the current queue (e.g. wave list), keep queue/wave state.
      if (list === queueRef.current) {
        playIndex(safeIdx)
        return
      }
      playList(list, safeIdx)
    } else {
      const q = queueRef.current
      const existing = q.findIndex(t => String(t.id) === String(track.id))
      if (existing >= 0) { playIndex(existing); return }
      const next = [track, ...q]
      setQueue(next); queueRef.current = next
      playIndex(0, next)
    }
  }, [playList, playIndex])

  const togglePlay = useCallback(() => {
    const a = audioRef.current; if (!a) return
    if (a.paused) {
      const t = currentRef.current
      if (!t?.id) return
      wantPlayingRef.current = true
      retryRef.current = { trackId: String(t.id), count: 0 }
      if (fxModeRef.current !== 'off') {
        const fx = ensureFx(true)
        if (fx) fx.resume()
      }
      setIsBuffering(true)
      const savedPos = lastPosRef.current > 0.5 ? lastPosRef.current : null
      if (savedPos && a.readyState >= 1) {
        try { a.currentTime = savedPos } catch {}
      }
      // Resume from the current position; reload only if the source is missing/broken.
      startPlayback(t.id, { reuse: true, seekPos: savedPos })
      clearStartTimeout()
      startTimeoutRef.current = setTimeout(() => {
        startTimeoutRef.current = null
        const a2 = audioRef.current
        if (!a2 || !wantPlayingRef.current || !a2.paused) return
        setIsBuffering(false)
        setIsPlaying(false)
        wantPlayingRef.current = false
        showToast('Не удалось запустить трек. Нажмите Play ещё раз.', 'error')
      }, 15000)
    } else {
      wantPlayingRef.current = false
      clearStartTimeout()
      playPendingRef.current = false
      if (a.currentTime > 0.5) lastPosRef.current = a.currentTime
      a.pause()
    }
  }, [ensureFx, clearStartTimeout, startPlayback, showToast])
  useEffect(() => {
    // Real <audio> in DOM with playsinline is important for iOS/Safari background playback.
    // Mobile must not preload before a user gesture, and display:none can block iOS playback.
    const a = document.createElement('audio')
    a.preload = IS_TOUCH ? 'none' : 'metadata'
    a.setAttribute('playsinline', '')
    a.setAttribute('webkit-playsinline', '')
    a.setAttribute('x-webkit-airplay', 'allow')
    a.style.cssText = 'position:fixed;left:-2px;top:-2px;width:1px;height:1px;opacity:0;pointer-events:none;'
    document.body.appendChild(a)
    a.volume = volume
    audioRef.current = a

    const onTime = () => {
      const cur = a.currentTime || 0
      setProgress(cur)
      if (cur > 0.5) lastPosRef.current = cur
    }
    const onDur = () => setDuration(a.duration || 0)
    const onPlay = () => {
      wantPlayingRef.current = true
      setIsPlaying(true); setIsBuffering(false)
      clearStartTimeout()
      if (a.currentTime > 0.5) lastPosRef.current = a.currentTime
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback' } catch {}
      if ('mediaSession' in navigator) {
        try { navigator.mediaSession.playbackState = 'playing' } catch {}
      }
    }
    const onPause = () => {
      setIsPlaying(false)
      if (a.currentTime > 0.5) lastPosRef.current = a.currentTime
      if ('mediaSession' in navigator) {
        try { navigator.mediaSession.playbackState = 'paused' } catch {}
      }
    }
    const onWaiting = () => { if (wantPlayingRef.current) setIsBuffering(true) }
    // Do NOT call play() again from canplay/loadeddata: on iOS it can cancel the
    // pending gesture-bound play() and leave the element stuck buffering.
    const onCanPlay = () => {
      if (!playPendingRef.current && !audioRef.current?.paused) setIsBuffering(false)
      const target = resumePosRef.current != null ? resumePosRef.current : (lastPosRef.current > 0.5 ? lastPosRef.current : null)
      if (target != null && target > 0.5) {
        try { if (Math.abs(a.currentTime - target) > 0.8) a.currentTime = target } catch {}
      }
    }
    const onLoadedMeta = () => {
      onDur()
      const target = resumePosRef.current != null ? resumePosRef.current : (lastPosRef.current > 0.5 ? lastPosRef.current : null)
      if (target != null && target > 0.5) {
        try { a.currentTime = target } catch {}
      }
    }
    const onPlayingEv = () => {
      setIsBuffering(false)
      clearStartTimeout()
      playPendingRef.current = false
      const target = resumePosRef.current != null ? resumePosRef.current : (lastPosRef.current > 0.5 ? lastPosRef.current : null)
      if (target != null && target > 0.5) {
        try { if (Math.abs(a.currentTime - target) > 0.8) a.currentTime = target } catch {}
        resumePosRef.current = null
      }
      const cur = currentRef.current
      if (cur?.id) retryRef.current = { trackId: String(cur.id), count: 0 }
      skipsRef.current = 0
      if (preloadTimerRef.current) clearTimeout(preloadTimerRef.current)
      preloadTimerRef.current = setTimeout(() => {
        preloadTimerRef.current = null
        const q = queueRef.current; const i = indexRef.current
        if (q?.length && wantPlayingRef.current && !a.paused) preloadNext(q, i)
      }, IS_TOUCH ? 3500 : 1500)
    }
    const onStalled = () => { if (wantPlayingRef.current) setIsBuffering(true) }
    const onError = () => {
      const aa = audioRef.current
      const mediaErr = aa?.error
      // Ignore aborts caused by intentional source changes.
      if (mediaErr && mediaErr.code === 1) return

      playPendingRef.current = false
      clearStartTimeout()
      const cur = currentRef.current
      const id = cur?.id != null ? String(cur.id) : null
      if (!id) { setIsBuffering(false); setIsPlaying(false); return }
      // Трек просто подгружался после открытия страницы: сам он играть не должен.
      if (!wantPlayingRef.current) { setIsBuffering(false); return }
      if (retryRef.current.trackId !== id) retryRef.current = { trackId: id, count: 0 }
      const stillWanted = () => audioRef.current && String(currentRef.current?.id) === id && wantPlayingRef.current
      const stopWith = (msg) => {
        setIsBuffering(false)
        setIsPlaying(false)
        wantPlayingRef.current = false
        showToast(msg, 'error')
      }
      const skip = () => {
        const limit = Math.min(5, queueRef.current.length)
        skipsRef.current += 1
        if (skipsRef.current >= limit) {
          skipsRef.current = 0
          stopWith(limit > 1 ? 'Несколько песен подряд недоступны. Попробуйте другой список.' : `«${cur.title}» недоступна.`)
          return
        }
        showToast(`«${cur.title}» недоступна, включаю следующую.`, 'info')
        advanceRef.current?.('skip')
      }

      setIsBuffering(true)
      lastRetryAtRef.current = Date.now()
      const attempt = ++retryRef.current.count
      checkTrack(id).then((state) => {
        if (!stillWanted()) return
        if (state === 'gone') { skip(); return }
        if (state === 'auth') { stopWith('Нужно заново войти в аккаунт.'); return }
        if (attempt > 3) {
          // Ссылка есть, а файл не играет — пропускаем. Нет связи — ждём, а не листаем всю очередь.
          if (state === 'ok') skip()
          else stopWith('Нет связи с сервером. Нажмите Play, чтобы попробовать ещё раз.')
          return
        }
        setTimeout(() => {
          if (!stillWanted()) return
          const a2 = audioRef.current
          try { a2.pause(); a2.src = audioSrc(id) } catch {}
          wantPlayingRef.current = true
          playPendingRef.current = true
          const p = a2.play()
          if (p && typeof p.catch === 'function') p.catch(() => { playPendingRef.current = false })
        }, attempt === 1 ? 600 : 1800)
      })
    }
    const onEnd = () => {
      lastPosRef.current = 0
      resumePosRef.current = null
      if (!queueRef.current.length) { wantPlayingRef.current = false; setIsPlaying(false); setIsBuffering(false); return }
      if (!waveRef.current.active && repeatRef.current) {
        wantPlayingRef.current = true
        moveTo(0)
        const p = a.play()
        if (p && typeof p.catch === 'function') p.catch(() => { wantPlayingRef.current = false; setIsPlaying(false) })
        return
      }
      advanceRef.current?.('end')
    }

    a.addEventListener('timeupdate', onTime)
    a.addEventListener('loadedmetadata', onLoadedMeta)
    a.addEventListener('durationchange', onDur)
    a.addEventListener('loadeddata', onCanPlay)
    a.addEventListener('play', onPlay)
    a.addEventListener('pause', onPause)
    a.addEventListener('waiting', onWaiting)
    a.addEventListener('stalled', onStalled)
    a.addEventListener('canplay', onCanPlay)
    a.addEventListener('playing', onPlayingEv)
    a.addEventListener('error', onError)
    a.addEventListener('ended', onEnd)

    return () => {
      try { persistState() } catch {}
      clearStartTimeout()
      a.pause(); a.src=''
      if (a.parentNode) a.parentNode.removeChild(a)
      a.removeEventListener('timeupdate', onTime)
      a.removeEventListener('loadedmetadata', onLoadedMeta)
      a.removeEventListener('durationchange', onDur)
      a.removeEventListener('loadeddata', onCanPlay)
      if (preloadTimerRef.current) { clearTimeout(preloadTimerRef.current); preloadTimerRef.current = null }
      a.removeEventListener('play', onPlay)
      a.removeEventListener('pause', onPause)
      a.removeEventListener('waiting', onWaiting)
      a.removeEventListener('stalled', onStalled)
      a.removeEventListener('canplay', onCanPlay)
      a.removeEventListener('playing', onPlayingEv)
      a.removeEventListener('error', onError)
      a.removeEventListener('ended', onEnd)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => { applyVolumeToOutput(); localStorage.setItem('ym-volume', String(volume)) }, [volume, applyVolumeToOutput])

  // Restore last track (paused) so user can continue quickly.
  useEffect(() => {
    const a = audioRef.current
    if (!a || restoreAppliedRef.current) return
    const saved = savedRef.current
    if (!saved?.current?.id) { restoreAppliedRef.current = true; return }
    const q = Array.isArray(saved.queue) && saved.queue.length ? saved.queue : [saved.current]
    const idx = Number.isInteger(saved.index) && q[saved.index] ? saved.index : Math.max(0, q.findIndex(t => String(t.id) === String(saved.current.id)))
    const safeIdx = idx >= 0 ? idx : 0
    const t = q[safeIdx] || saved.current
    setQueue(q); queueRef.current = q
    setIndex(safeIdx); indexRef.current = safeIdx
    setCurrent(t); currentRef.current = t
    setDuration(Number(saved.duration) || Number(t?.duration) || 0)
    // Позицию применит loadedmetadata/Play. Если выбрать другой трек, playIndex её сбросит.
    const savedPos = Number(saved.progress) || 0
    const savedDur = Number(saved.duration) || Number(t?.duration) || 0
    const resumeAt = savedPos > 0 && !(savedDur && savedPos >= savedDur - 1) ? savedPos : 0
    lastPosRef.current = resumeAt
    setProgress(resumeAt)
    // On mobile, never start a media load before a user gesture (iOS suspends it).
    if (!IS_TOUCH) {
      a.src = audioSrc(t.id)
      a.load()
    }
    restoreAppliedRef.current = true
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const id = setInterval(() => { if (currentRef.current) persistState() }, 5000)
    const onVis = () => { if (document.visibilityState === 'hidden') persistState() }
    const onBeforeUnload = () => persistState()
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      clearInterval(id)
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [persistState])

  const stopWave = useCallback(() => {
    waveRef.current.active = false
    waveRef.current.loading = false
    setWaveActive(false)
  }, [])

  const appendWaveTracks = useCallback((seedTrackId = null) => {
    const wr = waveRef.current
    if (!wr.active) return Promise.resolve([])
    if (wr.loading) return wr.promise || Promise.resolve([])
    wr.loading = true
    wr.promise = (async () => { try {
      const res = await getWaveTracks({ queueTrackId: seedTrackId })
      const got = Array.isArray(res?.tracks) ? res.tracks : []
      if (waveRef.current !== wr || !wr.active) return [] // волну уже выключили
      if (res?.batchId) wr.batchId = res.batchId
      if (!got.length) return []
      // Dedupe against recent queue tail to avoid immediate repeats.
      const seen = new Set((queueRef.current || []).slice(-60).map(t => String(t.id)))
      const fresh = got.filter(t => t?.id && !seen.has(String(t.id)))
      const add = (fresh.length ? fresh : got).slice(0, 30)
      if (!add.length) return []
      const merged = [...(queueRef.current || []), ...add]
      setQueue(merged); queueRef.current = merged
      return add
    } catch (e) {
      console.warn('Wave load failed', e)
      return []
    } finally {
      wr.loading = false
    } })()
    return wr.promise
  }, [])

  const prefetchWave = useCallback(async ({ force = false } = {}) => {
    const seed = waveSeedRef.current
    if (!force && seed?.tracks?.length && (Date.now() - seed.at) < 5 * 60 * 1000) return seed.tracks
    try {
      const res = await getWaveTracks({})
      const tracks = Array.isArray(res?.tracks) ? res.tracks.filter(t => t?.id && t.available !== false) : []
      if (tracks.length) {
        waveSeedRef.current = { tracks, batchId: res?.batchId || null, at: Date.now() }
        return tracks
      }
    } catch (e) {
      console.warn('Wave prefetch failed', e)
    }
    return null
  }, [])

  const startWave = useCallback(async () => {
    const seed = waveSeedRef.current
    const hasSeed = seed?.tracks?.length && (Date.now() - seed.at) < 5 * 60 * 1000
    if (hasSeed) {
      // Start synchronously inside the user gesture for mobile autoplay.
      waveRef.current = { active: true, batchId: seed.batchId, loading: false, station: 'user:onyourwave' }
      setWaveActive(true)
      setShuffle(false); shuffleRef.current = false; originalOrderRef.current = null
      setRepeat(false); repeatRef.current = false
      setQueue(seed.tracks); queueRef.current = seed.tracks
      playIndex(0, seed.tracks, { keepWave: true })
      // Refresh in background so next start gets a fresh mix.
      prefetchWave({ force: true }).catch(() => {})
      return true
    }

    waveRef.current = { active: true, batchId: null, loading: false, station: 'user:onyourwave' }
    setWaveActive(true)
    setShuffle(false); shuffleRef.current = false; originalOrderRef.current = null
    setRepeat(false); repeatRef.current = false
    setIsBuffering(true)
    wantPlayingRef.current = true
    try {
      const tracks = await prefetchWave({ force: true })
      if (!tracks?.length) {
        stopWave()
        setIsBuffering(false)
        wantPlayingRef.current = false
        showToast('Не удалось запустить «Мою волну». Попробуйте позже.', 'error')
        return false
      }
      setQueue(tracks); queueRef.current = tracks
      playIndex(0, tracks, { keepWave: true })
      return true
    } catch (e) {
      console.warn('Wave start failed', e)
      stopWave()
      setIsBuffering(false)
      wantPlayingRef.current = false
      const msg = e?.status === 401
        ? 'Нужно заново войти в аккаунт, чтобы запустить «Мою волну».'
        : 'Не удалось запустить «Мою волну». Попробуйте позже.'
      showToast(msg, 'error')
      return false
    }
  }, [playIndex, stopWave, showToast, prefetchWave])

  const maybeExtendWave = useCallback(async (reason = 'next') => {
    const wr = waveRef.current
    if (!wr.active) return
    const q = queueRef.current || []
    const i = indexRef.current
    const remaining = q.length - 1 - i
    if (remaining > 2 && reason !== 'end') return
    const seed = currentRef.current?.id || q[q.length - 1]?.id || null
    await appendWaveTracks(seed)
  }, [appendWaveTracks])

  maybeExtendWaveRef.current = maybeExtendWave

  // Переход к следующей песне. reason: 'next' — кнопка, 'end' — песня кончилась, 'skip' — недоступна.
  const advance = useCallback((reason) => {
    const q = queueRef.current; const i = indexRef.current
    if (!q.length) return
    const wave = waveRef.current.active
    const stop = () => {
      wantPlayingRef.current = false
      clearStartTimeout()
      setIsPlaying(false); setIsBuffering(false)
    }
    if (i + 1 < q.length) {
      playIndex(i + 1)
      if (wave) maybeExtendWave('next')
    } else if (wave) {
      // End of wave queue: fetch more, then continue.
      wantPlayingRef.current = true
      setIsBuffering(true)
      const before = q.length
      maybeExtendWave('end').then(() => {
        if (!waveRef.current.active || indexRef.current !== i) return
        if (queueRef.current.length > before) playIndex(before)
        else { stop(); showToast('Поток «Моя волна» временно недоступен.', 'error') }
      })
    } else if (shuffleRef.current && q.length > 1) {
      // Все песни прозвучали по разу: новый круг в новом порядке, без повтора последней.
      const last = q[i]
      const again = [...shuffleArray(q.filter((_, k) => k !== i)), last]
      setQueue(again); queueRef.current = again
      playIndex(0)
    } else if (repeatRef.current) {
      playIndex(0)
    } else if (reason !== 'next') {
      stop()
    }
  }, [playIndex, maybeExtendWave, showToast, clearStartTimeout])
  advanceRef.current = advance

  const next = useCallback(() => advance('next'), [advance])

  const playFromQueue = useCallback((pos) => {
    if (pos === indexRef.current || !queueRef.current[pos]) return
    playIndex(pos)
    if (waveRef.current.active) maybeExtendWave('next')
  }, [playIndex, maybeExtendWave])

  const removeFromQueue = useCallback((pos) => {
    const q = queueRef.current
    if (pos <= indexRef.current || pos >= q.length) return
    const rest = q.filter((_, k) => k !== pos)
    setQueue(rest); queueRef.current = rest
    persistState()
    if (waveRef.current.active) maybeExtendWave('next')
  }, [persistState, maybeExtendWave])

  const clearUpcoming = useCallback(() => {
    const rest = queueRef.current.slice(0, indexRef.current + 1)
    setQueue(rest); queueRef.current = rest
    persistState()
  }, [persistState])

  // Порядок меняется сразу, поэтому в очереди видно, что действительно прозвучит дальше.
  const applyShuffle = useCallback((on) => {
    if (on === shuffleRef.current) return
    shuffleRef.current = on
    setShuffle(on)
    const q = queueRef.current; const i = indexRef.current
    let order = q
    if (on) {
      originalOrderRef.current = q.map(t => String(t.id))
      if (q[i]) order = [q[i], ...shuffleArray(q.filter((_, k) => k !== i))]
    } else if (originalOrderRef.current) {
      const pos = new Map(originalOrderRef.current.map((id, k) => [id, k]))
      const at = (t) => pos.get(String(t.id)) ?? Infinity
      order = q.slice().sort((x, y) => (at(x) === at(y) ? 0 : at(x) - at(y)))
      originalOrderRef.current = null
    }
    const ni = q[i] ? order.indexOf(q[i]) : i
    setQueue(order); queueRef.current = order
    setIndex(ni); indexRef.current = ni
    persistState()
  }, [persistState])

  const prev = useCallback(() => {
    const a = audioRef.current; const i = indexRef.current
    if (a && a.currentTime > 3) { moveTo(0); return }
    if (i > 0) playIndex(i-1); else if (a) moveTo(0)
  }, [playIndex, moveTo])

  const seek = useCallback((sec) => {
    const a = audioRef.current; if (!a) return
    const nextSec = Math.max(0, Math.min(Number(sec) || 0, isFinite(a.duration) ? a.duration : (Number(sec) || 0)))
    moveTo(nextSec)
  }, [moveTo])

  const applyLiked = useCallback((set) => {
    likedRef.current = set
    setLikedIds(set); persistLiked(set)
  }, [])

  const setLikedLocal = useCallback((id, liked) => {
    const set = new Set(likedRef.current)
    if (liked) set.add(id); else set.delete(id)
    likeChangesRef.current.set(id, liked)
    applyLiked(set)
  }, [applyLiked])

  const toggleLike = useCallback(async (track) => {
    if (!track?.id) return false
    const id = String(track.id)
    if (likeBusyRef.current.has(id)) return likedRef.current.has(id)
    const nowLiked = !likedRef.current.has(id)
    likeBusyRef.current.add(id)
    setLikedLocal(id, nowLiked)
    try {
      const uid = accountUid || window.__YM_UID__
      if (!uid) throw new Error('No account uid')
      await ym.postForm(`/users/${uid}/likes/tracks/${nowLiked ? 'add-multiple' : 'remove'}`, { 'track-ids': id })
      return nowLiked
    } catch (e) {
      console.warn('Like failed', e)
      setLikedLocal(id, !nowLiked)
      showToast(nowLiked ? 'Не удалось сохранить лайк в Яндекс Музыке.' : 'Не удалось убрать лайк в Яндекс Музыке.', 'error')
      return !nowLiked
    } finally {
      likeBusyRef.current.delete(id)
    }
  }, [accountUid, setLikedLocal, showToast])

  // Останавливает музыку и стирает всё, что относится к аккаунту.
  const resetPlayer = useCallback(() => {
    const a = audioRef.current
    wantPlayingRef.current = false
    playPendingRef.current = false
    clearStartTimeout()
    if (preloadTimerRef.current) { clearTimeout(preloadTimerRef.current); preloadTimerRef.current = null }
    stopWave()
    waveSeedRef.current = null
    originalOrderRef.current = null
    lastPosRef.current = 0
    resumePosRef.current = null
    queueRef.current = []; indexRef.current = -1; currentRef.current = null
    setQueue([]); setIndex(-1); setCurrent(null)
    setProgress(0); setDuration(0); setIsPlaying(false); setIsBuffering(false)
    if (a) { a.pause(); a.removeAttribute('src'); a.load() }
    likeChangesRef.current = new Map()
    applyLiked(new Set())
    for (const k of [STORAGE_KEY, 'ym-liked-ids', OWNER_KEY]) { try { localStorage.removeItem(k) } catch {} }
    document.title = 'Моя Музыка'
  }, [applyLiked, clearStartTimeout, stopWave])

  useEffect(() => {
    window.addEventListener('ym-logout', resetPlayer)
    return () => window.removeEventListener('ym-logout', resetPlayer)
  }, [resetPlayer])

  // На странице входа нет кнопок плеера, поэтому музыка не должна играть.
  useEffect(() => {
    if (authStatus !== 'anon') return
    wantPlayingRef.current = false
    clearStartTimeout()
    setIsBuffering(false)
    audioRef.current?.pause()
  }, [authStatus, clearStartTimeout])

  // Лайки берём из Яндекса, чтобы сердечки совпадали на всех устройствах.
  useEffect(() => {
    if (authStatus !== 'authed' || !accountUid) return
    let owner = null
    try { owner = localStorage.getItem(OWNER_KEY) } catch {}
    if (owner && owner !== accountUid) resetPlayer()
    let dead = false
    likeChangesRef.current = new Map()
    getLikedTrackIds(accountUid).then((ids) => {
      if (dead) return
      const set = new Set(ids)
      if (!owner) {
        // Первая синхронизация: лайки, которых нет в Яндексе, не теряем молча.
        const localOnly = [...likedRef.current].filter(id => !set.has(id) && !likeChangesRef.current.has(id))
        if (localOnly.length) { try { localStorage.setItem('ym-liked-ids-backup', JSON.stringify(localOnly)) } catch {} }
      }
      // Лайки, нажатые пока список загружался, важнее загруженного.
      for (const [id, liked] of likeChangesRef.current) { if (liked) set.add(id); else set.delete(id) }
      applyLiked(set)
      try { localStorage.setItem(OWNER_KEY, accountUid) } catch {}
    }).catch((e) => console.warn('Likes sync failed', e))
    return () => { dead = true }
  }, [authStatus, accountUid, applyLiked, resetPlayer])

  const isLiked = useCallback((id) => likedIds.has(String(id)), [likedIds])

  const value = useMemo(() => ({
    current, queue, index, isPlaying, isBuffering, progress, duration, volume, shuffle, repeat,
    fxMode, setFxMode, FX_MODES,
    likedIds, playTrack, playList, togglePlay, next, prev, seek, setVolume,
    playFromQueue, removeFromQueue, clearUpcoming,
    waveActive, startWave, stopWave, prefetchWave,
    setShuffle: (v) => {
      const nv = typeof v === 'function' ? v(shuffleRef.current) : v
      if (nv && waveRef.current.active) stopWave()
      applyShuffle(!!nv)
    },
    setRepeat: (v) => {
      const nv = typeof v === 'function' ? v(repeatRef.current) : v
      if (nv && waveRef.current.active) stopWave()
      setRepeat(nv)
    },
    toggleLike, isLiked, fmtTime, audioRef,
  }), [current, queue, index, isPlaying, isBuffering, progress, duration, volume, shuffle, repeat, fxMode, setFxMode, likedIds, playTrack, playList, togglePlay, next, prev, seek, playFromQueue, removeFromQueue, clearUpcoming, applyShuffle, toggleLike, isLiked, waveActive, startWave, stopWave, prefetchWave])

  return <PlayerCtx.Provider value={value}>{children}</PlayerCtx.Provider>
}

export function AuthProvider({ children }) {
  const [status, setStatus] = useState('loading') // loading | offline | anon | authed
  const [account, setAccount] = useState(null)
  const [pendingCode, setPendingCode] = useState(null)
  const refresh = useCallback(async () => {
    try {
      const s = await authApi.status()
      // Страница-заглушка хостинга вместо ответа сервера — это сбой, а не выход из аккаунта.
      if (typeof s?.authorized !== 'boolean') throw new Error('Unexpected auth response')
      if (s.authorized) {
        setAccount(prev => s.account || prev)
        setPendingCode(null)
        if (s.account?.uid) window.__YM_UID__ = s.account.uid
        setStatus('authed')
        return s
      }
      setAccount(null); setStatus('anon')
      setPendingCode(s?.pendingInfo?.user_code || null)
      return s
    } catch (e) {
      // Нет связи или сервер просыпается: вход остаётся в силе, просто пробуем позже.
      setStatus(prev => (prev === 'loading' ? 'offline' : prev))
      return null
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  useEffect(() => {
    if (status !== 'offline') return
    const id = setInterval(refresh, 4000)
    return () => clearInterval(id)
  }, [status, refresh])

  // Refresh auth status when tab/window regains focus (important on phones: Yandex may open in another tab/app)
  useEffect(() => {
    const onFocus = () => { refresh() }
    const onVis = () => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener('focus', onFocus)
    window.addEventListener('pageshow', onFocus)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pageshow', onFocus)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [refresh])

  // Complete device authorization automatically even if the user left our tab to confirm in Yandex
  useEffect(() => {
    if (status !== 'anon' || !pendingCode) return
    let dead = false
    const tick = async () => {
      try {
        const r = await authApi.poll()
        if (dead) return
        if (r?.ok) { setPendingCode(null); await refresh() }
      } catch (e) {
        if (dead) return
        if (e?.status === 400) { setPendingCode(null); await refresh() }
      }
    }
    const id = setInterval(tick, 4000)
    return () => { dead = true; clearInterval(id) }
  }, [status, pendingCode, refresh])

  const logout = useCallback(async () => {
    window.dispatchEvent(new CustomEvent('ym-logout'))
    try { await authApi.logout() } catch {}
    setAccount(null); setStatus('anon'); setPendingCode(null)
  }, [])

  const value = useMemo(() => ({ status, account, refresh, logout }), [status, account, refresh, logout])
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>
}
