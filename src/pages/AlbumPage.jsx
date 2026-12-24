import React, { useEffect, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import { Play, Disc3 } from 'lucide-react'
import { ym, normalizeTrack, normalizeAlbum } from '../api.js'
import TrackList from '../components/TrackList.jsx'
import { usePlayer } from '../store.jsx'

export default function AlbumPage() {
  const { id } = useParams()
  const [album, setAlbum] = useState(null)
  const [tracks, setTracks] = useState([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState(null)
  const { playList } = usePlayer()

  useEffect(() => {
    let dead = false
    setLoading(true); setErr(null)
    ym.get(`/albums/${id}/with-tracks`).then(data => {
      if (dead) return
      const a = data?.result
      setAlbum(normalizeAlbum(a))
      const vols = a?.volumes || []
      const flat = vols.flat()
      setTracks(flat.map(normalizeTrack).filter(Boolean))
    }).catch(e => { if (!dead) setErr(e) })
      .finally(() => { if (!dead) setLoading(false) })
    return () => { dead = true }
  }, [id])

  if (loading) return <div className="spinner" />
  if (err) return <div className="empty"><h3>Ошибка</h3><p>{err.message}</p></div>
  if (!album) return <div className="empty"><h3>Альбом не найден</h3></div>

  return (
    <div>
      <div className="hero">
        <div className="hero-cover">
          {album.cover ? <img src={album.cover} alt={album.title} /> : <div className="ph-fallback"><Disc3 size={72}/></div>}
        </div>
        <div className="hero-info">
          <div className="hero-type">Альбом</div>
          <h1>{album.title}</h1>
          <div className="hero-meta">
            {album.artists?.[0]?.id ? <Link to={`/artist/${album.artists[0].id}`} style={{color:'var(--accent)'}}>{album.artistText}</Link> : album.artistText}
            {album.year ? ` · ${album.year}` : ''}{tracks.length ? ` · ${tracks.length} треков` : ''}
          </div>
          <div className="hero-actions">
            <button className="btn btn-primary" onClick={() => tracks.length && playList(tracks, 0)} disabled={!tracks.length}>
              <Play size={18} fill="currentColor" /> Слушать
            </button>
          </div>
        </div>
      </div>
      <TrackList tracks={tracks} queue={tracks} />
    </div>
  )
}
