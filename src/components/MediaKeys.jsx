import { useEffect, useRef } from 'react'
import { usePlayer } from '../store.jsx'

export default function MediaKeys() {
  const p = usePlayer()
  const t = p.current
  const { togglePlay, next, prev, seek, setVolume } = p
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
  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    try {
      navigator.mediaSession.setActionHandler('play', () => togglePlay())
      navigator.mediaSession.setActionHandler('pause', () => togglePlay())
      navigator.mediaSession.setActionHandler('previoustrack', () => prev())
      navigator.mediaSession.setActionHandler('nexttrack', () => next())
      navigator.mediaSession.setActionHandler('seekto', (d) => { if (d.seekTime != null) seek(d.seekTime) })
      navigator.mediaSession.setActionHandler('seekbackward', (d) => seek(Math.max(0, progressRef.current - (d.seekOffset || 10))))
      navigator.mediaSession.setActionHandler('seekforward', (d) => seek(Math.min(durationRef.current, progressRef.current + (d.seekOffset || 10))))
    } catch {}
  }, [togglePlay, prev, next, seek])

  useEffect(() => {
    if (!('mediaSession' in navigator) || !t) return
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title || '',
        artist: t.artistText || '',
        album: t.albums?.[0]?.title || 'Моя Музыка',
        artwork: t.coverBig ? [
          { src: t.coverBig, sizes: '400x400', type: 'image/jpeg' },
          { src: t.cover || t.coverBig, sizes: '200x200', type: 'image/jpeg' },
        ] : []
      })
    } catch {}
  }, [t])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    try { navigator.mediaSession.playbackState = p.isPlaying ? 'playing' : (p.current ? 'paused' : 'none') } catch {}
  }, [p.isPlaying, p.current])

  useEffect(() => {
    if (!('mediaSession' in navigator) || !('setPositionState' in navigator.mediaSession)) return
    const dur = Number(p.duration)
    const pos = Number(p.progress)
    if (!isFinite(dur) || dur <= 0 || !isFinite(pos) || pos < 0) return
    try {
      navigator.mediaSession.setPositionState({
        duration: dur,
        playbackRate: 1,
        position: Math.min(dur, pos),
      })
    } catch {}
  }, [p.progress, p.duration, p.isPlaying])

  return null
}
