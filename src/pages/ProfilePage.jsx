import React from 'react'
import { Sun, Moon, Monitor, LogOut } from 'lucide-react'
import { useAuth, usePlayer } from '../store.jsx'
import { useNavigate } from 'react-router-dom'

export default function ProfilePage({ theme }) {
  const { account, logout } = useAuth()
  const { likedIds } = usePlayer()
  const nav = useNavigate()
  const name = account?.displayName || account?.firstName || account?.login || 'Пользователь'
  const handle = account?.login ? `@${account.login}` : ''
  const initial = (name || 'U').trim().charAt(0).toUpperCase()
  const { mode, setMode } = theme

  const doLogout = async () => { await logout(); nav('/login') }

  return (
    <div>
      <h1 className="page-title">Профиль</h1>
      <p className="page-sub">Аккаунт и настройки.</p>

      <div className="profile-card">
        <div className="profile-head">
          <div className="profile-ava" style={{background:'linear-gradient(135deg,#ffcc00,#ff5c00)', color:'#111'}}>{initial}</div>
          <div>
            <div className="profile-name">{name}</div>
            {handle && <div className="profile-sub">{handle}</div>}
          </div>
        </div>

        <div className="profile-row">
          <div>
            <div className="label">Тема</div>
            <div className="desc">Внешний вид приложения</div>
          </div>
          <div className="theme-switch">
            <button className={mode==='light'?'is-active':''} onClick={()=>setMode('light')}><Sun size={15}/> Светлая</button>
            <button className={mode==='dark'?'is-active':''} onClick={()=>setMode('dark')}><Moon size={15}/> Тёмная</button>
            <button className={mode==='system'?'is-active':''} onClick={()=>setMode('system')}><Monitor size={15}/> Авто</button>
          </div>
        </div>

        <div className="profile-row">
          <div>
            <div className="label">Лайков (локально)</div>
            <div className="desc">Отмечено сердцем в этом приложении</div>
          </div>
          <div style={{fontWeight:700, fontSize:18, color:'var(--accent)'}}>{likedIds.size}</div>
        </div>

        <div className="profile-row">
          <div>
            <div className="label">Аккаунт</div>
            <div className="desc">Яндекс Музыка — {account?.login || 'подключено'}</div>
          </div>
          <button className="btn btn-ghost" onClick={doLogout} style={{color:'var(--danger)'}}>
            <LogOut size={16} /> Выйти
          </button>
        </div>
      </div>

      <div style={{marginTop:28, color:'var(--muted)', fontSize:13, lineHeight:1.7, maxWidth:720}}>
        <p><b>Моя Музыка</b> — независимый десктоп-плеер. Он использует ваш аккаунт Яндекс Музыки и не связан с Carrozzeria.</p>
        <p style={{marginTop:6}}>Токен хранится локально в файле <code>data/session.json</code> внутри папки приложения.</p>
      </div>
    </div>
  )
}
