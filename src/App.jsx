import React, { useEffect, useState } from 'react'
import { NavLink, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom'
import { Home, Search, Heart, UserRound, LogOut, Radio, ListMusic } from 'lucide-react'
import { AuthProvider, PlayerProvider, ToastProvider, useAuth } from './store.jsx'
import PlayerBar from './components/PlayerBar.jsx'
import MediaKeys from './components/MediaKeys.jsx'
import HomePage from './pages/HomePage.jsx'
import SearchPage from './pages/SearchPage.jsx'
import LikedPage from './pages/LikedPage.jsx'
import PlaylistPage from './pages/PlaylistPage.jsx'
import ArtistPage from './pages/ArtistPage.jsx'
import AlbumPage from './pages/AlbumPage.jsx'
import ProfilePage from './pages/ProfilePage.jsx'
import LoginPage from './pages/LoginPage.jsx'
import DiagPage from './pages/DiagPage.jsx'
import WavePage from './pages/WavePage.jsx'

function useTheme() {
  const [mode, setMode] = useState(() => localStorage.getItem('ym-theme-mode') || 'system')
  useEffect(() => {
    const apply = () => {
      const dark = mode === 'dark' || (mode === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light')
      const meta = document.querySelector('meta[name="theme-color"]')
      if (meta) meta.setAttribute('content', dark ? '#0b1220' : '#f8fafc')
    }
    apply()
    localStorage.setItem('ym-theme-mode', mode)
    const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
    const onChange = () => { if (mode === 'system') apply() }
    mq?.addEventListener?.('change', onChange)
    return () => mq?.removeEventListener?.('change', onChange)
  }, [mode])
  return { mode, setMode }
}

function Sidebar() {
  const { account, logout } = useAuth()
  const nav = useNavigate()
  const name = account?.displayName || account?.firstName || account?.login || 'Пользователь'
  const sub = account?.login ? `@${account.login}` : 'Яндекс Музыка'
  const initial = (name || 'U').trim().charAt(0).toUpperCase()
  const onLogout = async () => { await logout(); nav('/login') }
  return (
    <aside className="sidebar">
      <div className="brand">
        <div style={{width:38,height:38,borderRadius:10,background:'linear-gradient(135deg,#ffcc00,#ff5c00)',display:'grid',placeItems:'center',color:'#111',fontWeight:900,fontSize:18}}>Я</div>
        <span>Моя Музыка</span>
      </div>
      <nav className="nav">
        <NavLink to="/" end className={({isActive}) => `nav-item ${isActive?'is-active':''}`}>
          <Home size={22} /> <span>Главная</span>
        </NavLink>
        <NavLink to="/wave" className={({isActive}) => `nav-item ${isActive?'is-active':''}`}>
          <Radio size={22} /> <span>Моя волна</span>
        </NavLink>
        <NavLink to="/search" className={({isActive}) => `nav-item ${isActive?'is-active':''}`}>
          <Search size={22} /> <span>Поиск</span>
        </NavLink>
        <NavLink to="/liked" className={({isActive}) => `nav-item ${isActive?'is-active':''}`}>
          <Heart size={22} /> <span>Мне нравится</span>
        </NavLink>
        <NavLink to="/profile" className={({isActive}) => `nav-item ${isActive?'is-active':''}`}>
          <UserRound size={22} /> <span>Профиль</span>
        </NavLink>
      </nav>
      <div className="sidebar-foot">
        <div className="sidebar-user">
          <div className="avatar">{initial}</div>
          <div className="meta" style={{minWidth:0}}>
            <div className="uname">{name}</div>
            <div className="usub">{sub}</div>
          </div>
        </div>
        <button className="nav-item" onClick={onLogout} style={{width:'100%', marginTop:6}}>
          <LogOut size={20} /> <span className="logout-label">Выйти</span>
        </button>
      </div>
    </aside>
  )
}

function Shell({ theme }) {
  return (
    <div className="app">
      <MediaKeys />
      <Sidebar />
      <main className="main">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/wave" element={<WavePage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/liked" element={<LikedPage />} />
          <Route path="/playlist/:uid/:kind" element={<PlaylistPage />} />
          <Route path="/album/:id" element={<AlbumPage />} />
          <Route path="/artist/:id" element={<ArtistPage />} />
          <Route path="/profile" element={<ProfilePage theme={theme} />} />
          <Route path="/diag" element={<DiagPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <PlayerBar />
    </div>
  )
}

function AuthedApp() {
  const { status } = useAuth()
  const theme = useTheme()
  const loc = useLocation()

  if (status === 'loading') {
    return <div className="login-screen"><div className="spinner" /></div>
  }
  if (status === 'offline') {
    return <div className="login-screen"><div style={{ textAlign: 'center' }}>
      <div className="spinner" />
      <p style={{ marginTop: 16, color: 'var(--muted)' }}>Нет связи с сервером. Пробую подключиться снова…</p>
    </div></div>
  }
  if (status !== 'authed') {
    return <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  }
  if (loc.pathname === '/login') return <Navigate to="/" replace />
  return <Shell theme={theme} />
}

export default function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <PlayerProvider>
          <AuthedApp />
        </PlayerProvider>
      </AuthProvider>
    </ToastProvider>
  )
}
