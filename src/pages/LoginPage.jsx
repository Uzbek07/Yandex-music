import React, { useEffect, useState } from 'react'
import { LogIn, LoaderCircle, KeyRound, ExternalLink, CheckCircle2 } from 'lucide-react'
import { useAuth } from '../store.jsx'
import { authApi } from '../api.js'

export default function LoginPage() {
  const { refresh } = useAuth()
  const [mode, setMode] = useState('device') // device | token
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  // device flow
  const [code, setCode] = useState(null)
  const [verifyUrl, setVerifyUrl] = useState('https://ya.ru/device')
  const [phase, setPhase] = useState('idle') // idle|starting|waiting|ok|expired

  // token
  const [token, setToken] = useState('')

  const startDevice = async () => {
    setErr(''); setPhase('starting')
    try {
      const r = await authApi.start()
      setCode(r.user_code); setVerifyUrl(r.verification_url || 'https://ya.ru/device')
      setPhase('waiting')
      window.open(r.verification_url || 'https://ya.ru/device', '_blank', 'noopener')
    } catch (e) {
      setErr(e?.message || 'Не удалось начать вход')
      setPhase('idle')
    }
  }

  useEffect(() => {
    if (phase !== 'waiting') return
    let dead = false
    const tick = async () => {
      try {
        const r = await authApi.poll()
        if (dead) return
        if (r?.ok) { setPhase('ok'); await refresh(); window.location.href = '/' }
      } catch (e) {
        if (dead) return
        if (e?.status === 400) { setPhase('expired'); setErr('Код истёк или вход отклонён. Попробуйте снова.') }
      }
    }
    tick()
    const id = setInterval(tick, 5000)
    return () => { dead = true; clearInterval(id) }
  }, [phase, refresh])

  const submitToken = async (e) => {
    e.preventDefault()
    if (!token.trim()) return
    setBusy(true); setErr('')
    try {
      await authApi.token(token.trim())
      await refresh()
      window.location.href = '/'
    } catch (e) {
      setErr(e?.status === 401 ? 'Токен не подошёл. Проверьте и попробуйте снова.' : (e?.message || 'Не удалось войти'))
    } finally { setBusy(false) }
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="logo" style={{width:84,height:84,borderRadius:22,margin:'0 auto 20px',display:'grid',placeItems:'center',background:'linear-gradient(135deg,#ffcc00,#ff5c00)',color:'#111',fontWeight:900,fontSize:42}}>Я</div>
        <h1>Моя Музыка</h1>
        <p className="lead">
          Десктоп-плеер для вашей Яндекс Музыки. Войдите в свой аккаунт — и слушайте.
        </p>

        {mode === 'device' ? (
          <div className="login-form">
            {phase === 'waiting' ? (
              <div style={{textAlign:'center', padding:'10px 0'}}>
                <LoaderCircle size={28} className="spin" style={{margin:'0 auto 12px', display:'block', color:'var(--accent)'}} />
                <div style={{fontWeight:700, marginBottom:6}}>Подтвердите вход в Яндексе</div>
                <div style={{color:'var(--muted)', fontSize:13, lineHeight:1.6}}>
                  Откройте страницу и введите код:
                </div>
                <div style={{fontSize:28, fontWeight:800, letterSpacing:'0.12em', margin:'14px 0', color:'var(--text)'}}>{code}</div>
                <a className="btn btn-primary btn-wide" href={verifyUrl} target="_blank" rel="noreferrer">
                  <ExternalLink size={18} /> Открыть {verifyUrl.replace('https://','')}
                </a>
                <div style={{marginTop:12}}>
                  <button className="btn btn-ghost" onClick={()=>{setPhase('idle'); setCode(null)}}>Отмена</button>
                </div>
              </div>
            ) : phase === 'ok' ? (
              <div style={{textAlign:'center', padding:'16px 0', color:'var(--success)'}}>
                <CheckCircle2 size={32} style={{margin:'0 auto 8px', display:'block'}} />
                <div style={{fontWeight:700}}>Готово!</div>
              </div>
            ) : (
              <>
                <p style={{color:'var(--text-2)', fontSize:14, lineHeight:1.6, marginBottom:6}}>
                  Безопасный вход через Яндекс (OAuth). Мы получим доступ только к вашей музыке.
                </p>
                {err && <div className="login-error">{err}</div>}
                <button className="btn btn-primary btn-wide" onClick={startDevice} disabled={phase==='starting'}>
                  {phase==='starting' ? <LoaderCircle size={18} className="spin" /> : <LogIn size={18} />}
                  Войти через Яндекс
                </button>
              </>
            )}
          </div>
        ) : (
          <form className="login-form" onSubmit={submitToken}>
            <p style={{color:'var(--text-2)', fontSize:13, lineHeight:1.6, marginBottom:4}}>
              Вставьте OAuth-токен Яндекс Музыки. Токен хранится только локально на этом компьютере.
            </p>
            <label>Токен</label>
            <input value={token} onChange={e=>setToken(e.target.value)} placeholder="y0_AgAAA..." autoComplete="off" />
            {err && <div className="login-error">{err}</div>}
            <button className="btn btn-primary btn-wide" type="submit" disabled={busy || !token.trim()}>
              {busy ? <LoaderCircle size={18} className="spin" /> : <KeyRound size={18} />}
              Войти по токену
            </button>
          </form>
        )}

        <div className="login-divider">или</div>
        {mode === 'device' ? (
          <button className="btn btn-ghost btn-wide" onClick={()=>{setMode('token'); setErr('')}}>
            <KeyRound size={18} /> Ввести токен вручную
          </button>
        ) : (
          <button className="btn btn-ghost btn-wide" onClick={()=>{setMode('device'); setErr('')}}>
            <LogIn size={18} /> Войти через Яндекс
          </button>
        )}

        <div className="login-note">
          Это независимое приложение, не связанное с Carrozzeria. Музыка — из вашего аккаунта Яндекс Музыки.
        </div>
      </div>
    </div>
  )
}
