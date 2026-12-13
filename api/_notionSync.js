/**
 * 노션 '영업 일지' <-> CRM 영업활동 양방향 연동 — 본체
 *
 * 파일 이름이 `_`로 시작해서 주소가 생기지 않는다. 부르는 곳은 셋이다:
 *   - api/notion-sync.js      앱이 열릴 때 · 활동을 저장한 뒤 · 설정 화면의 '지금 맞추기'
 *   - api/daily-digest.js     매일 아침 브리핑 전에 (앱을 안 열어도 하루 한 번은 맞는다)
 *   - api/telegram-webhook.js 봇이 활동을 넣은 직후 (그 활동만 바로 노션으로)
 *
 * ## 무엇이 바뀌었는지 아는 법 — 지문 둘
 * 활동마다 마지막으로 맞췄을 때의 지문을 **양쪽 따로** 둔다(notion_crm_hash / notion_hash).
 * 지금 지문이 그때와 다르면 그쪽에서 고친 것이다. 양쪽 다 고쳤으면 **나중에 고친 쪽이 이긴다.**
 * 노션 본문은 페이지마다 따로 받아야 해서 비싸다 — 노션의 '마지막 수정 시각'이 그때보다
 * 늦은 페이지만 받아 본다.
 *
 * ## 처음 한 번 — 짝 짓기
 * 같은 거래처·같은 날의 기록은 **내용을 건드리지 않고 짝만 잇는다**(사용자 결정, 2026-12-13).
 * 짝이 없는 것만 반대쪽에 새로 만든다. 처음 맞추기는 설정 화면에서 미리보기를 보고 승인해야
 * 돈다(`notion_sync_state.initialized`). 그 전에는 자동 연동이 아무것도 하지 않는다.
 *
 * ## 지우기
 * CRM에서 지우면(휴지통) 노션 페이지도 휴지통으로, 노션에서 지우면 CRM 활동도 휴지통으로 간다.
 * 둘 다 되살릴 수 있다. **한 번에 많이 사라지면 지우지 않는다** — 연결 권한이 빠졌거나 노션이
 * 목록을 덜 돌려준 것일 수 있다(MAX_REMOTE_DELETES).
 */

import { makeClientFinder } from '../src/utils/clientKeys.js'
import { fetchAllPages } from '../src/utils/restPaging.js'
import {
    pageToActivity, activityToProps, activityBody, textToBlocks, blocksToText,
    activityHash, typeToMethod, firstOfMany, isInternalNote,
} from '../src/utils/notionActivity.js'

const SUPA_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

/** 노션 쪽 표 — 'IND 업무 관리' 아래의 영업 일지 · 거래처 */
const ACTIVITY_DB = process.env.NOTION_ACTIVITY_DB || '430b1e94277e811fa588e997cacb63e8'
/** 거래처 표 id는 영업 일지의 '거래처' 관계 설정에서 읽는다 (적어 둔 값은 그게 안 될 때만) */
const CLIENT_DB_FALLBACK = process.env.NOTION_CLIENT_DB || '42db1e94277e81d9a5fde31f7b6d4c71'
const NOTION_VERSION = '2022-06-28'

/** 노션에서 한 번에 이만큼 넘게 사라지면 CRM에서 지우지 않고 알리기만 한다 */
const MAX_REMOTE_DELETES = 10

const DELETED = 'deleted'

export const notionConfigured = () => Boolean(process.env.NOTION_TOKEN)

// ---------------------------------------------------------------------------
// Supabase
// ---------------------------------------------------------------------------

const sb = async (path, { method = 'GET', body, prefer } = {}) => {
    const res = await fetch(`${SUPA_URL}/rest/v1/${path}`, {
        method,
        headers: {
            apikey: SUPA_KEY,
            Authorization: `Bearer ${SUPA_KEY}`,
            'Content-Type': 'application/json',
            ...(prefer ? { Prefer: prefer } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`[db] ${path.split('?')[0]} ${res.status}: ${text.slice(0, 200)}`)
    return text ? JSON.parse(text) : null
}

// ---------------------------------------------------------------------------
// Notion — 초당 3회 남짓이 한도라 간격을 두고, 429면 기다렸다 다시 한다
// ---------------------------------------------------------------------------

let lastCall = 0
const notion = async (path, { method = 'GET', body } = {}, attempt = 0) => {
    const wait = lastCall + Number(process.env.NOTION_MIN_GAP_MS ?? 340) - Date.now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    lastCall = Date.now()
    const res = await fetch(`https://api.notion.com/v1/${path}`, {
        method,
        headers: {
            Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
            'Notion-Version': NOTION_VERSION,
            'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
    })
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        const sec = Number(res.headers.get('retry-after')) || (attempt + 1)
        await new Promise((r) => setTimeout(r, sec * 1000))
        return notion(path, { method, body }, attempt + 1)
    }
    const text = await res.text()
    const json = text ? JSON.parse(text) : null
    if (!res.ok) {
        const err = new Error(`[notion] ${method} ${path.split('?')[0]} ${res.status}: ${json?.message || text.slice(0, 200)}`)
        err.status = res.status
        err.code = json?.code
        throw err
    }
    return json
}

const queryAll = async (dbId) => {
    const out = []
    let cursor
    do {
        const r = await notion(`databases/${dbId}/query`, {
            method: 'POST',
            body: { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
        })
        out.push(...(r.results || []))
        cursor = r.has_more ? r.next_cursor : null
    } while (cursor)
    return out
}

const listChildren = async (blockId) => {
    const out = []
    let cursor
    do {
        const r = await notion(`blocks/${blockId}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`)
        out.push(...(r.results || []))
        cursor = r.has_more ? r.next_cursor : null
    } while (cursor)
    return out
}

/** 본문 글. 들여쓴 하위 줄은 한 단계까지 따라간다. */
const readBody = async (pageId) => {
    const blocks = await listChildren(pageId)
    for (const b of blocks) {
        if (b.has_children && b.type !== 'child_page' && b.type !== 'child_database') {
            b.children = await listChildren(b.id)
        }
    }
    return blocksToText(blocks)
}

/** 본문을 통째로 갈아 끼운다 (지우고 다시 쓴다 — 노션 블록은 줄 단위로 맞추기 어렵다) */
const replaceBody = async (pageId, text) => {
    const old = await listChildren(pageId)
    for (const b of old) {
        if (b.type === 'child_page' || b.type === 'child_database') continue // 하위 페이지는 건드리지 않는다
        await notion(`blocks/${b.id}`, { method: 'DELETE' })
    }
    const blocks = textToBlocks(text)
    for (let i = 0; i < blocks.length; i += 100) {
        await notion(`blocks/${pageId}/children`, { method: 'PATCH', body: { children: blocks.slice(i, i + 100) } })
    }
}

const titleOf = (page) => {
    const p = Object.values(page?.properties || {}).find((x) => x.type === 'title')
    return (p?.title || []).map((t) => t.plain_text).join('').trim()
}

// ---------------------------------------------------------------------------
// 본체
// ---------------------------------------------------------------------------

/** CRM 활동의 지금 지문. 휴지통에 든 것은 'deleted'. */
const crmHashOf = (a) => (a.deleted_at ? DELETED : activityHash(a))

const ACT_COLS = 'id,client_id,client_name,activity_date,activity_time,type,description,user_name,'
    + 'next_action_date,next_action_detail,updated_at,deleted_at,'
    + 'notion_page_id,notion_crm_hash,notion_hash,notion_edited_at'

/**
 * @param {object} opt
 * @param {boolean} [opt.apply=false]   false면 미리보기 — 아무것도 바꾸지 않고 할 일만 센다
 * @param {boolean} [opt.initial=false] 처음 맞추기를 승인한 호출인가 (설정 화면에서만)
 * @param {number}  [opt.budgetMs=20000] 이만큼 지나면 멈추고 `more: true`로 돌려준다 (함수 시간 한도 60초 — 넉넉히 남긴다)
 * @param {string}  [opt.rep]           노션에서 들어온 활동의 '다녀온 사람'·새 거래처 담당
 * @param {string[]} [opt.onlyCrmIds]   이 활동들만 노션으로 내보낸다 (봇 직후). 노션 쪽은 보지 않는다
 */
export async function runSync({ apply = false, initial = false, budgetMs = 20000, rep = null, onlyCrmIds = null } = {}) {
    const started = Date.now()
    const outOfTime = () => Date.now() - started > budgetMs
    const result = {
        mode: apply ? 'apply' : 'preview',
        linked: 0, createdInNotion: 0, createdInCrm: 0, updatedNotion: 0, updatedCrm: 0,
        trashedNotion: 0, trashedCrm: 0, newClients: [], skipped: [], warnings: [], errors: [],
        // 미리보기에서만 채운다 — 무엇을 새로 만들지 사람이 눈으로 보고 승인하게
        plan: apply ? undefined : { toNotion: [], toCrm: [] },
        more: false,
    }
    if (!notionConfigured()) return { ...result, error: 'NO_TOKEN' }
    if (!SUPA_KEY) return { ...result, error: 'NO_SERVICE_KEY' }

    // ---- 상태 · 잠금 ----
    let state
    try {
        state = (await sb('notion_sync_state?select=*&id=eq.1'))?.[0]
    } catch (e) {
        return { ...result, error: 'NO_MIGRATION', detail: e.message }
    }
    if (!state) return { ...result, error: 'NO_MIGRATION' }
    if (apply && !state.initialized && !initial) return { ...result, error: 'NOT_INITIALIZED' }

    if (apply) {
        const now = new Date().toISOString()
        const until = new Date(Date.now() + budgetMs + 30000).toISOString()
        const got = await sb(`notion_sync_state?id=eq.1&or=(running_until.is.null,running_until.lt.${encodeURIComponent(now)})`, {
            method: 'PATCH', prefer: 'return=representation', body: { running_until: until },
        })
        if (!got?.length) return { ...result, error: 'BUSY' }
    }

    try {
        if (!rep) {
            try { rep = (await sb('bot_allowlist?select=sales_rep&sales_rep=not.is.null&order=created_at&limit=1'))?.[0]?.sales_rep || null } catch { /* 없어도 된다 */ }
        }

        // ---- CRM ----
        const get = (p) => sb(p)
        const [clients, acts] = await Promise.all([
            fetchAllPages(get, 'clients?select=id,company,status,sales_rep,deleted_at'),
            fetchAllPages(get, `activities?select=${ACT_COLS}`),
        ])
        const liveClients = clients.filter((c) => !c.deleted_at)
        const clientById = new Map(clients.map((c) => [c.id, c]))
        const findCrm = makeClientFinder(liveClients)

        // ---- 노션 ----
        const dbInfo = await notion(`databases/${ACTIVITY_DB}`)
        const CLIENT_DB = dbInfo?.properties?.['거래처']?.relation?.database_id || CLIENT_DB_FALLBACK
        const nPages = await queryAll(ACTIVITY_DB)
        const nClientPages = await queryAll(CLIENT_DB)
        const nPageById = new Map(nPages.map((p) => [p.id, p]))
        const nClientTitle = new Map(nClientPages.map((p) => [p.id, titleOf(p)]))

        // 노션 거래처 페이지 <-> CRM 거래처. 노션은 짧은 이름('대달산업')이라 별칭표까지 본다.
        // 노션 거래처 여러 장이 같은 CRM 거래처를 가리키면(공장 페이지 → 별칭으로 본사) **일지가 더 많이
        // 붙은 쪽**을 쓴다. 먼저 나온 것을 쓰면 빈 공장 페이지가 본사 자리를 차지할 수 있다.
        const nClientOfCrm = new Map()
        const logCount = (p) => p.properties?.['영업 일지']?.relation?.length || 0
        const nClientById = new Map(nClientPages.map((p) => [p.id, p]))
        for (const p of nClientPages) {
            const t = nClientTitle.get(p.id)
            const c = t && findCrm(firstOfMany(t) || t)
            if (!c) continue
            const cur = nClientOfCrm.get(c.id)
            if (!cur || logCount(p) > logCount(nClientById.get(cur))) nClientOfCrm.set(c.id, p.id)
        }
        const findNotionClient = makeClientFinder(nClientPages, { nameOf: (p) => nClientTitle.get(p.id) })

        /** 노션 일지 -> 거래처 이름(관계가 비었으면 제목) */
        const nameOfPage = (page) => {
            const rel = page.properties?.['거래처']?.relation?.[0]?.id
            return (rel && nClientTitle.get(rel)) || titleOf(page)
        }
        /** 노션 일지 -> CRM 거래처 (못 찾으면 null, 거래처가 아닌 일지면 'skip') */
        const crmClientOfPage = (page) => {
            const name = nameOfPage(page)
            if (!name || isInternalNote(name)) return 'skip'
            return findCrm(firstOfMany(name) || name) || null
        }
        /**
         * CRM 거래처 후보 — **제목이 먼저, 관계가 다음.**
         * 노션 거래처 목록에 그 회사가 없으면 가까운 회사를 관계로 고르고 제목에 진짜 이름을 적는다.
         * 실제로 제목 '오뚜기라면'·'수산고분자'·'한이물산 (제이비)'가 관계 '오뚜기'·'수산머티리얼즈'·
         * '제이비산업'에 붙어 있었는데, 셋 다 **법인이 다른 회사**다(사용자 확인 2026-12-13).
         * 관계만 보면 남의 회사 기록이 된다. 제목이 거래처로 안 읽히면 관계를 쓴다.
         */
        const crmCandidatesOfPage = (page) => {
            if (crmClientOfPage(page) === 'skip') return []
            const out = []
            const t = titleOf(page)
            const byTitle = t && !isInternalNote(t) && findCrm(firstOfMany(t) || t)
            if (byTitle) out.push(byTitle)
            const rel = page.properties?.['거래처']?.relation?.[0]?.id
            const rn = rel && nClientTitle.get(rel)
            const byRel = rn && !isInternalNote(rn) && findCrm(firstOfMany(rn) || rn)
            if (byRel && !out.some((x) => x.id === byRel.id)) out.push(byRel)
            return out
        }

        // ---- 1. 짝 짓기 (내용은 건드리지 않는다) ----
        const linkedPageIds = new Set(acts.filter((a) => a.notion_page_id).map((a) => a.notion_page_id))
        const freeCrm = acts.filter((a) => !a.notion_page_id && !a.deleted_at)
        const freePages = nPages.filter((p) => !linkedPageIds.has(p.id))
        const crmByKey = new Map()
        for (const a of freeCrm) {
            const k = `${a.client_id}|${String(a.activity_date).slice(0, 10)}`
            if (!crmByKey.has(k)) crmByKey.set(k, [])
            crmByKey.get(k).push(a)
        }
        const pairs = []
        const unpairedPages = []
        for (const p of freePages) {
            const skip = crmClientOfPage(p) === 'skip'
            const cands = skip ? [] : crmCandidatesOfPage(p)
            const date = (p.properties?.['날짜']?.date?.start || '').slice(0, 10)
            const list = cands.map((x) => crmByKey.get(`${x.id}|${date}`)).find((l) => l?.length)
            if (list?.length) pairs.push({ act: list.shift(), page: p })
            else unpairedPages.push({ page: p, client: skip ? 'skip' : (cands[0] || null) })
        }
        const pairedActIds = new Set(pairs.map((x) => x.act.id))
        const unpairedCrm = freeCrm.filter((a) => !pairedActIds.has(a.id))

        if (onlyCrmIds) {
            // 봇 직후: 그 활동만 내보낸다. 짝 짓기·노션 쪽 변경은 다음 정기 연동에 맡긴다.
            // 같은 날 두 번째 통화는 봇이 기존 활동에 합치므로, 이미 짝이 있는 것도 고쳐 보낸다.
            const want = new Set(onlyCrmIds)
            for (const a of unpairedCrm.filter((x) => want.has(x.id))) {
                if (outOfTime()) { result.more = true; break }
                await createNotionPage(a)
            }
            for (const a of acts.filter((x) => want.has(x.id) && x.notion_page_id && !x.deleted_at)) {
                if (outOfTime()) { result.more = true; break }
                if (crmHashOf(a) === a.notion_crm_hash || !nPageById.has(a.notion_page_id)) continue
                result.updatedNotion++
                await pushToNotion(a)
            }
            return finish()
        }

        result.linked = pairs.length
        if (apply) {
            // 한 건씩 차례로 쓰면 226건에 30초가 넘어 함수가 잘렸다(504) — 10건씩 한꺼번에.
            for (let i = 0; i < pairs.length; i += 10) {
                if (outOfTime()) { result.more = true; return finish() } // 남은 짝은 다음 호출이 잇는다
                await Promise.all(pairs.slice(i, i + 10).map(({ act, page }) => sb(`activities?id=eq.${act.id}`, {
                    method: 'PATCH', prefer: 'return=minimal',
                    body: {
                        notion_page_id: page.id,
                        notion_crm_hash: crmHashOf(act),
                        notion_hash: null, // 노션 쪽 내용은 받아 보지 않았다 — 이후 고친 것만 본다
                        notion_edited_at: page.last_edited_time,
                    },
                })))
            }
        }

        // ---- 2. 이미 짝이 있는 것: 어느 쪽이 고쳤나 ----
        const linked = acts.filter((a) => a.notion_page_id)
        const missing = linked.filter((a) => !nPageById.has(a.notion_page_id))
        const missingLive = missing.filter((a) => crmHashOf(a) === a.notion_crm_hash && a.notion_crm_hash !== DELETED)
        const allowRemoteDelete = missingLive.length <= MAX_REMOTE_DELETES
        if (!allowRemoteDelete) {
            result.warnings.push(`노션에서 ${missingLive.length}건이 한꺼번에 보이지 않습니다. 연결 권한이 빠졌을 수 있어 CRM에서 지우지 않았습니다.`)
        }

        for (const a of linked) {
            if (outOfTime()) { result.more = true; break }
            const page = nPageById.get(a.notion_page_id)
            const ch = crmHashOf(a)
            const crmChanged = ch !== a.notion_crm_hash

            if (!page) {
                // 노션에서 지웠다(휴지통) — 또는 CRM도 이미 지운 상태
                if (crmChanged && ch !== DELETED) {
                    // 노션에서 지운 뒤 CRM에서 고쳤다 -> CRM이 이긴다. 되살려 고친다.
                    result.updatedNotion++
                    if (apply) await pushToNotion(a, { restore: true })
                } else if (ch !== DELETED && allowRemoteDelete) {
                    result.trashedCrm++
                    if (apply) {
                        await sb(`activities?id=eq.${a.id}`, {
                            method: 'PATCH', prefer: 'return=minimal',
                            body: { deleted_at: new Date().toISOString(), notion_crm_hash: DELETED, notion_hash: DELETED },
                        })
                    }
                }
                continue
            }

            const edited = page.last_edited_time
            const candidate = !a.notion_edited_at || new Date(edited) > new Date(a.notion_edited_at)
            let notionChanged = false
            let nForm = null
            let nh = null
            if (candidate) {
                // 지금 거래처가 후보 안에 있으면 그대로 둔다 — 제목으로 짝지은 것을 관계 쪽으로 옮기지 않게
                const cands = crmCandidatesOfPage(page)
                const keep = cands.some((x) => x.id === a.client_id)
                const body = await readBody(page.id)
                nForm = { ...pageToActivity(page, body), client_id: keep ? a.client_id : (cands[0]?.id || a.client_id) }
                nh = activityHash(nForm)
                notionChanged = a.notion_hash == null || nh !== a.notion_hash
                if (a.notion_hash === DELETED) notionChanged = true // 노션 휴지통에서 되살렸다
            }

            if (!crmChanged && !notionChanged) {
                if (candidate && apply) {
                    // 내용은 그대로 — 다음에 다시 받아 보지 않게 시각만 적는다
                    await sb(`activities?id=eq.${a.id}`, {
                        method: 'PATCH', prefer: 'return=minimal',
                        body: { notion_edited_at: edited, notion_hash: nh },
                    })
                }
                continue
            }

            let crmWins = crmChanged
            if (crmChanged && notionChanged) {
                crmWins = new Date(a.updated_at || 0) >= new Date(edited)
                result.warnings.push(`${a.client_name || ''} ${String(a.activity_date).slice(0, 10)}: 양쪽에서 고쳐 ${crmWins ? 'CRM' : '노션'} 쪽(나중에 고친 것)을 남겼습니다.`)
            }

            if (crmWins) {
                if (ch === DELETED) {
                    result.trashedNotion++
                    if (apply) {
                        await notion(`pages/${page.id}`, { method: 'PATCH', body: { archived: true } })
                        await sb(`activities?id=eq.${a.id}`, {
                            method: 'PATCH', prefer: 'return=minimal',
                            body: { notion_crm_hash: DELETED, notion_hash: DELETED, notion_edited_at: null },
                        })
                    }
                } else {
                    result.updatedNotion++
                    if (apply) await pushToNotion(a)
                }
            } else {
                result.updatedCrm++
                if (apply) await pullToCrm(a, nForm, nh, edited)
            }
        }

        // ---- 3. CRM에만 있는 것 -> 노션에 새로 ----
        for (const a of unpairedCrm) {
            if (outOfTime()) { result.more = true; break }
            result.createdInNotion++
            result.plan?.toNotion.push(`${String(a.activity_date).slice(0, 10)} ${clientById.get(a.client_id)?.company || a.client_name || '?'} (${a.type})`)
            if (apply) await createNotionPage(a)
        }

        // ---- 4. 노션에만 있는 것 -> CRM에 새로 ----
        for (const { page, client } of unpairedPages) {
            if (outOfTime()) { result.more = true; break }
            if (client === 'skip') {
                result.skipped.push(`${(page.properties?.['날짜']?.date?.start || '').slice(0, 10)} ${nameOfPage(page) || '(이름 없음)'}`)
                continue
            }
            let c = client
            result.plan?.toCrm.push(`${(page.properties?.['날짜']?.date?.start || '').slice(0, 10)} ${nameOfPage(page)}${c ? ` → ${c.company}` : ' (새 거래처)'}`)
            if (!c) {
                const name = firstOfMany(nameOfPage(page)) || nameOfPage(page)
                if (!result.newClients.includes(name)) result.newClients.push(name)
                if (!apply) { result.createdInCrm++; continue }
                c = findCrm(name) // 같은 이번 연동에서 방금 만든 곳
                if (!c) {
                    const made = await sb('clients', {
                        method: 'POST', prefer: 'return=representation',
                        body: [{ company: name, status: '잠재고객', sales_rep: rep }],
                    })
                    c = made?.[0]
                    if (!c) continue
                    findCrm.add(c)
                    clientById.set(c.id, c)
                }
            }
            result.createdInCrm++
            if (!apply) continue
            const body = await readBody(page.id)
            const f = { ...pageToActivity(page, body), client_id: c.id }
            const h = activityHash(f)
            await sb('activities', {
                method: 'POST', prefer: 'return=minimal',
                body: [{
                    client_id: c.id,
                    client_name: c.company,
                    activity_date: f.activity_date,
                    activity_time: f.activity_time,
                    type: f.type,
                    description: f.description,
                    next_action_date: f.next_action_date,
                    next_action_detail: f.next_action_detail,
                    user_name: rep,
                    notion_page_id: page.id,
                    notion_crm_hash: h,
                    notion_hash: h,
                    notion_edited_at: page.last_edited_time,
                }],
            })
            // 활동을 넣으면 담당이 비어 있는 거래처는 담당을 채운다 (DataContext.addActivity와 같은 규칙)
            if (rep && !c.sales_rep) {
                await sb(`clients?id=eq.${c.id}&sales_rep=is.null`, { method: 'PATCH', prefer: 'return=minimal', body: { sales_rep: rep } })
                c.sales_rep = rep
            }
        }

        return finish()

        // ---- 도우미 (위의 자료를 클로저로 본다) ----

        async function notionClientFor(a) {
            if (!a.client_id) return null
            let pid = nClientOfCrm.get(a.client_id)
            if (pid) return pid
            const crm = clientById.get(a.client_id)
            const hit = crm && findNotionClient(crm.company)
            if (hit) { nClientOfCrm.set(a.client_id, hit.id); return hit.id }
            if (!crm) return null
            // 노션 거래처에 없으면 만든다 — 관계가 비면 노션의 '접촉 횟수'가 안 센다
            const made = await notion('pages', {
                method: 'POST',
                body: {
                    parent: { database_id: CLIENT_DB },
                    properties: {
                        '거래처': { title: [{ type: 'text', text: { content: crm.company } }] },
                        '구분': { select: { name: ['잠재고객', '신규', '영업 대기'].includes(crm.status) ? '잠재 고객' : '고객사' } },
                    },
                },
            })
            nClientTitle.set(made.id, crm.company)
            nClientOfCrm.set(a.client_id, made.id)
            return made.id
        }

        async function createNotionPage(a) {
            const clientPageId = await notionClientFor(a)
            const crm = clientById.get(a.client_id)
            const title = (clientPageId && nClientTitle.get(clientPageId)) || crm?.company || a.client_name || ''
            const purpose = ['매출', '활성'].includes(crm?.status) ? '관리' : '신규'
            const blocks = textToBlocks(activityBody(a))
            const page = await notion('pages', {
                method: 'POST',
                body: {
                    parent: { database_id: ACTIVITY_DB },
                    properties: activityToProps(a, { clientPageId, title, purpose, create: true }),
                    children: blocks.slice(0, 100),
                },
            })
            for (let i = 100; i < blocks.length; i += 100) {
                await notion(`blocks/${page.id}/children`, { method: 'PATCH', body: { children: blocks.slice(i, i + 100) } })
            }
            result.createdInNotion += onlyCrmIds ? 1 : 0
            const h = crmHashOf(a)
            await sb(`activities?id=eq.${a.id}`, {
                method: 'PATCH', prefer: 'return=minimal',
                // notion_edited_at을 비워 둔다 — 다음 연동이 한 번 받아 보고 같으면 시각만 적는다
                body: { notion_page_id: page.id, notion_crm_hash: h, notion_hash: h, notion_edited_at: null },
            })
        }

        async function pushToNotion(a, { restore = false } = {}) {
            const clientPageId = await notionClientFor(a)
            await notion(`pages/${a.notion_page_id}`, {
                method: 'PATCH',
                body: { ...(restore ? { archived: false } : {}), properties: activityToProps(a, { clientPageId }) },
            })
            await replaceBody(a.notion_page_id, activityBody(a))
            const h = crmHashOf(a)
            await sb(`activities?id=eq.${a.id}`, {
                method: 'PATCH', prefer: 'return=minimal',
                body: { notion_crm_hash: h, notion_hash: h, notion_edited_at: null },
            })
        }

        async function pullToCrm(a, f, nh, edited) {
            const c = clientById.get(f.client_id)
            // 노션의 '기타'는 CRM의 견적·이메일 등을 다 품는다. 방식이 그대로면 CRM 유형을 지킨다.
            const type = typeToMethod(a.type) === typeToMethod(f.type) ? a.type : f.type
            const next = {
                client_id: f.client_id,
                client_name: c?.company || a.client_name,
                activity_date: f.activity_date || a.activity_date,
                activity_time: f.activity_time,
                type,
                description: f.description,
                next_action_date: f.next_action_date,
                next_action_detail: f.next_action_detail,
                deleted_at: null,
            }
            await sb(`activities?id=eq.${a.id}`, {
                method: 'PATCH', prefer: 'return=minimal',
                body: { ...next, notion_crm_hash: activityHash({ ...a, ...next }), notion_hash: nh, notion_edited_at: edited },
            })
        }
    } catch (e) {
        result.errors.push(e.message)
        return finish()
    } finally {
        if (apply) {
            const done = !result.more && !result.errors.length
            await sb('notion_sync_state?id=eq.1', {
                method: 'PATCH', prefer: 'return=minimal',
                body: {
                    running_until: null,
                    last_run_at: new Date().toISOString(),
                    last_result: result,
                    updated_at: new Date().toISOString(),
                    ...(initial && done ? { initialized: true } : {}),
                },
            }).catch(() => {})
        }
    }

    function finish() {
        result.ms = Date.now() - started
        return result
    }
}
