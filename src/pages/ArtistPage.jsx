import React, { useEffect, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import { Play, Pause } from 'lucide-react'
import { ym, normalizeTrack, normalizeArtist, normalizeAlbum } from '../api.js'
import TrackList from '../components/TrackList.jsx'
import { usePlayer } from '../store.jsx'

export default function ArtistPage() {
  const { id } = useParams()
  const [artist, setArtist] = useState(null)
  const [tracks, setTracks] = useState([])
  const [albums, setAlbums] = useState([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState(null)
  const { playList, current, isPlaying, togglePlay } = usePlayer()

  useEffect(() => {
    let dead = false
    setLoading(true); setErr(null)
    Promise.all([
      ym.get(`/artists/${id}/brief-info`),
      ym.get(`/artists/${id}/tracks`, { 'page-size': 30 }).catch(()=>null),
      ym.get(`/artists/${id}/direct-albums`, { 'page-size': 12 }).catch(()=>null),
    ]).then(([brief, tr, al]) => {
      if (dead) return
      const a = brief?.result?.artist || brief?.result
      setArtist(normalizeArtist(a))
      const pop = brief?.result?.popularTracks || tr?.result?.tracks || []
      setTracks(pop.map(normalizeTrack).filter(Boolean))
      const alb = brief?.result?.albums || al?.result?.albums || []
      setAlbums(alb.map(normalizeAlbum).filter(Boolean))
    }).catch(e => { if (!dead) setErr(e) })
      .finally(() => { if (!dead) setLoading(false) })
    return () => { dead = true }
  }, [id])

  if (loading) return <div className="spinner" />
  if (err) return <div className="empty"><h3>Ошибка</h3><p>{err.message}</p></div>
  if (!artist) return <div className="empty"><h3>Артист не найден</h3></div>

  const inContext = current && tracks.some(t => String(t.id) === String(current.id))
  const onPlay = () => { if (inContext) { togglePlay(); return } if (tracks.length) playList(tracks, 0) }

  return (
    <div>
      <div className="hero">
        <div className="hero-cover round">
          {artist.cover ? <img src={artist.cover} alt={artist.name} /> : <div className="ph-fallback">{artist.name.charAt(0).toUpperCase()}</div>}
        </div>
        <div className="hero-info">
          <div className="hero-type">Исполнитель</div>
          <h1>{artist.name}</h1>
          <div className="hero-meta">{artist.genres?.[0] || ''}{tracks.length ? ` · ${tracks.length} популярных треков` : ''}</div>
          <div className="hero-actions">
            <button className="btn btn-primary" onClick={onPlay} disabled={!tracks.length}>
              {inContext && isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
              {inContext && isPlaying ? 'Пауза' : 'Слушать'}
            </button>
          </div>
        </div>
      </div>

      {tracks.length > 0 && (
        <div className="section">
          <div className="section-head"><h2>Популярные треки</h2></div>
          <TrackList tracks={tracks} queue={tracks} />
        </div>
      )}

      {albums.length > 0 && (
        <div className="section">
          <div className="section-head"><h2>Альбомы</h2></div>
          <div className="card-grid">
            {albums.map(a => (
              <Link key={a.id} className="artist-card" to={`/album/${a.id}`}>
                <div className="photo" style={{borderRadius:16}}>
                  {a.cover ? <img src={a.cover} alt="" /> : <div className="ph-fallback" style={{borderRadius:16}}>{a.title.charAt(0)}</div>}
                </div>
                <div className="name">{a.title}</div>
                <div className="meta">{a.year || a.genre || ''}</div>
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
