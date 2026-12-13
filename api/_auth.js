/**
 * 서버 함수의 문지기 — **로그인했고 관리자가 승인한 사람만** 들여보낸다.
 *
 * 이름이 `_`로 시작하므로 Vercel이 주소(엔드포인트)로 만들지 않는다. 다른 함수가 import해 쓴다.
 *
 * 왜 필요한가 (2026-12 점검):
 *   Gemini를 부르는 함수 6개가 누가 부르는지 보지 않았다. 배포 주소는 공개돼 있으므로
 *   **인터넷의 누구나** `curl -X POST …/api/polish-note` 한 줄로 우리 Gemini 키를 써서
 *   요금을 낼 수 있었다. 자료는 새지 않지만(이 함수들은 DB를 읽지 않는다) 돈이 샌다.
 *
 * 어떻게 확인하나:
 *   1. 브라우저가 붙여 보낸 `Authorization: Bearer <로그인 토큰>`을 Supabase에 물어
 *      진짜 로그인한 사람인지 본다 (`/auth/v1/user`). 토큰은 위조할 수 없다.
 *   2. 그 사람의 `profiles.role`이 viewer·sales·admin 중 하나인지 본다 —
 *      `pending`(승인 대기)은 화면처럼 여기서도 막는다.
 *      역할은 **그 사람의 토큰으로** 읽는다(자기 행은 RLS가 열어 준다). 서비스 롤 키가 필요 없다.
 *
 * 실패하면 401/403을 돌려주고 끝난다. 이 함수가 통과시키지 않으면 Gemini를 부르지 않는다.
 */

const SUPA_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY

/** 승인된 역할. `pending`은 여기에 없다 — 화면(App.jsx)과 DB(can_read)와 같은 목록이다. */
export const APPROVED_ROLES = ['viewer', 'sales', 'admin']

/**
 * @returns {Promise<{ user: object, role: string } | null>} 통과하면 사용자, 아니면 null(이미 응답을 보냈다)
 */
export async function requireApprovedUser(req, res) {
    const header = req.headers?.authorization || req.headers?.Authorization || ''
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''

    if (!token) {
        res.status(401).json({ error: 'LOGIN_REQUIRED', message: '로그인이 필요합니다.' })
        return null
    }
    if (!SUPA_URL || !ANON_KEY) {
        // 설정이 없으면 열어 주지 않는다 — 조용히 통과시키는 것이 가장 위험하다.
        console.error('[auth] SUPABASE_URL / ANON_KEY 환경변수가 없습니다.')
        res.status(500).json({ error: 'AUTH_NOT_CONFIGURED', message: '서버 설정이 빠졌습니다. 관리자에게 알려 주세요.' })
        return null
    }

    try {
        const headers = { apikey: ANON_KEY, Authorization: `Bearer ${token}` }

        const u = await fetch(`${SUPA_URL}/auth/v1/user`, { headers })
        if (!u.ok) {
            res.status(401).json({ error: 'LOGIN_EXPIRED', message: '로그인이 만료되었습니다. 다시 로그인해 주세요.' })
            return null
        }
        const user = await u.json()
        if (!user?.id) {
            res.status(401).json({ error: 'LOGIN_REQUIRED', message: '로그인이 필요합니다.' })
            return null
        }

        const p = await fetch(
            `${SUPA_URL}/rest/v1/profiles?select=role&id=eq.${encodeURIComponent(user.id)}&limit=1`,
            { headers }
        )
        const rows = p.ok ? await p.json() : []
        const role = Array.isArray(rows) && rows[0]?.role ? String(rows[0].role) : null

        if (!APPROVED_ROLES.includes(role)) {
            res.status(403).json({ error: 'NOT_APPROVED', message: '관리자 승인 후에 쓸 수 있습니다.' })
            return null
        }
        return { user, role }
    } catch (e) {
        console.error('[auth] 확인 실패:', e.message)
        res.status(503).json({ error: 'AUTH_CHECK_FAILED', message: '로그인 확인에 실패했습니다. 잠시 후 다시 시도해 주세요.' })
        return null
    }
}

/**
 * CORS — 같은 주소에서만 부르므로 바깥 사이트에 열어 줄 이유가 없다.
 * 예전에는 전부 `Access-Control-Allow-Origin: *`였다(남의 사이트가 방문자 브라우저로 이 함수를 부를 수 있었다).
 * 같은 출처 요청은 CORS 헤더가 없어도 된다. 개발 서버·앱(Capacitor)은 아래 목록으로 연다.
 */
const ALLOWED_ORIGINS = [
    'http://localhost:5173',
    'capacitor://localhost',
    'https://localhost',
]

export function applyCors(req, res) {
    const origin = req.headers?.origin
    if (origin && ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Vary', 'Origin')
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    }
}
