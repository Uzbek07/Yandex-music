import React, { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { authApi, ym, normalizeTrack, audioSrc } from './api'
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

// Перемешивание массива (Fisher-Yates) для того, чтобы порядок треков был каждый раз случайным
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
  const [fxMode, setFxModeState] = useState(() => {
    const v = localStorage.getItem('ym-fx')
    return FX_MODES.some(m => m.id === v) ? v : 'hall'
  })
  const fxModeRef = useRef(fxMode); fxModeRef.current = fxMode
  const volumeRef = useRef(0.9)
  const [current, setCurrent] = useState(null)
  const [queue, setQueue] = useState([])
  const [index, setIndex] = useState(-1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(() => {
    const v = parseFloat(localStorage.getItem('ym-volume')); return isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.9
  })
  const [shuffle, setShuffle] = useState(false)
  const [repeat, setRepeat] = useState(false)
  const [likedIds, setLikedIds] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('ym-liked-ids')||'[]')) } catch { return new Set() }
  })
  const queueRef = useRef(queue); queueRef.current = queue
  const indexRef = useRef(index); indexRef.current = index
  const shuffleRef = useRef(shuffle); shuffleRef.current = shuffle
  const repeatRef = useRef(repeat); repeatRef.current = repeat
  const currentRef = useRef(current); currentRef.current = current
  volumeRef.current = volume

  // Граф эффектов создаётся лениво, в первом действии пользователя (иначе браузер блокирует AudioContext).
  const ensureFx = useCallback(() => {
    const a = audioRef.current
    if (!a) return null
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

  const setFxMode = useCallback((mode) => {
    const v = FX_MODES.some(m => m.id === mode) ? mode : 'off'
    setFxModeState(v); fxModeRef.current = v
    try { localStorage.setItem('ym-fx', v) } catch {}
    const fx = ensureFx()
    if (fx) { fx.setMode(v); fx.resume(); audioRef.current.volume = 1 }
  }, [ensureFx])

  useEffect(() => {
    const a = new Audio()
    a.preload = 'metadata'
    a.volume = volume
    audioRef.current = a
    const onTime = () => setProgress(a.currentTime || 0)
    const onDur = () => setDuration(a.duration || 0)
    const onPlay = () => setIsPlaying(true)
    const onPause = () => setIsPlaying(false)
    const onEnd = () => {
      if (repeatRef.current) { a.currentTime = 0; a.play().catch(()=>{}); return }
      const q = queueRef.current; const i = indexRef.current
      if (!q.length) { setIsPlaying(false); return }
      // Выбираем следующий неигранный трек из истории/очереди
      let next = i + 1
      if (shuffleRef.current && q.length > 1) {
        let n = i; let guard=0; while(n===i && guard++<20) n = Math.floor(Math.random()*q.length); next = n
      }
      if (next < q.length) playIndex(next, q)
      else {
        // Если очередь закончилась — перемешиваем плейлист заново и играем с начала, исключив текущий трек
        const reshuffled = shuffleArray(q)
        playList(reshuffled, 0)
      }
    }
    a.addEventListener('timeupdate', onTime)
    a.addEventListener('loadedmetadata', onDur)
    a.addEventListener('durationchange', onDur)
    a.addEventListener('play', onPlay)
    a.addEventListener('pause', onPause)
    a.addEventListener('ended', onEnd)
    return () => { a.pause(); a.src=''; a.removeEventListener('timeupdate', onTime); a.removeEventListener('loadedmetadata', onDur); a.removeEventListener('durationchange', onDur); a.removeEventListener('play', onPlay); a.removeEventListener('pause', onPause); a.removeEventListener('ended', onEnd) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (audioRef.current) {
      if (fxRef.current) { fxRef.current.setVolume(volume); audioRef.current.volume = 1 }
      else audioRef.current.volume = volume
    }
    localStorage.setItem('ym-volume', String(volume))
  }, [volume])
  const persistLiked = (set) => { try { localStorage.setItem('ym-liked-ids', JSON.stringify([...set])) } catch {} }

  const playIndex = useCallback((i, qOverride) => {
    const q = qOverride || queueRef.current
    const t = q[i]
    if (!t) return
    const a = audioRef.current
    if (!a) return
    setIndex(i); indexRef.current = i
    setCurrent(t); currentRef.current = t
    setProgress(0); setDuration(Number(t.duration) || 0)
    const fx = ensureFx()
    if (fx) fx.resume()
    a.src = audioSrc(t.id)
    const p = a.play()
    if (p && typeof p.catch === 'function') p.catch((err) => console.warn('Audio play failed', err))
    document.title = `${t.title} — ${t.artistText} | Моя Музыка`
  }, [ensureFx])

  const playList = useCallback((list, startIndex=0, doShuffle=false) => {
    let filtered = (list || []).filter(t => t && t.id && t.available !== false)
    if (filtered.length === 0) return
    if (doShuffle) {
      filtered = shuffleArray(filtered)
    }
    setQueue(filtered); queueRef.current = filtered
    const idx = Math.min(Math.max(0, startIndex), filtered.length-1)
    playIndex(idx, filtered)
  }, [playIndex])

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
      const fx = ensureFx()
      if (fx) fx.resume()
      a.play().catch(()=>{})
    } else a.pause()
  }, [ensureFx])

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

  const seek = useCallback((sec) => { const a = audioRef.current; if (!a) return; a.currentTime = sec; setProgress(sec) }, [])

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
    current, queue, index, isPlaying, progress, duration, volume, shuffle, repeat,
    fxMode, setFxMode, FX_MODES,
    likedIds, playTrack, playList, togglePlay, next, prev, seek, setVolume,
    setShuffle: (v) => setShuffle(typeof v==='function'?v(shuffleRef.current):v),
    setRepeat: (v) => setRepeat(typeof v==='function'?v(repeatRef.current):v),
    toggleLike, isLiked, fmtTime, audioRef,
  }), [current, queue, index, isPlaying, progress, duration, volume, shuffle, repeat, fxMode, setFxMode, likedIds, playTrack, playList, togglePlay, next, prev, seek, toggleLike, isLiked])

  return <PlayerCtx.Provider value={value}>{children}</PlayerCtx.Provider>
}
