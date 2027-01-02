import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Play, Pause, ListMusic, Disc3, Radio } from 'lucide-react'
import { ym, normalizeTrack, normalizePlaylist, normalizeAlbum } from '../api.js'
import TrackList from '../components/TrackList.jsx'
import { usePlayer } from '../store.jsx'

// Сверху — играющая (или последняя) песня. Если ничего ещё не включали — «Моя волна».
function NowHero() {
  const nav = useNavigate()
  const { current: t, isPlaying, togglePlay, waveActive, startWave } = usePlayer()
  const [starting, setStarting] = useState(false)
  const onWave = async () => {
    if (waveActive) { nav('/wave'); return }
    if (starting) return
    setStarting(true)
    try { await startWave() } finally { setStarting(false) }
  }
  const waveText = starting ? 'Подбираю песни…' : waveActive ? 'Волна играет' : 'Моя волна'

  if (!t) return (
    <div className="now-hero">
      <div className="now-cover"><Radio size={96} /></div>
      <div className="now-info">
        <h1>Моя волна</h1>
        <div className="now-artist">Музыка под ваш вкус, без остановки</div>
        <div className="now-actions">
          <button className="btn btn-primary" onClick={onWave} disabled={starting}><Play size={18} fill="currentColor" /> {starting ? 'Подбираю песни…' : 'Включить'}</button>
        </div>
      </div>
    </div>
  )
  return (
    <div className="now-hero">
      <div className="now-cover">{t.cover ? <img src={t.coverBig || t.cover} alt="" /> : <ListMusic size={96} />}</div>
      <div className="now-info">
        <div className="now-label">{isPlaying ? 'Сейчас играет' : 'Продолжить слушать'}</div>
        <h1 title={t.title}>{t.title}</h1>
        <div className="now-artist">{t.artistText}</div>
        <div className="now-actions">
          <button className="btn btn-primary" onClick={togglePlay}>
            {isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />} {isPlaying ? 'Пауза' : 'Играть'}
          </button>
          <button className="btn btn-ghost" onClick={onWave} disabled={starting}><Radio size={18} /> {waveText}</button>
        </div>
      </div>
    </div>
  )
}

export default function HomePage() {
  const nav = useNavigate()
  const { playList, setShuffle, prefetchWave } = usePlayer()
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

  return (
    <div>
      <NowHero />

      {loading ? <div className="spinner" /> : err ? (
        <div className="empty"><h3>Не удалось загрузить</h3><p>{err.message}</p><button className="btn btn-ghost" style={{marginTop:12}} onClick={load}>Повторить</button></div>
      ) : (
        <>
          {personal.length > 0 && (
            <div className="section">
              <div className="section-head"><h2>Для вас</h2></div>
              <div className="card-grid is-row">
                {personal.map(p => (
                  <button key={`${p.uid}-${p.kind}`} className="artist-card" onClick={() => nav(`/playlist/${p.uid}/${p.kind}`)}>
                    <div className="photo is-square">
                      {p.cover ? <img src={p.cover} alt="" /> : <div className="ph-fallback"><ListMusic size={40}/></div>}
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
              <div className="card-grid is-row">
                {newReleases.map(a => (
                  <button key={a.id} className="artist-card" onClick={() => nav(`/album/${a.id}`)}>
                    <div className="photo is-square">
                      {a.cover ? <img src={a.cover} alt="" /> : <div className="ph-fallback"><Disc3 size={40}/></div>}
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
              <div className="card-grid is-row">
                {playlists.map(p => (
                  <button key={`${p.uid}-${p.kind}`} className="artist-card" onClick={() => nav(`/playlist/${p.uid}/${p.kind}`)}>
                    <div className="photo is-square">
                      {p.cover ? <img src={p.cover} alt="" /> : <div className="ph-fallback"><ListMusic size={40}/></div>}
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
                <h2>{chartTitle}</h2>
                <button className="btn btn-ghost" onClick={() => { setShuffle(true); playList(chart, 0, true); }}>
                  <Play size={18} fill="currentColor" /> Играть чарт
                </button>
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
