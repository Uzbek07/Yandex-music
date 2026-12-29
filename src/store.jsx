import React, { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { ym, authApi, audioSrc, prefetchTrackDirect } from './api.js'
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
  const [volume, setVolume] = useState(() => clamp(Number(localStorage.getItem('ym-volume')) || 0.9, 0, 1))
  const [shuffle, setShuffle] = useState(() => readSaved()?.shuffle ?? false)
  const [repeat, setRepeat] = useState(() => readSaved()?.repeat ?? false)
  const [fxMode, setFxModeState] = useState(() => readSavedFxMode())
  const [likedIds, setLikedIds] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('ym-liked-ids')||'[]')) } catch { return new Set() }
  })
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

  const persistState = useCallback(() => {
    const q = queueRef.current || []
    const a = audioRef.current
    savePlayerState({
      queue: q.slice(0, 400),
      index: indexRef.current,
      current: currentRef.current,
      progress: a?.currentTime || 0,
      duration: a?.duration || duration || 0,
      volume: volumeRef.current,
      shuffle: shuffleRef.current,
      repeat: repeatRef.current,
      fxMode: fxModeRef.current,
      savedAt: Date.now(),
    })
  }, [duration])

  const persistLiked = (set) => { try { localStorage.setItem('ym-liked-ids', JSON.stringify([...set])) } catch {} }

  const preloadNext = useCallback((q, currentIndex) => {
    if (!q || !q.length) return
    const indices = []
    if (shuffleRef.current && q.length > 1) {
      const used = new Set([currentIndex])
      while (indices.length < 2 && used.size < q.length) {
        let cand = currentIndex; let guard = 0
        while (used.has(cand) && guard++ < 30) cand = Math.floor(Math.random() * q.length)
        if (used.has(cand)) break
        used.add(cand); indices.push(cand)
      }
    } else {
      for (let step = 1; step <= 2; step++) {
        let ni = currentIndex + step
        if (ni >= q.length) {
          if (repeatRef.current && q.length) ni = ni % q.length
          else break
        }
        if (!indices.includes(ni)) indices.push(ni)
      }
    }
    for (const idx of indices) {
      const t = q[idx]
      if (t?.id) prefetchTrackDirect(t.id)
    }
  }, [])

  const playIndex = useCallback((i, qOverride) => {
    const q = qOverride || queueRef.current
    const t = q[i]
    if (!t) return
    const a = audioRef.current
    if (!a) return
    retryRef.current = { trackId: String(t.id), count: 0 }
    clearStartTimeout()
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
    prefetchTrackDirect(t.id)

    const nextSrc = audioSrc(t.id)
    a.src = nextSrc
    try { a.load() } catch {}

    // Hint only (no pause, no auto-skip). Keep loading state visible.
    startTimeoutRef.current = setTimeout(() => {
      startTimeoutRef.current = null
      const aa = audioRef.current
      if (!aa) return
      if (String(currentRef.current?.id) !== String(t.id)) return
      // If already playing/started, nothing to do.
      if (!aa.paused || aa.currentTime > 0) return
      // Keep buffering indicator (do not make UI look paused/stopped).
      setIsBuffering(true)
      try {
        aa.load()
        const pp = aa.play()
        if (pp && typeof pp.catch === 'function') pp.catch(() => {})
      } catch {}
      showToast('Трек долго загружается. Проверьте интернет/вход и нажмите Play ещё раз.', 'error')
    }, 12000)

    // Must be called synchronously from a user gesture on mobile.
    const p = a.play()
    if (p && typeof p.catch === 'function') p.catch((err) => {
      console.warn('Audio play failed', err)
      const name = err?.name || ''
      // AbortError is common on mobile when src changes mid-play. Don't spam toasts; let canplay retry.
      if (name === 'AbortError') {
        if (wantPlayingRef.current && String(currentRef.current?.id) === String(t.id)) {
          setIsBuffering(true)
        } else {
          clearStartTimeout()
          setIsBuffering(false)
        }
        return
      }
      clearStartTimeout()
      setIsBuffering(false)
      if (name === 'NotAllowedError') {
        // Keep intent so one tap on Play resumes; mobile blocks autoplay/auto-next without gesture.
        wantPlayingRef.current = true
        setIsPlaying(false)
        showToast('Нажмите Play для запуска трека (браузер требует действие пользователя).', 'error')
      } else {
        showToast('Не удалось запустить воспроизведение. Нажмите Play ещё раз.', 'error')
      }
    })

    document.title = `${t.title} — ${t.artistText} | Моя Музыка`
    preloadNext(q, i)
    persistState()
  }, [ensureFx, preloadNext, persistState, applyVolumeToOutput, clearStartTimeout, showToast])

  playIndexRef.current = playIndex

  const playList = useCallback((list, startIndex=0, doShuffle=false) => {
    let filtered = (list || []).filter(t => t && t.id && t.available !== false)
    if (filtered.length === 0) return
    if (doShuffle) filtered = shuffleArray(filtered)
    setQueue(filtered); queueRef.current = filtered
    const idx = Math.min(Math.max(0, startIndex), filtered.length-1)
    playIndex(idx, filtered)
  }, [playIndex])
  playListRef.current = playList

  const playTrack = useCallback((track, list) => {
    if (list && list.length) {
      const idx = list.findIndex(t => String(t.id) === String(track.id))
      playList(list, idx >= 0 ? idx : 0)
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
      wantPlayingRef.current = true
      // Only (re)load when there is no source yet. Resetting src on resume breaks mobile playback.
      if (t?.id) {
        const nextSrc = audioSrc(t.id)
        const curAttr = a.getAttribute('src') || ''
        const curAbs = a.src || ''
        const same = curAttr === nextSrc || curAbs === nextSrc || curAbs.endsWith(nextSrc)
        if (!same) {
          a.src = nextSrc
          try { a.load() } catch {}
        }
      }
      if (fxModeRef.current !== 'off') {
        const fx = ensureFx(true)
        if (fx) fx.resume()
      }
      setIsBuffering(true)
      clearStartTimeout()
      startTimeoutRef.current = setTimeout(() => {
        startTimeoutRef.current = null
        const aa = audioRef.current
        if (!aa) return
        if (!aa.paused || aa.currentTime > 0) return
        setIsBuffering(true)
        try {
          aa.load()
          const pp = aa.play()
          if (pp && typeof pp.catch === 'function') pp.catch(() => {})
        } catch {}
        showToast('Трек долго загружается. Проверьте интернет/вход и нажмите Play ещё раз.', 'error')
      }, 12000)

      const p = a.play()
      if (p && typeof p.catch === 'function') p.catch((err) => {
        console.warn('Audio play failed', err)
        const name = err?.name || ''
        if (name === 'AbortError') {
          if (wantPlayingRef.current) setIsBuffering(true)
          return
        }
        clearStartTimeout()
        setIsBuffering(false)
        if (name === 'NotAllowedError') {
          wantPlayingRef.current = false
          showToast('Браузер заблокировал автозапуск. Нажмите Play.', 'error')
        } else {
          showToast('Не удалось запустить воспроизведение. Нажмите Play ещё раз.', 'error')
        }
      })
    } else {
      wantPlayingRef.current = false
      clearStartTimeout()
      a.pause()
    }
  }, [ensureFx, clearStartTimeout, showToast])

  useEffect(() => {
    // Real <audio> in DOM with playsinline is important for iOS/Safari background playback.
    const a = document.createElement('audio')
    a.preload = 'auto'
    a.setAttribute('playsinline', '')
    a.setAttribute('webkit-playsinline', '')
    a.setAttribute('x-webkit-airplay', 'allow')
    a.style.display = 'none'
    document.body.appendChild(a)
    a.volume = volume
    audioRef.current = a

    const onTime = () => setProgress(a.currentTime || 0)
    const onDur = () => setDuration(a.duration || 0)
    const onPlay = () => {
      wantPlayingRef.current = true
      setIsPlaying(true); setIsBuffering(false)
      clearStartTimeout()
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback' } catch {}
      if ('mediaSession' in navigator) {
        try { navigator.mediaSession.playbackState = 'playing' } catch {}
      }
    }
    const onPause = () => {
      setIsPlaying(false)
      if ('mediaSession' in navigator) {
        try { navigator.mediaSession.playbackState = 'paused' } catch {}
      }
    }
    const scheduleStallRecovery = (ms = 8000) => {
      if (startTimeoutRef.current) return // don't keep pushing recovery out on repeated waiting events
      startTimeoutRef.current = setTimeout(() => {
        startTimeoutRef.current = null
        const aa = audioRef.current
        const cur = currentRef.current
        if (!aa || !cur?.id || !wantPlayingRef.current) return
        if (!aa.paused && !aa.seeking && aa.readyState >= 3) return
        try { aa.load() } catch {}
        const p = aa.play()
        if (p && typeof p.catch === 'function') p.catch(() => {})
      }, ms)
    }
    const onWaiting = () => {
      setIsBuffering(true)
      // Mid-playback stall (mobile/network): auto-recover if it doesn't resume.
      if (wantPlayingRef.current) scheduleStallRecovery(9000)
    }
    const onCanPlay = () => {
      setIsBuffering(false)
      // If playback was intended but still paused (mobile hiccup), try to resume.
      const aa = audioRef.current
      const cur = currentRef.current
      if (!aa || !cur?.id || !wantPlayingRef.current) return
      if (!aa.paused || aa.currentTime > 0) return
      const p = aa.play()
      if (p && typeof p.catch === 'function') p.catch(() => {})
    }
    const onPlayingEv = () => { setIsBuffering(false); clearStartTimeout() }
    const onStalled = () => {
      setIsBuffering(true)
      if (wantPlayingRef.current) scheduleStallRecovery(9000)
    }
    const onError = () => {
      const aa = audioRef.current
      const mediaErr = aa?.error
      // Ignore aborts caused by intentional source changes.
      if (mediaErr && mediaErr.code === 1) return

      const cur = currentRef.current
      const id = cur?.id != null ? String(cur.id) : null
      if (!id) { setIsBuffering(false); setIsPlaying(false); clearStartTimeout(); return }
      if (retryRef.current.trackId !== id) retryRef.current = { trackId: id, count: 0 }
      if (retryRef.current.count < 1) {
        retryRef.current.count += 1
        setIsBuffering(true)
        setTimeout(() => {
          const a2 = audioRef.current
          if (!a2 || String(currentRef.current?.id) !== id) return
          // retry same source
          try { a2.load() } catch {}
          const p = a2.play()
          if (p && typeof p.catch === 'function') p.catch(() => {})
        }, 700)
        return
      }

      clearStartTimeout()
      setIsBuffering(false)
      setIsPlaying(false)

      // If auth expired, ask user to re-login instead of looping errors.
      try {
        fetch('/api/auth/status', { credentials: 'include' })
          .then(r => r.json())
          .then((d) => { if (d && d.authorized === false) window.dispatchEvent(new CustomEvent('ym-auth-expired')) })
          .catch(() => {})
      } catch {}

      // Auto-skip once to the next track to avoid getting stuck on a broken/expired item.
      const q = queueRef.current; const i = indexRef.current
      let next = i + 1
      if (shuffleRef.current && q.length > 1) {
        let n = i; let guard = 0; while (n === i && guard++ < 20) n = Math.floor(Math.random() * q.length); next = n
      }
      if (wantPlayingRef.current && next < q.length && q.length > 1) {
        wantPlayingRef.current = true
        showToast('Не удалось воспроизвести трек, переключаю на следующий…', 'error')
        setTimeout(() => {
          if (!wantPlayingRef.current) return
          playIndexRef.current?.(next, q)
        }, 350)
        return
      }
      wantPlayingRef.current = false
      showToast('Не удалось воспроизвести трек. Нажмите Play ещё раз (проверьте интернет/вход).', 'error')
    }
    const onEnd = () => {
      if (repeatRef.current) {
        wantPlayingRef.current = true
        a.currentTime = 0
        const p = a.play()
        if (p && typeof p.catch === 'function') p.catch((err) => {
          if (err?.name === 'NotAllowedError') showToast('Нажмите Play для продолжения (браузер требует действие).', 'error')
        })
        return
      }
      const q = queueRef.current; const i = indexRef.current
      if (!q.length) { wantPlayingRef.current = false; setIsPlaying(false); return }
      let next = i + 1
      if (shuffleRef.current && q.length > 1) {
        let n = i; let guard=0; while(n===i && guard++<20) n = Math.floor(Math.random()*q.length); next = n
      }
      if (next < q.length) playIndexRef.current?.(next, q)
      else {
        // End of queue: stop cleanly (no surprise jump).
        wantPlayingRef.current = false
        clearStartTimeout()
        setIsPlaying(false)
        setIsBuffering(false)
      }
    }

    a.addEventListener('timeupdate', onTime)
    a.addEventListener('loadedmetadata', onDur)
    a.addEventListener('durationchange', onDur)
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
      a.removeEventListener('loadedmetadata', onDur)
      a.removeEventListener('durationchange', onDur)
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
    a.src = audioSrc(t.id)
    a.load()
    const seekTo = Number(saved.progress) || 0
    const applySeek = () => {
      if (seekTo > 0 && isFinite(seekTo)) {
        try { a.currentTime = Math.min(seekTo, Math.max(0, (a.duration || seekTo))) } catch {}
        setProgress(seekTo)
      }
      a.removeEventListener('loadedmetadata', applySeek)
    }
    a.addEventListener('loadedmetadata', applySeek)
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

  const next = useCallback(() => {
    const q = queueRef.current; const i = indexRef.current
    if (!q.length) return
    let n = i + 1
    if (shuffleRef.current && q.length > 1) { let cand=i; let guard=0; while(cand===i && guard++<20) cand=Math.floor(Math.random()*q.length); n=cand }
    if (n < q.length) playIndex(n); else if (repeatRef.current) playIndex(0)
  }, [playIndex])

  const prev = useCallback(() => {
    const a = audioRef.current; const i = indexRef.current
    if (a && a.currentTime > 3) { a.currentTime = 0; return }
    if (i > 0) playIndex(i-1); else if (a) a.currentTime = 0
  }, [playIndex])

  const seek = useCallback((sec) => {
    const a = audioRef.current; if (!a) return
    const nextSec = Math.max(0, Math.min(Number(sec) || 0, isFinite(a.duration) ? a.duration : (Number(sec) || 0)))
    a.currentTime = nextSec
    setProgress(nextSec)
  }, [])

  const toggleLike = useCallback(async (track) => {
    if (!track?.id) return false
    const set = new Set(likedIds)
    const nowLiked = !set.has(String(track.id))
    if (nowLiked) set.add(String(track.id)); else set.delete(String(track.id))
    setLikedIds(set); persistLiked(set)
    try {
      const uid = (window.__YM_UID__ || '')
      if (uid) {
        if (nowLiked) await ym.postForm(`/users/${uid}/likes/tracks/add-multiple`, { 'track-ids': String(track.id) })
        else await ym.postForm(`/users/${uid}/likes/tracks/remove`, { 'track-ids': String(track.id) })
      }
    } catch {}
    return nowLiked
  }, [likedIds])

  const isLiked = useCallback((id) => likedIds.has(String(id)), [likedIds])

  const value = useMemo(() => ({
    current, queue, index, isPlaying, isBuffering, progress, duration, volume, shuffle, repeat,
    fxMode, setFxMode, FX_MODES,
    likedIds, playTrack, playList, togglePlay, next, prev, seek, setVolume,
    setShuffle: (v) => setShuffle(typeof v==='function'?v(shuffleRef.current):v),
    setRepeat: (v) => setRepeat(typeof v==='function'?v(repeatRef.current):v),
    toggleLike, isLiked, fmtTime, audioRef,
  }), [current, queue, index, isPlaying, isBuffering, progress, duration, volume, shuffle, repeat, fxMode, setFxMode, likedIds, playTrack, playList, togglePlay, next, prev, seek, toggleLike, isLiked])

  return <PlayerCtx.Provider value={value}>{children}</PlayerCtx.Provider>
}

export function AuthProvider({ children }) {
  const [status, setStatus] = useState('loading') // loading | anon | authed
  const [account, setAccount] = useState(null)
  const [pendingCode, setPendingCode] = useState(null)
  const refresh = useCallback(async () => {
    try {
      const s = await authApi.status()
      if (s?.authorized) {
        setAccount(s.account || null)
        setPendingCode(null)
        if (s.account?.uid) window.__YM_UID__ = s.account.uid
        setStatus('authed')
        return s
      }
      setAccount(null); setStatus('anon')
      setPendingCode(s?.pendingInfo?.user_code || null)
      return s
    } catch (e) {
      setStatus('anon'); setAccount(null); return null
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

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
    try { await authApi.logout() } catch {}
    setAccount(null); setStatus('anon'); setPendingCode(null)
  }, [])

  const value = useMemo(() => ({ status, account, refresh, logout }), [status, account, refresh, logout])
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>
}
