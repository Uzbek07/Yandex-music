import React, { useEffect, useState } from 'react'
import { Play, Heart } from 'lucide-react'
import { ym, authApi, normalizeTrack } from '../api.js'
import TrackList from '../components/TrackList.jsx'
import { usePlayer, useAuth } from '../store.jsx'

export default function LikedPage() {
  const [tracks, setTracks] = useState([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState(null)
  const { playList } = usePlayer()
  const { account } = useAuth()

  const load = async () => {
    setLoading(true); setErr(null)
    try {
      let uid = account?.uid || window.__YM_UID__
      if (!uid) {
        const st = await ym.get('/account/status').catch(()=>null)
        uid = st?.result?.account?.uid || st?.account?.uid
      }
      if (!uid) {
        const st2 = await authApi.status().catch(()=>null)
        uid = st2?.account?.uid
      }
      if (!uid) throw new Error('Не удалось получить ID аккаунта. Перезайдите в аккаунт.')
      window.__YM_UID__ = uid
      // liked tracks list (ids)
      const liked = await ym.get(`/users/${uid}/likes/tracks`)
      const lib = liked?.result?.library || liked?.result || []
      const rawList = Array.isArray(lib) ? lib : (lib.tracks || [])
      const ids = rawList.map(t => (t && typeof t === 'object') ? (t.id || t.trackId) : t).filter(Boolean).reverse()
      if (!ids.length) { setTracks([]); return }
      // fetch in chunks
      const chunks = []
      for (let i=0;i<ids.length;i+=100) chunks.push(ids.slice(i,i+100))
      const out = []
      for (const ch of chunks) {
        const r = await ym.postForm('/tracks', { 'track-ids': ch.join(',') })
        const list = (r?.result || []).map(normalizeTrack).filter(Boolean)
        out.push(...list)
      }
      // keep original order
      const byId = new Map(out.map(t=>[String(t.id), t]))
      setTracks(ids.map(id => byId.get(String(id))).filter(Boolean))
    } catch (e) { setErr(e) }
    finally { setLoading(false) }
  }

  useEffect(() => { load() }, [account?.uid])

  return (
    <div>
      <div className="hero" style={{minHeight:160}}>
        <div className="hero-cover" style={{background:'linear-gradient(135deg, #ffcc00, #ff5c00)', color:'#111'}}>
          <Heart size={72} fill="currentColor" />
        </div>
        <div className="hero-info">
          <div className="hero-type">Плейлист</div>
          <h1>Мне нравится</h1>
          <div className="hero-meta">{tracks.length ? `${tracks.length} треков` : 'Ваши любимые треки'}</div>
          <div className="hero-actions">
            <button className="btn btn-primary" onClick={() => tracks.length && playList(tracks, 0)} disabled={!tracks.length}>
              <Play size={18} fill="currentColor" /> Слушать
            </button>
          </div>
        </div>
      </div>
      <TrackList tracks={tracks} loading={loading} error={err} onRetry={load} queue={tracks}
        empty={<div className="empty"><h3>Пока пусто</h3><p>Отмечайте треки сердцем — они появятся здесь.</p></div>} />
    </div>
  )
}
