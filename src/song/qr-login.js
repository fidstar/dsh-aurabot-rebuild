// 网易云扫码登录：调官方 unikey / client_login 接口，不需要浏览器。
// 面板拿 url 自己画二维码；扫码确认后服务端从 Set-Cookie 取 MUSIC_U，存成 song.neteaseCookie。

import { randomUUID } from 'node:crypto'

const TTL_MS = 180_000
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36'
const UNIKEY = 'https://music.163.com/api/login/qrcode/unikey?type=1'
const CLIENT_LOGIN = 'https://music.163.com/api/login/qrcode/client/login'
const ACCOUNT = 'https://music.163.com/api/nuser/account/get'
const HEADERS = { 'User-Agent': UA, Referer: 'https://music.163.com/', 'Accept-Language': 'zh-CN,zh;q=0.9' }

const cookieValue = (setCookies, name) => {
  for (const line of setCookies || []) {
    const first = String(line).split(';')[0]
    const eq = first.indexOf('=')
    if (eq > 0 && first.slice(0, eq).trim() === name) return first.slice(eq + 1)
  }
  return ''
}

async function verifyAccount(musicU) {
  if (!musicU) return null
  try {
    const r = await fetch(ACCOUNT, { headers: { ...HEADERS, Cookie: `MUSIC_U=${musicU}` } })
    const j = await r.json()
    const p = j?.profile || j?.account || null
    if (!p) return null
    return { nickname: p.nickname || '', userId: p.userId || p.id || '', vip: Number(p.vipType || 0) > 0 }
  } catch (error) {
    return null
  }
}

export function createQrLogin({ log } = {}) {
  const sessions = new Map()
  const note = (level, message) => { try { log?.[level]?.(message) } catch (error) {} }

  function prune() {
    const now = Date.now()
    for (const s of [...sessions.values()]) if (s.endedAt && now - s.endedAt > TTL_MS) sessions.delete(s.id)
  }

  async function start() {
    prune()
    for (const s of [...sessions.values()]) if (s.state === 'starting' || s.state === 'waiting') await cancel(s.id)
    const id = randomUUID().replace(/-/g, '').slice(0, 16)
    const session = { id, state: 'starting', expiresAt: Date.now() + TTL_MS, key: '', url: '', cookie: '', account: null, message: '', checking: null, endedAt: 0 }
    sessions.set(id, session)
    try {
      const r = await fetch(UNIKEY, { headers: HEADERS })
      const j = await r.json()
      if (Number(j?.code) !== 200 || !j?.unikey) throw new Error(j?.message || '生成二维码失败')
      if (sessions.get(id) !== session) return { id, url: '', expiresAt: session.expiresAt, message: '会话已取消' }
      session.key = j.unikey
      session.url = `https://music.163.com/login?codekey=${encodeURIComponent(j.unikey)}`
      session.state = 'waiting'
      note('info', '网易云扫码登录：已出码')
      return { id, url: session.url, expiresAt: session.expiresAt }
    } catch (error) {
      session.state = 'error'
      session.message = String(error?.message || error || '扫码登录准备失败')
      session.endedAt = Date.now()
      note('warn', '网易云扫码登录准备失败：' + session.message)
      return { id, url: '', expiresAt: session.expiresAt, message: session.message }
    }
  }

  function expire(session) {
    session.state = 'expired'
    session.message = '二维码过期了，重新生成一个'
    session.endedAt = Date.now()
  }

  async function check(session) {
    const r = await fetch(`${CLIENT_LOGIN}?type=1&key=${encodeURIComponent(session.key)}`, { headers: HEADERS })
    const setCookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : []
    const j = await r.json().catch(() => null)
    const code = Number(j?.code)
    if (code === 800) { expire(session); return }
    if (code === 802) { session.scanned = true; return }
    if (code !== 803) return
    const musicU = cookieValue(setCookies, 'MUSIC_U')
    if (!musicU) return
    session.cookie = `MUSIC_U=${musicU}`
    session.account = await verifyAccount(musicU)
    session.state = 'done'
    session.endedAt = Date.now()
    note('info', '网易云扫码登录成功')
  }

  async function poll(id) {
    const session = sessions.get(String(id || ''))
    if (!session) return { state: 'expired', message: '会话已经结束了，重新生成一个' }
    if (session.state === 'done') return { state: 'done', cookie: session.cookie, account: session.account, message: '' }
    if (session.state === 'error') return { state: 'error', message: session.message }
    if (session.state === 'expired') return { state: 'expired', message: session.message }
    if (Date.now() > session.expiresAt) {
      expire(session)
      return { state: 'expired', message: session.message }
    }
    if (session.state === 'waiting') {
      session.checking ||= check(session).catch(() => {}).finally(() => { session.checking = null })
      await session.checking
      if (session.state === 'done') return { state: 'done', cookie: session.cookie, account: session.account, message: '' }
      if (session.state === 'expired') return { state: 'expired', message: session.message }
    }
    return { state: session.scanned ? 'scanned' : 'waiting', message: session.scanned ? '已扫码，等待手机上确认' : '' }
  }

  async function cancel(id) {
    const session = sessions.get(String(id || ''))
    if (!session) return { ok: true }
    session.state = 'cancelled'
    session.endedAt = Date.now()
    sessions.delete(session.id)
    return { ok: true }
  }

  function dispose() {
    sessions.clear()
  }

  return { start, poll, cancel, dispose }
}
