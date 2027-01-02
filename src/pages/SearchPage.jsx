import React, { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { Link } from 'react-router-dom'
import { ym, normalizeTrack, normalizeArtist, normalizeAlbum, normalizePlaylist } from '../api.js'
import TrackList from '../components/TrackList.jsx'

function useDebounced(value, ms=400) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

export default function SearchPage() {
  const [q, setQ] = useState('')
  const dq = useDebounced(q.trim(), 400)
  const [tracks, setTracks] = useState([])
  const [artists, setArtists] = useState([])
  const [albums, setAlbums] = useState([])
  const [playlists, setPlaylists] = useState([])
  const [best, setBest] = useState(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState(null)

  useEffect(() => {
    if (!dq) { setTracks([]); setArtists([]); setAlbums([]); setPlaylists([]); setBest(null); setErr(null); setLoading(false); return }
    let dead = false
    setLoading(true); setErr(null)
    ym.get('/search', { text: dq, type: 'all', page: 0 }).then(data => {
      if (dead) return
      const r = data?.result || {}
      setBest(r.best || null)
      setTracks((r.tracks?.results || []).map(normalizeTrack).filter(Boolean))
      setArtists((r.artists?.results || []).map(normalizeArtist).filter(Boolean))
      setAlbums((r.albums?.results || []).map(normalizeAlbum).filter(Boolean))
      setPlaylists((r.playlists?.results || []).map(normalizePlaylist).filter(Boolean))
    }).catch(e => { if (!dead) setErr(e) })
      .finally(() => { if (!dead) setLoading(false) })
    return () => { dead = true }
  }, [dq])

  return (
    <div>
      <h1 className="page-title">Поиск</h1>
      <p className="page-sub">Найдите треки, артистов, альбомы и плейлисты в Яндекс Музыке.</p>

      <div className="search-bar" style={{marginBottom: 24, maxWidth: 640}}>
        <Search size={20} />
        <input autoFocus value={q} onChange={e=>setQ(e.target.value)} placeholder="Трек, артист, альбом..." />
      </div>

      {!dq && (
        <div className="empty"><h3>Начните искать</h3><p>Введите название трека, исполнителя или альбома.</p></div>
      )}

      {loading && <div className="spinner" />}
      {err && <div className="empty"><h3>Ошибка</h3><p>{err.message}</p></div>}

      {!loading && dq && (
        <>
          {artists.length > 0 && (
            <div className="section" style={{marginTop:0}}>
              <div className="section-head"><h2>Артисты</h2></div>
              <div className="card-grid">
                {artists.slice(0,6).map(a => (
                  <Link key={a.id} className="artist-card" to={`/artist/${a.id}`}>
                    <div className="photo">
                      {a.coverSmall ? <img src={a.coverSmall} alt="" /> : <div className="ph-fallback">{a.name.charAt(0).toUpperCase()}</div>}
                    </div>
                    <div className="name">{a.name}</div>
                    <div className="meta">{a.genres?.[0] || 'Артист'}</div>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {albums.length > 0 && (
            <div className="section">
              <div className="section-head"><h2>Альбомы</h2></div>
              <div className="card-grid">
                {albums.slice(0,6).map(a => (
                  <Link key={a.id} className="artist-card" to={`/album/${a.id}`}>
                    <div className="photo" style={{borderRadius:16}}>
                      {a.cover ? <img src={a.cover} alt="" /> : <div className="ph-fallback" style={{borderRadius:16}}>{a.title.charAt(0)}</div>}
                    </div>
                    <div className="name">{a.title}</div>
                    <div className="meta">{a.artistText || a.year || ''}</div>
                  </Link>
                ))}
              </div>
            </div>
          )}

          <div className="section">
            <div className="section-head"><h2>Треки</h2></div>
            <TrackList tracks={tracks} queue={tracks} empty={<div className="empty"><p>Треки не найдены.</p></div>} />
          </div>
        </>
      )}
    </div>
  )
}
