import React, { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { authApi, ym, normalizeTrack, audioSrc, prefetchTrackDirect } from './api'
import { createAudioFx, FX_MODES } from './audioFx'

const AuthCtx = createContext(null)
const PlayerCtx = createContext(null)
const ToastCtx = createContext(null)

export function useAuth() { return useContext(AuthCtx) }
export function usePlayer() { return useContext(PlayerCtx) }
export function useToast() { return useContext(ToastCtx) }

export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null)
  const show = useCallback((msg, kind='info') => {
    setToast({ msg, kind, id: Date.now() })
    setTimeout(() => setToast(t => (t && t.msg === msg ? null : t)), 2600)
  }, [])
  useEffect(() => {
    const onToast = (e) => {
      const d = e?.detail || {}
      if (d.msg) show(d.msg, d.kind || 'info')
    }
    window.addEventListener('ym-toast', onToast)
    return () => window.removeEventListener('ym-toast', onToast)
  }, [show])
  return <ToastCtx.Provider value={{ show }}>
    {children}
    {toast && <div className={`toast ${toast.kind==='error'?'toast-error':''}`}>{toast.msg}</div>}
  </ToastCtx.Provider>
}

export function AuthProvider({ children }) {
  const [status, setStatus] = useState('loading') // loading | authed | guest
  const [account, setAccount] = useState(null)

  const refresh = useCallback(async () => {
    try {
      const r = await authApi.status()
      if (r.authorized) {
        setAccount(r.account || null); setStatus('authed')
        if (r.account?.uid) window.__YM_UID__ = r.account.uid
      } else { setAccount(null); setStatus('guest') }
      return r
    } catch {
      setAccount(null); setStatus('guest'); return { authorized:false }
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  useEffect(() => {
    if (status === 'authed' && account?.uid) window.__YM_UID__ = account.uid
  }, [status, account])

  useEffect(() => {
    const onExp = () => { setAccount(null); setStatus('guest') }
    window.addEventListener('ym-auth-expired', onExp)
    return () => window.removeEventListener('ym-auth-expired', onExp)
  }, [])

  const logout = async () => {
    await authApi.logout()
    setAccount(null); setStatus('guest')
  }

  const value = useMemo(() => ({ status, account, setAccount, refresh, logout }), [status, account, refresh])
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>
}

function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) return '0:00'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2,'0')}`
}

const PLAYER_STATE_KEY = 'ym-player-state-v1'

function loadPlayerState() {
  try {
    const raw = localStorage.getItem(PLAYER_STATE_KEY)
    if (!raw) return null
    const s = JSON.parse(raw)
    if (!s || typeof s !== 'object') return null
    return s
  } catch {
    return null
  }
}

function savePlayerState(state) {
  try { localStorage.setItem(PLAYER_STATE_KEY, JSON.stringify(state)) } catch {}
}

// Перемешивание очереди (Fisher-Yates)
function shuffleArray(arr) {
  const copy = [...arr]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

export function PlayerProvider({ children }) {
  const audioRef = useRef(null)
  const fxRef = useRef(null)
  const savedRef = useRef(loadPlayerState())
  const [fxMode, setFxModeState] = useState(() => {
    const v = savedRef.current?.fxMode || localStorage.getItem('ym-fx')
    return FX_MODES.some(m => m.id === v) ? v : 'off'
  })
  const fxModeRef = useRef(fxMode); fxModeRef.current = fxMode
  const volumeRef = useRef(0.9)
  const [current, setCurrent] = useState(() => savedRef.current?.current || null)
  const [queue, setQueue] = useState(() => Array.isArray(savedRef.current?.queue) ? savedRef.current.queue : [])
  const [index, setIndex] = useState(() => Number.isInteger(savedRef.current?.index) ? savedRef.current.index : -1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [isBuffering, setIsBuffering] = useState(false)
  const [progress, setProgress] = useState(() => Number(savedRef.current?.progress) || 0)
  const [duration, setDuration] = useState(() => Number(savedRef.current?.duration) || 0)
  const [volume, setVolume] = useState(() => {
    const sv = Number(savedRef.current?.volume)
    if (isFinite(sv)) return Math.min(1, Math.max(0, sv))
    const v = parseFloat(localStorage.getItem('ym-volume')); return isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.9
  })
  const [shuffle, setShuffle] = useState(() => !!savedRef.current?.shuffle)
  const [repeat, setRepeat] = useState(() => !!savedRef.current?.repeat)
  const [likedIds, setLikedIds] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('ym-liked-ids')||'[]')) } catch { return new Set() }
  })
  const wantPlayingRef = useRef(false)
  const queueRef = useRef(queue); queueRef.current = queue
  const indexRef = useRef(index); indexRef.current = index
  const shuffleRef = useRef(shuffle); shuffleRef.current = shuffle
  const repeatRef = useRef(repeat); repeatRef.current = repeat
  const currentRef = useRef(current); currentRef.current = current
  volumeRef.current = volume
  const retryRef = useRef({ trackId: null, count: 0 })
  const restoreAppliedRef = useRef(false)
  const playIndexRef = useRef(null)
  const playListRef = useRef(null)
  const startTimeoutRef = useRef(null)

  const clearStartTimeout = useCallback(() => {
    if (startTimeoutRef.current) {
      clearTimeout(startTimeoutRef.current)
      startTimeoutRef.current = null
    }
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

    // Mobile Safari: avoid pause()+load() race; setting src is enough.
    const nextSrc = audioSrc(t.id)
    if (a.src !== nextSrc) {
      a.src = nextSrc
    } else {
      try { a.currentTime = 0 } catch {}
    }

    // Long load hint only (no pause, no auto-skip). Keep buffering state; nudge playback.
    startTimeoutRef.current = setTimeout(() => {
      const aa = audioRef.current
      if (!aa) return
      if (String(currentRef.current?.id) !== String(t.id)) return
      if (!aa.paused || aa.currentTime > 0) return
      // Nudge: on some mobile browsers play() was interrupted and never recovered.
      if (wantPlayingRef.current) {
        try {
          const p = aa.play()
          if (p && typeof p.catch === 'function') p.catch(() => {})
        } catch {}
      }
      // Keep isBuffering=true so UI doesn't look "paused/stopped" while still loading.
      setIsBuffering(true)
      showToast('???? ????? ???????????. ????????? ????????/????. ???? ?? ?????? ? ??????? Play.', 'error')

      // One recovery attempt for the same track (no auto-skip). Helps when stream stalled.
      if (wantPlayingRef.current && String(currentRef.current?.id) === String(t.id)) {
        setTimeout(() => {
          const a2 = audioRef.current
          if (!a2 || String(currentRef.current?.id) !== String(t.id) || !wantPlayingRef.current) return
          if (!a2.paused || a2.currentTime > 0) return
          try {
            a2.src = audioSrc(t.id)
            const p2 = a2.play()
            if (p2 && typeof p2.catch === 'function') p2.catch(() => {})
          } catch {}
        }, 2500)
      }
    }, 10000)

    const attemptPlay = (attempt = 0) => {
      const aa = audioRef.current
      if (!aa || String(currentRef.current?.id) !== String(t.id)) return
      let p
      try {
        p = aa.play()
      } catch (err) {
        console.warn('Audio play threw', err)
        const name = err?.name || ''
        if (name === 'AbortError' && attempt < 3 && wantPlayingRef.current) {
          setTimeout(() => attemptPlay(attempt + 1), 220)
          return
        }
        clearStartTimeout()
        setIsBuffering(false)
        showToast('?? ??????? ????????? ???????????????. ??????? Play ??? ???.', 'error')
        return
      }
      if (p && typeof p.catch === 'function') p.catch((err) => {
        console.warn('Audio play failed', err)
        const name = err?.name || ''
        // AbortError happens during source switches on mobile; retry same track.
        if (name === 'AbortError') {
          if (attempt < 3 && String(currentRef.current?.id) === String(t.id) && wantPlayingRef.current) {
            setTimeout(() => attemptPlay(attempt + 1), 220)
            return
          }
          // Retries exhausted (common on iOS) ? wait for canplay then try once.
          if (wantPlayingRef.current && String(currentRef.current?.id) === String(t.id)) {
            const onCan = () => {
              aa.removeEventListener('canplay', onCan)
              if (String(currentRef.current?.id) !== String(t.id) || !wantPlayingRef.current) return
              const pp = aa.play()
              if (pp && typeof pp.catch === 'function') pp.catch(() => {})
            }
            aa.addEventListener('canplay', onCan, { once: true })
          }
          // Keep buffering state if we still intend to play.
          if (!wantPlayingRef.current) { clearStartTimeout(); setIsBuffering(false) }
          return
        }
        clearStartTimeout()
        setIsBuffering(false)
        if (name === 'NotAllowedError') {
          // Autoplay blocked on mobile track switches; require a tap.
          wantPlayingRef.current = false
          showToast('??????? Play ??? ??????? ????? (??????? ??????? ????????).', 'error')
        } else {
          showToast('?? ??????? ????????? ???????????????. ??????? Play ??? ???.', 'error')
        }
      })
    }
    attemptPlay(0)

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
      if (!a.src && t?.id) {
        a.src = audioSrc(t.id)
        // don't call load() here; can cause AbortError on mobile
      }
      if (fxModeRef.current !== 'off') {
        const fx = ensureFx(true)
        if (fx) fx.resume()
      }
      setIsBuffering(true)
      clearStartTimeout()
      startTimeoutRef.current = setTimeout(() => {
        const aa = audioRef.current
        if (!aa) return
        if (!aa.paused) return
        // Keep loading/buffering state; nudge playback once (helps mobile Safari).
        if (wantPlayingRef.current) {
          try { const p = aa.play(); if (p && typeof p.catch === 'function') p.catch(() => {}) } catch {}
        }
        setIsBuffering(true)
        showToast('???? ????? ???????????. ????????? ????????/????. ???? ?? ?????? ? ??????? Play.', 'error')
      }, 10000)

      const attemptPlay = (attempt = 0) => {
        const aa = audioRef.current
        if (!aa || !wantPlayingRef.current) return
        let p
        try { p = aa.play() } catch (err) {
          console.warn('Audio play threw', err)
          clearStartTimeout()
          setIsBuffering(false)
          showToast('?? ??????? ????????? ???????????????. ??????? Play ??? ???.', 'error')
          return
        }
        if (p && typeof p.catch === 'function') p.catch((err) => {
          console.warn('Audio play failed', err)
          const name = err?.name || ''
          if (name === 'AbortError') {
            if (attempt < 3 && wantPlayingRef.current) { setTimeout(() => attemptPlay(attempt + 1), 220); return }
            // Wait for media to become ready, then try once more.
            if (wantPlayingRef.current) {
              const onCan = () => {
                aa.removeEventListener('canplay', onCan)
                if (!wantPlayingRef.current || !aa.paused) return
                const pp = aa.play()
                if (pp && typeof pp.catch === 'function') pp.catch(() => {})
              }
              aa.addEventListener('canplay', onCan, { once: true })
            }
            return
          }
          clearStartTimeout()
          setIsBuffering(false)
          if (name === 'NotAllowedError') {
            wantPlayingRef.current = false
            showToast('??????? ???????????? ??????????. ??????? Play.', 'error')
          } else {
            showToast('?? ??????? ????????? ???????????????. ??????? Play ??? ???.', 'error')
          }
        })
      }
      attemptPlay(0)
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
    a.playsInline = true
    a.setAttribute('playsinline', '')
    a.setAttribute('webkit-playsinline', '')
    a.controls = false
    a.style.display = 'none'
    document.body.appendChild(a)
    a.volume = volume
    audioRef.current = a
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback' } catch {}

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
      // Safari/iOS may pause audio on background/interruption. If user didn't press pause, try to resume.
      const aEl = audioRef.current
      if (wantPlayingRef.current && aEl && aEl.src && !aEl.ended) {
        setTimeout(() => {
          const aa = audioRef.current
          if (!aa || !wantPlayingRef.current || !aa.paused || !aa.src || aa.ended) return
          try { if (navigator.audioSession) navigator.audioSession.type = 'playback' } catch {}
          const p = aa.play()
          if (p && typeof p.catch === 'function') p.catch(() => {})
        }, 350)
      } else {
        setIsPlaying(false)
      }
      if ('mediaSession' in navigator) {
        try { navigator.mediaSession.playbackState = wantPlayingRef.current ? 'playing' : 'paused' } catch {}
      }
    }
    const onWaiting = () => setIsBuffering(true)
    const onCanPlay = () => setIsBuffering(false)
    const onPlayingEv = () => { setIsBuffering(false); clearStartTimeout() }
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
          // retry same source without forcing load() (mobile Safari can throw AbortError)
          const p = a2.play()
          if (p && typeof p.catch === 'function') p.catch(() => {
            try { a2.load() } catch {}
            const p2 = a2.play()
            if (p2 && typeof p2.catch === 'function') p2.catch(() => {})
          })
        }, 700)
        return
      }

      clearStartTimeout()
      setIsBuffering(false)
      setIsPlaying(false)
      wantPlayingRef.current = false
      showToast('Трек не удалось запустить. Нажмите Play ещё раз (проверьте интернет/вход).', 'error')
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
    a.addEventListener('stalled', onWaiting)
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
      a.removeEventListener('stalled', onWaiting)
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

    const resumeIfNeeded = () => {
      const a = audioRef.current
      if (!a || !wantPlayingRef.current) return
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback' } catch {}
      if (fxModeRef.current !== 'off' && fxRef.current?.ctx?.state === 'suspended') {
        try { fxRef.current.resume?.() } catch {}
      }
      if (a.paused && a.src && !a.ended) {
        const p = a.play()
        if (p && typeof p.catch === 'function') p.catch(() => {})
      }
    }

    const onVis = () => {
      if (document.visibilityState === 'hidden') { persistState(); return }
      if (document.visibilityState === 'visible') resumeIfNeeded()
    }
    const onPageShow = () => resumeIfNeeded()
    const onFocus = () => resumeIfNeeded()
    const onBeforeUnload = () => persistState()

    window.addEventListener('beforeunload', onBeforeUnload)
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      clearInterval(id)
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener('focus', onFocus)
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

