// B 站扫码登录：直接调 B 站官方的扫码接口（generate / poll），不需要装 Chrome / chrome-headless-shell。
//
// 面板拿 url 自己画二维码；主人用手机 B 站 App 扫完确认后，服务端从 poll 的 Set-Cookie 里取票
// （SESSDATA / bili_jct / 三个设备指纹），再用 nav 接口核对登录的是谁。
//
// 全程不打印任何 cookie 值，只打状态和公开的 mid。

import { randomUUID } from 'node:crypto'

const TTL_MS = 180_000
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36'
const GENERATE = 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate'
const POLL = 'https://passport.bilibili.com/x/passport-login/web/qrcode/poll'
const NAV = 'https://api.bilibili.com/x/web-interface/nav'
const HEADERS = { 'User-Agent': UA, Referer: 'https://www.bilibili.com/', 'Accept-Language': 'zh-CN,zh;q=0.9' }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 从 poll 的 Set-Cookie 里取需要的几个票。 */
function credsFromCookies(setCookies) {
  const get = (name) => {
    for (const line of setCookies || []) {
      const first = String(line).split(';')[0]
      const eq = first.indexOf('=')
      if (eq > 0 && first.slice(0, eq).trim() === name) return first.slice(eq + 1)
    }
    return ''
  }
  return {
    sessdata: get('SESSDATA'),
    biliJct: get('bili_jct'),
    buvid3: get('buvid3'),
    buvid4: get('buvid4'),
    dedeUserId: get('DedeUserID'),
  }
}

/** 部分账号的票只在 crossDomain 回跳地址里，补一道。 */
function credsFromUrl(raw) {
  const out = { sessdata: '', biliJct: '', buvid3: '', buvid4: '', dedeUserId: '' }
  try {
    const u = new URL(raw)
    out.dedeUserId = u.searchParams.get('DedeUserID') || ''
    out.sessdata = u.searchParams.get('SESSDATA') || ''
    out.biliJct = u.searchParams.get('bili_jct') || ''
    out.buvid3 = u.searchParams.get('buvid3') || ''
    out.buvid4 = u.searchParams.get('buvid4') || ''
  } catch (error) {}
  return out
}

/** 用拿到的票问一下 nav，确认真的登录了、顺便拿昵称和 mid。 */
async function verifyNav(creds) {
  const cookie = [
    creds.sessdata && `SESSDATA=${creds.sessdata}`,
    creds.biliJct && `bili_jct=${creds.biliJct}`,
    creds.buvid3 && `buvid3=${creds.buvid3}`,
    creds.buvid4 && `buvid4=${creds.buvid4}`,
    creds.dedeUserId && `DedeUserID=${creds.dedeUserId}`,
  ].filter(Boolean).join('; ')
  try {
    const r = await fetch(NAV, { headers: { ...HEADERS, Cookie: cookie } })
    const j = await r.json()
    if (j?.code !== 0 || !j?.data?.isLogin) return null
    return { mid: j.data.mid, uname: j.data.uname }
  } catch (error) {
    return null
  }
}

/**
 * @param {{ log?: any }} [opts]
 */
export function createQrLogin({ log } = {}) {
  const sessions = new Map()
  const note = (level, message) => { try { log?.[level]?.(message) } catch (error) {} }

  function prune() {
    const now = Date.now()
    for (const s of [...sessions.values()]) {
      if (s.endedAt && now - s.endedAt > TTL_MS) sessions.delete(s.id)
    }
  }

  async function start() {
    prune()
    // 同一时刻只留一个会话
    for (const s of [...sessions.values()]) {
      if (s.state === 'starting' || s.state === 'waiting') await cancel(s.id)
    }
    const id = randomUUID().replace(/-/g, '').slice(0, 16)
    const session = { id, state: 'starting', expiresAt: Date.now() + TTL_MS, key: '', url: '', creds: null, account: null, message: '', checking: null, endedAt: 0 }
    sessions.set(id, session)
    try {
      const r = await fetch(GENERATE, { headers: HEADERS })
      const j = await r.json()
      if (j?.code !== 0 || !j?.data?.url || !j?.data?.qrcode_key) throw new Error(j?.message || '生成二维码失败')
      // 出码期间用户可能已经关掉浮层
      if (sessions.get(id) !== session) return { id, url: '', expiresAt: session.expiresAt, message: '会话已取消' }
      session.key = j.data.qrcode_key
      session.url = j.data.url
      session.state = 'waiting'
      note('info', '扫码登录：已出码')
      return { id, url: session.url, expiresAt: session.expiresAt }
    } catch (error) {
      session.state = 'error'
      session.message = String(error?.message || error || '扫码登录准备失败')
      session.endedAt = Date.now()
      note('warn', '扫码登录准备失败：' + session.message)
      return { id, url: '', expiresAt: session.expiresAt, message: session.message }
    }
  }

  const donePayload = (s) => ({ state: 'done', account: s.account, creds: s.creds, message: '' })

  function expire(session) {
    session.state = 'expired'
    session.message = '二维码过期了，重新生成一个'
    session.endedAt = Date.now()
  }

  async function check(session) {
    const r = await fetch(`${POLL}?qrcode_key=${encodeURIComponent(session.key)}`, { headers: HEADERS })
    const setCookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : []
    const j = await r.json().catch(() => null)
    const data = j?.data || {}
    if (j?.code !== 0) throw new Error(j?.message || '扫码状态查询失败')
    if (data.code === 86038) { expire(session); return }
    if (data.code === 86090) { session.scanned = true; return }
    if (data.code !== 0) return
    const creds = credsFromCookies(setCookies)
    const fromUrl = credsFromUrl(data.url || '')
    for (const k of Object.keys(creds)) if (!creds[k] && fromUrl[k]) creds[k] = fromUrl[k]
    if (!creds.sessdata) return
    const nav = await verifyNav(creds)
    if (!nav) return
    session.creds = creds
    session.account = { mid: nav.mid, uname: nav.uname }
    session.state = 'done'
    session.endedAt = Date.now()
    note('info', `扫码登录成功 mid=${nav.mid ?? ''}`)
  }

  async function poll(id) {
    const session = sessions.get(String(id || ''))
    if (!session) return { state: 'expired', message: '会话已经结束了，重新生成一个' }
    if (session.state === 'done') return donePayload(session)
    if (session.state === 'error') return { state: 'error', message: session.message }
    if (session.state === 'expired') return { state: 'expired', message: session.message }
    if (Date.now() > session.expiresAt) {
      expire(session)
      return { state: 'expired', message: session.message }
    }
    if (session.state === 'waiting') {
      session.checking ||= check(session).catch(() => {}).finally(() => { session.checking = null })
      await session.checking
      if (session.state === 'done') return donePayload(session)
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
    await sleep(0)
    return { ok: true }
  }

  function dispose() {
    sessions.clear()
  }

  return { start, poll, cancel, dispose }
}
