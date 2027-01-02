import { useEffect, useRef } from 'react'
import { usePlayer } from '../store.jsx'
import { coverUrl } from '../api.js'

// На iPhone кнопки ±10 секунд занимают место «Назад»/«Вперёд» (экран блокировки, CarPlay).
const IS_APPLE_MOBILE = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

// Каждую кнопку назначаем отдельно: неподдерживаемая не должна отключать остальные.
function setAction(name, handler) {
  try { navigator.mediaSession.setActionHandler(name, handler) } catch {}
}

export default function MediaKeys() {
  const p = usePlayer()
  const t = p.current
  const { togglePlay, next, prev, seek, setVolume, audioRef } = p
  const progressRef = useRef(0)
  const durationRef = useRef(0)
  const volumeRef = useRef(0.9)
  progressRef.current = p.progress || 0
  durationRef.current = p.duration || 0
  volumeRef.current = p.volume

  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return
      if (e.code === 'Space') { e.preventDefault(); togglePlay() }
      else if (e.key === 'ArrowRight' && e.altKey) next()
      else if (e.key === 'ArrowLeft' && e.altKey) prev()
      else if (e.key === 'ArrowRight' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); seek(Math.min(durationRef.current, progressRef.current + 10)) }
      else if (e.key === 'ArrowLeft' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); seek(Math.max(0, progressRef.current - 10)) }
      else if (e.key === 'm' && !e.ctrlKey && !e.metaKey && !e.altKey) setVolume(volumeRef.current === 0 ? 0.8 : 0)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [togglePlay, next, prev, seek, setVolume])

  // Media Session handlers are registered with stable callbacks (important for iOS background audio).
  // Машина шлёт отдельные команды «играть» и «пауза» (например, «играть» при подключении),
  // поэтому повторная команда не должна переключать состояние в обратное.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    const play = () => { if (audioRef.current?.paused) togglePlay() }
    const pause = () => { if (audioRef.current && !audioRef.current.paused) togglePlay() }
    setAction('play', play)
    setAction('pause', pause)
    setAction('stop', pause)
    setAction('previoustrack', () => prev())
    setAction('nexttrack', () => next())
    setAction('seekto', (d) => { if (d.seekTime != null) seek(d.seekTime) })
    if (!IS_APPLE_MOBILE) {
      setAction('seekbackward', (d) => seek(Math.max(0, progressRef.current - (d.seekOffset || 10))))
      setAction('seekforward', (d) => seek(Math.min(durationRef.current, progressRef.current + (d.seekOffset || 10))))
    }
  }, [togglePlay, prev, next, seek, audioRef])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    try {
      const uri = t?.coverUri
      navigator.mediaSession.metadata = t ? new MediaMetadata({
        title: t.title || '',
        artist: t.artistText || '',
        album: t.albums?.[0]?.title || 'Моя Музыка',
        artwork: uri
          ? [200, 400, 1000].map(n => ({ src: coverUrl(uri, n), sizes: `${n}x${n}`, type: 'image/jpeg' }))
          : [{ src: '/brand/icon-512.png', sizes: '512x512', type: 'image/png' }],
      }) : null
    } catch {}
  }, [t])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    try { navigator.mediaSession.playbackState = p.isPlaying ? 'playing' : (p.current ? 'paused' : 'none') } catch {}
  }, [p.isPlaying, p.current])

  // Между обновлениями система сама двигает шкалу, поэтому шлём позицию только при
  // смене трека, паузе и перемотке, а не несколько раз в секунду.
  const sentRef = useRef({ key: '', pos: 0, at: 0 })
  useEffect(() => {
    if (!('mediaSession' in navigator) || !('setPositionState' in navigator.mediaSession)) return
    const dur = Number(p.duration)
    const pos = Number(p.progress)
    if (!isFinite(dur) || dur <= 0 || !isFinite(pos) || pos < 0) return
    const now = Date.now()
    const sent = sentRef.current
    const key = `${t?.id}|${dur}|${p.isPlaying}|${p.isBuffering}`
    const expected = sent.pos + (p.isPlaying && !p.isBuffering ? (now - sent.at) / 1000 : 0)
    if (key === sent.key && Math.abs(expected - pos) < 1.5) return
    sentRef.current = { key, pos, at: now }
    try {
      navigator.mediaSession.setPositionState({
        duration: dur,
        playbackRate: 1,
        position: Math.min(dur, pos),
      })
    } catch {}
  }, [t?.id, p.progress, p.duration, p.isPlaying, p.isBuffering])

  return null
}
