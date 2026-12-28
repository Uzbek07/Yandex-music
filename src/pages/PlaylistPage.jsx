import React, { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Play, ListMusic } from 'lucide-react'
import { ym, normalizeTrack, normalizePlaylist } from '../api.js'
import TrackList from '../components/TrackList.jsx'
import { usePlayer } from '../store.jsx'

export default function PlaylistPage() {
  const { uid, kind } = useParams()
  const [pl, setPl] = useState(null)
  const [tracks, setTracks] = useState([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState(null)
  const { playList } = usePlayer()

  useEffect(() => {
    let dead = false
    setLoading(true); setErr(null)
    ym.get(`/users/${uid}/playlists/${kind}`).then(data => {
      if (dead) return
      const p = data?.result
      setPl(normalizePlaylist(p))
      const raw = p?.tracks || []
      // tracks may be {track:{...}} or {id,...} or just ids
      const haveFull = raw.some(x => x.track || x.title)
      if (haveFull) {
        setTracks(raw.map(x => normalizeTrack(x.track || x)).filter(Boolean))
      } else {
        const ids = raw.map(x => x.track?.id || x.id).filter(Boolean)
        if (!ids.length) { setTracks([]); return }
        return ym.post('/tracks', { trackIds: ids.slice(0, 200) }).then(r => {
          if (dead) return
          const list = (r?.result || []).map(normalizeTrack).filter(Boolean)
          const byId = new Map(list.map(t=>[String(t.id),t]))
          setTracks(ids.map(id=>byId.get(String(id))).filter(Boolean))
        })
      }
    }).catch(e => { if (!dead) setErr(e) })
      .finally(() => { if (!dead) setLoading(false) })
    return () => { dead = true }
  }, [uid, kind])

  if (loading) return <div className="spinner" />
  if (err) return <div className="empty"><h3>Ошибка</h3><p>{err.message}</p></div>
  if (!pl) return <div className="empty"><h3>Плейлист не найден</h3></div>

  return (
    <div>
      <div className="hero">
        <div className="hero-cover" style={{background: 'var(--surface-3)'}}>
          {pl.cover ? <img src={pl.cover} alt={pl.title} /> : <ListMusic size={64} color="var(--muted)" />}
        </div>
        <div className="hero-info">
          <div className="hero-type">Плейлист • {pl.owner || 'Яндекс Музыка'}</div>
          <h1>{pl.title}</h1>
          <div className="hero-meta">{tracks.length ? `${tracks.length} треков` : pl.description || 'Плейлист'}</div>
          <div className="hero-actions">
            <button className="btn btn-primary" onClick={() => tracks.length && playList(tracks, 0)} disabled={!tracks.length}>
              <Play size={18} fill="currentColor" /> Слушать
            </button>
          </div>
        </div>
      </div>
      <TrackList tracks={tracks} loading={loading} error={err} queue={tracks}
        empty={<div className="empty"><h3>Плейлист пуст</h3><p>В этом плейлисте пока нет треков.</p></div>} />
    </div>
  )
}
