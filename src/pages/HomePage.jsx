import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Play, Shuffle, Sparkles, ListMusic, Disc3, TrendingUp, Radio } from 'lucide-react'
import { ym, normalizeTrack, normalizePlaylist, normalizeAlbum } from '../api.js'
import TrackList from '../components/TrackList.jsx'
import { usePlayer, useAuth } from '../store.jsx'

function pick(obj, ...keys) { for (const k of keys) { const v = k.split('.').reduce((o,p)=>o?.[p], obj); if (v != null) return v } return undefined }

export default function HomePage() {
  const nav = useNavigate()
  const { playList, setShuffle, waveActive, prefetchWave } = usePlayer()
  const { account } = useAuth()
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState(null)
  const [playlists, setPlaylists] = useState([])
  const [chart, setChart] = useState([])
  const [chartTitle, setChartTitle] = useState('Чарт')
  const [newReleases, setNewReleases] = useState([])
  const [personal, setPersonal] = useState([])

  const load = async () => {
    setLoading(true); setErr(null)
    try {
      const data = await ym.get('/landing3', { blocks: 'personalplaylists,promotions,new-releases,new-playlists,chart' })
      const blocks = data?.result?.blocks || data?.result || []
      const byType = {}
      for (const b of (Array.isArray(blocks) ? blocks : [])) byType[b.type] = b

      // chart
      const chartBlock = byType['chart']
      if (chartBlock) {
        setChartTitle(chartBlock.data?.title || 'Чарт')
        const tracks = (chartBlock.entities || []).map(e => normalizeTrack(e.data?.track || e.track || e.data)).filter(Boolean)
        setChart(tracks.slice(0, 30))
      }

      // personal playlists
      const pp = byType['personalplaylists']
      if (pp) {
        const items = (pp.entities || []).map(e => {
          const d = e.data?.data || e.data || e
          return normalizePlaylist(d)
        }).filter(Boolean)
        setPersonal(items)
      }

      // new releases
      const nr = byType['new-releases']
      if (nr) {
        const items = (nr.entities || nr.data?.newReleases || []).map(e => normalizeAlbum(e.data || e)).filter(Boolean)
        setNewReleases(items.slice(0, 12))
      }

      // new playlists
      const np = byType['new-playlists']
      if (np) {
        const items = (np.entities || []).map(e => normalizePlaylist(e.data || e)).filter(Boolean)
        setPlaylists(items.slice(0, 12))
      }

      // fallback: if nothing came, try chart endpoint
      if (!chartBlock && !pp) {
        const ch = await ym.get('/landing3/chart').catch(()=>null)
        const t = (ch?.result?.chart?.tracks || []).map(x => normalizeTrack(x.track || x)).filter(Boolean)
        if (t.length) { setChart(t.slice(0,30)); setChartTitle(ch?.result?.chart?.title || 'Чарт') }
      }
    } catch (e) { setErr(e) }
    finally { setLoading(false) }
  }

  useEffect(() => { load(); prefetchWave?.().catch(() => {}) }, [prefetchWave])

  const name = account?.firstName || account?.displayName || account?.login || 'друг'

  return (
    <div>
      <div className="home-head">
      <div>
        <h1 className="page-title">Привет, {name} 👋</h1>
        <p className="page-sub">Ваша Яндекс Музыка — в удобном десктоп-плеере.</p>
      </div>

      <div className="home-actions">
        <button className="btn btn-primary" onClick={() => nav('/wave')}>
          <Radio size={18} /> {waveActive ? 'Моя волна играет' : 'Моя волна'}
        </button>
        {chart.length > 0 && (
          <button className="btn btn-ghost" onClick={() => { setShuffle(true); playList(chart, 0, true); }}>
            <Play size={18} fill="currentColor" /> Играть чарт
          </button>
        )}
      </div>
      </div>

      {loading ? <div className="spinner" /> : err ? (
        <div className="empty"><h3>Не удалось загрузить</h3><p>{err.message}</p><button className="btn btn-ghost" style={{marginTop:12}} onClick={load}>Повторить</button></div>
      ) : (
        <>
          {personal.length > 0 && (
            <div className="section">
              <div className="section-head"><h2>Для вас</h2></div>
              <div className="card-grid">
                {personal.map(p => (
                  <button key={`${p.uid}-${p.kind}`} className="artist-card" onClick={() => nav(`/playlist/${p.uid}/${p.kind}`)}>
                    <div className="photo" style={{borderRadius:16}}>
                      {p.cover ? <img src={p.cover} alt="" /> : <div className="ph-fallback" style={{borderRadius:16}}><ListMusic size={40}/></div>}
                    </div>
                    <div className="name">{p.title}</div>
                    <div className="meta">{p.trackCount ? `${p.trackCount} треков` : 'Плейлист'}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {newReleases.length > 0 && (
            <div className="section">
              <div className="section-head"><h2>Новые релизы</h2></div>
              <div className="card-grid">
                {newReleases.map(a => (
                  <button key={a.id} className="artist-card" onClick={() => nav(`/album/${a.id}`)}>
                    <div className="photo" style={{borderRadius:16}}>
                      {a.cover ? <img src={a.cover} alt="" /> : <div className="ph-fallback" style={{borderRadius:16}}><Disc3 size={40}/></div>}
                    </div>
                    <div className="name">{a.title}</div>
                    <div className="meta">{a.artistText || a.year || 'Альбом'}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {playlists.length > 0 && (
            <div className="section">
              <div className="section-head"><h2>Новые плейлисты</h2></div>
              <div className="card-grid">
                {playlists.map(p => (
                  <button key={`${p.uid}-${p.kind}`} className="artist-card" onClick={() => nav(`/playlist/${p.uid}/${p.kind}`)}>
                    <div className="photo" style={{borderRadius:16}}>
                      {p.cover ? <img src={p.cover} alt="" /> : <div className="ph-fallback" style={{borderRadius:16}}><ListMusic size={40}/></div>}
                    </div>
                    <div className="name">{p.title}</div>
                    <div className="meta">{p.owner || (p.trackCount ? `${p.trackCount} треков` : 'Плейлист')}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {chart.length > 0 && (
            <div className="section">
              <div className="section-head">
                <h2><span style={{display:'inline-flex',alignItems:'center',gap:10}}><TrendingUp size={22} color="var(--accent)"/> {chartTitle}</span></h2>
              </div>
              <TrackList tracks={chart} queue={chart} />
            </div>
          )}

          {personal.length===0 && newReleases.length===0 && playlists.length===0 && chart.length===0 && (
            <div className="empty"><h3>Пока пусто</h3><p>Попробуйте найти музыку через поиск.</p></div>
          )}
        </>
      )}
    </div>
  )
}
