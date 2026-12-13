/**
 * 노션 연동 — 앱이 부르는 창구
 *
 *   POST { mode: 'status' }                  연결 상태 · 마지막 결과 (읽기만)
 *   POST { mode: 'preview' }                 무엇을 할지 세기만 한다 (아무것도 안 바꾼다)
 *   POST { mode: 'apply', initial: true }    처음 맞추기 — 관리자만 (설정 화면의 승인 단추)
 *   POST { mode: 'apply' }                   평소 연동 — 앱이 열릴 때 · 활동을 저장한 뒤
 *
 * 로그인 + 승인된 사람만(api/_auth.js). 바꾸는 것은 쓰기 권한(sales·admin)이 있어야 한다.
 * 받는 값은 위의 모드뿐이라 누가 몇 번을 불러도 '양쪽을 맞춘다' 말고는 할 수 있는 일이 없다.
 * 본체는 `_notionSync.js`.
 */
import { requireApprovedUser, applyCors } from './_auth.js'
import { runSync, notionConfigured } from './_notionSync.js'

export const config = { maxDuration: 60 }

const SUPA_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

const readState = async () => {
    const r = await fetch(`${SUPA_URL}/rest/v1/notion_sync_state?select=initialized,last_run_at,last_result,running_until&id=eq.1`, {
        headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` },
    })
    if (!r.ok) return null
    return (await r.json())?.[0] || null
}

const repOf = async (userId) => {
    try {
        const r = await fetch(`${SUPA_URL}/rest/v1/profiles?select=sales_rep&id=eq.${encodeURIComponent(userId)}&limit=1`, {
            headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` },
        })
        return (await r.json())?.[0]?.sales_rep || null
    } catch { return null }
}

export default async function handler(req, res) {
    applyCors(req, res)
    if (req.method === 'OPTIONS') return res.status(200).end()
    if (req.method !== 'POST') return res.status(405).json({ error: 'METHOD', message: 'POST만 받습니다.' })

    const auth = await requireApprovedUser(req, res)
    if (!auth) return

    let body = req.body
    if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = {} } }
    const mode = body?.mode || 'status'
    const initial = Boolean(body?.initial)

    if (mode === 'status') {
        const state = await readState()
        return res.status(200).json({ configured: notionConfigured(), migrated: Boolean(state), ...(state || {}) })
    }

    if (!notionConfigured()) {
        return res.status(200).json({ error: 'NO_TOKEN', message: '노션 연결 키(NOTION_TOKEN)가 Vercel에 없습니다.' })
    }

    if (mode === 'apply') {
        if (!['sales', 'admin'].includes(auth.role)) {
            return res.status(403).json({ error: 'READ_ONLY', message: '읽기 전용 계정은 연동을 돌릴 수 없습니다.' })
        }
        if (initial && auth.role !== 'admin') {
            return res.status(403).json({ error: 'ADMIN_ONLY', message: '처음 맞추기는 관리자만 할 수 있습니다.' })
        }
    } else if (mode !== 'preview') {
        return res.status(400).json({ error: 'MODE', message: '알 수 없는 요청입니다.' })
    }

    try {
        const rep = await repOf(auth.user.id)
        const result = await runSync({ apply: mode === 'apply', initial, rep, budgetMs: 45000 })
        return res.status(200).json(result)
    } catch (e) {
        console.error('[notion-sync]', e)
        return res.status(500).json({ error: 'SYNC_FAILED', message: e.message })
    }
}
