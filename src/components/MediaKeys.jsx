import { useEffect } from 'react'
import { usePlayer } from '../store.jsx'

export default function MediaKeys() {
  const p = usePlayer()
  const t = p.current

  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return
      if (e.code === 'Space') { e.preventDefault(); p.togglePlay() }
      else if (e.key === 'ArrowRight' && e.altKey) p.next()
      else if (e.key === 'ArrowLeft' && e.altKey) p.prev()
      else if (e.key === 'ArrowRight' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); p.seek(Math.min(p.duration, p.progress + 10)) }
      else if (e.key === 'ArrowLeft' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); p.seek(Math.max(0, p.progress - 10)) }
      else if (e.key === 'm' && !e.ctrlKey && !e.metaKey && !e.altKey) p.setVolume(p.volume === 0 ? 0.8 : 0)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [p])

  useEffect(() => {
    if (!('mediaSession' in navigator) || !t) return
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title || '',
        artist: t.artistText || '',
        album: t.albums?.[0]?.title || 'Яндекс Музыка',
        artwork: t.coverBig ? [{ src: t.coverBig, sizes: '400x400', type: 'image/jpeg' }] : []
      })
      navigator.mediaSession.setActionHandler('play', () => p.togglePlay())
      navigator.mediaSession.setActionHandler('pause', () => p.togglePlay())
      navigator.mediaSession.setActionHandler('previoustrack', () => p.prev())
      navigator.mediaSession.setActionHandler('nexttrack', () => p.next())
      navigator.mediaSession.setActionHandler('seekto', (d) => { if (d.seekTime != null) p.seek(d.seekTime) })
    } catch {}
  }, [t, p])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    try { navigator.mediaSession.playbackState = p.isPlaying ? 'playing' : 'paused' } catch {}
  }, [p.isPlaying])

  return null
}
