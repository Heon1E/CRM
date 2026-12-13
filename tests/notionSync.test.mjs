/**
 * 노션 연동 본체(api/_notionSync.js)를 가짜 노션·가짜 DB에 대고 돌린다.
 * 진짜 자료를 건드리지 않고 '짝 짓기 · 새로 만들기 · 어느 쪽이 고쳤나 · 지우기'를 고정한다.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.NOTION_TOKEN = 'test'
process.env.SUPABASE_URL = 'http://db'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
process.env.NOTION_MIN_GAP_MS = '0'
process.env.NOTION_ACTIVITY_DB = 'ADB'

// ---------------------------------------------------------------------------
// 가짜 세상
// ---------------------------------------------------------------------------
let clock = Date.parse('2026-12-01T00:00:00Z')
const tick = () => new Date((clock += 60000)).toISOString()

const world = {
    state: { id: 1, initialized: false, running_until: null },
    clients: [
        { id: 'cA', company: '대달인터내셔널(주)', status: '매출', sales_rep: '이헌일', deleted_at: null },
        { id: 'cB', company: '현대드럼산업(주)', status: '매출', sales_rep: null, deleted_at: null },
    ],
    activities: [
        { id: 'a1', client_id: 'cA', client_name: '대달인터내셔널(주)', activity_date: '2026-11-10', activity_time: '11:00:00', type: '미팅',
          description: '[담당자] 권현달 대표\n텔레그램 통화 요약', updated_at: '2026-11-10T03:00:00Z', deleted_at: null },
        { id: 'a2', client_id: 'cB', client_name: '현대드럼산업(주)', activity_date: '2026-11-11', activity_time: null, type: '전화',
          description: '1. 샘플 요청\n2. 단가 협의', next_action_detail: '견적서 발송', next_action_date: '2026-11-13',
          updated_at: '2026-11-11T03:00:00Z', deleted_at: null },
    ],
    pages: new Map(),
}
let seq = 0
const rt = (s) => [{ type: 'text', text: { content: s }, plain_text: s }]
const addPage = (db, props, blocks = []) => {
    const id = `p${++seq}`
    world.pages.set(id, { id, db, archived: false, last_edited_time: tick(), properties: props, children: blocks.map(normBlock) })
    return id
}
const normBlock = (b) => ({ ...b, id: `b${++seq}`, has_children: false, [b.type]: { rich_text: (b[b.type].rich_text || []).map((r) => ({ ...r, plain_text: r.plain_text ?? r.text.content })) } })
const normProps = (props) => {
    const out = {}
    for (const [k, v] of Object.entries(props)) {
        if (v.title) out[k] = { type: 'title', title: v.title.map((r) => ({ plain_text: r.text?.content ?? r.plain_text })) }
        else if (v.rich_text) out[k] = { type: 'rich_text', rich_text: v.rich_text.map((r) => ({ plain_text: r.text?.content ?? r.plain_text })) }
        else if ('select' in v) out[k] = { type: 'select', select: v.select }
        else if ('date' in v) out[k] = { type: 'date', date: v.date }
        else if (v.relation) out[k] = { type: 'relation', relation: v.relation }
    }
    return out
}

// 노션 거래처
const nDaedal = addPage('CDB', { '거래처': { type: 'title', title: [{ plain_text: '대달산업' }] } })
const nHyundai = addPage('CDB', { '거래처': { type: 'title', title: [{ plain_text: '현대드럼산업' }] } })
const nChunbo = addPage('CDB', { '거래처': { type: 'title', title: [{ plain_text: '천보' }] } })
// 노션 영업 일지
const logProps = (title, date, method, clientPage, person = '') => ({
    '제목': { type: 'title', title: [{ plain_text: title }] },
    '날짜': { type: 'date', date: { start: date } },
    '시간': { type: 'rich_text', rich_text: [] },
    '방식': { type: 'select', select: { name: method } },
    '담당자': { type: 'rich_text', rich_text: person ? [{ plain_text: person }] : [] },
    '거래처': { type: 'relation', relation: clientPage ? [{ id: clientPage }] : [] },
})
const para = (s) => ({ type: 'numbered_list_item', numbered_list_item: { rich_text: rt(s) } })
const pDaedal = addPage('ADB', logProps('대달산업', '2026-11-10', '방문', nDaedal, '권현달 대표'), [para('가격 네고 요청'), para('일원화 예정')])
const pChunbo = addPage('ADB', logProps('천보', '2026-12-02', '방문', nChunbo), [para('첫 방문')])
addPage('ADB', logProps('사내 업무', '2025-12-18', '기타', null), [para('회의')])

// ---------------------------------------------------------------------------
// 가짜 fetch
// ---------------------------------------------------------------------------
const reply = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, text: async () => (body == null ? '' : JSON.stringify(body)) })
const eqId = (path) => decodeURIComponent(path).match(/id=eq\.([^&]+)/)?.[1]

globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
    const data = body ? JSON.parse(body) : null
    if (url.startsWith('http://db/rest/v1/')) {
        const path = url.slice('http://db/rest/v1/'.length)
        const table = path.split('?')[0]
        if (table === 'notion_sync_state') {
            if (method === 'GET') return reply([world.state])
            if (path.includes('or=(running_until')) {
                if (world.state.running_until && Date.parse(world.state.running_until) > Date.now()) return reply([])
            }
            Object.assign(world.state, data)
            return reply([world.state])
        }
        if (table === 'bot_allowlist') return reply([{ sales_rep: '이헌일' }])
        const rows = world[table]
        if (method === 'GET') {
            const offset = Number(path.match(/offset=(\d+)/)?.[1] || 0)
            return reply(offset ? [] : rows.map((r) => ({ ...r })))
        }
        if (method === 'PATCH') {
            const r = rows.find((x) => x.id === eqId(path))
            if (path.includes('sales_rep=is.null') && r.sales_rep) return reply(null)
            Object.assign(r, data, table === 'activities' ? { updated_at: new Date(clock).toISOString() } : {}) // DB 트리거처럼
            return reply(null)
        }
        if (method === 'POST') {
            const made = data.map((r) => ({ id: `${table[0]}${++seq}`, deleted_at: null, updated_at: new Date(clock).toISOString(), ...r }))
            rows.push(...made)
            return reply(made)
        }
    }
    if (url.startsWith('https://api.notion.com/v1/')) {
        const path = url.slice('https://api.notion.com/v1/'.length).split('?')[0]
        let m
        if ((m = path.match(/^databases\/([^/]+)\/query$/))) {
            return reply({ results: [...world.pages.values()].filter((p) => p.db === m[1] && !p.archived), has_more: false })
        }
        if ((m = path.match(/^databases\/([^/]+)$/))) return reply({ properties: { '거래처': { relation: { database_id: 'CDB' } } } })
        if ((m = path.match(/^blocks\/([^/]+)\/children$/))) {
            const page = world.pages.get(m[1])
            if (method === 'GET') return reply({ results: page.children, has_more: false })
            page.children.push(...data.children.map(normBlock)); page.last_edited_time = tick()
            return reply({ results: [] })
        }
        if ((m = path.match(/^blocks\/([^/]+)$/)) && method === 'DELETE') {
            for (const p of world.pages.values()) {
                const i = p.children.findIndex((b) => b.id === m[1])
                if (i >= 0) { p.children.splice(i, 1); p.last_edited_time = tick() }
            }
            return reply({})
        }
        if (path === 'pages' && method === 'POST') {
            const id = addPage(data.parent.database_id, normProps(data.properties), data.children || [])
            return reply(world.pages.get(id))
        }
        if ((m = path.match(/^pages\/([^/]+)$/)) && method === 'PATCH') {
            const p = world.pages.get(m[1])
            if ('archived' in data) p.archived = data.archived
            if (data.properties) p.properties = { ...p.properties, ...normProps(data.properties) }
            p.last_edited_time = tick()
            return reply(p)
        }
    }
    throw new Error(`fake fetch: ${method} ${url}`)
}

const { runSync } = await import('../api/_notionSync.js')
const act = (id) => world.activities.find((a) => a.id === id)
const textOf = (pageId) => world.pages.get(pageId).children.map((b) => b[b.type].rich_text.map((r) => r.plain_text).join('')).join('\n')

// ---------------------------------------------------------------------------

test('처음 맞추기 전에는 평소 연동이 아무것도 안 한다', async () => {
    const r = await runSync({ apply: true })
    assert.equal(r.error, 'NOT_INITIALIZED')
})

test('미리보기는 세기만 하고 아무것도 바꾸지 않는다', async () => {
    const before = JSON.stringify(world.activities) + world.pages.size
    const r = await runSync({ apply: false })
    assert.equal(r.linked, 1)            // 대달 11-10 (노션 '대달산업' = CRM '대달인터내셔널(주)', 별칭표)
    assert.equal(r.createdInNotion, 1)   // 현대드럼 11-11
    assert.equal(r.createdInCrm, 1)      // 천보
    assert.deepEqual(r.newClients, ['천보'])
    assert.equal(r.skipped.length, 1)    // 사내 업무
    assert.equal(JSON.stringify(world.activities) + world.pages.size, before)
})

test('처음 맞추기 — 겹친 것은 내용 그대로 짝만, 나머지는 반대쪽에 새로', async () => {
    const r = await runSync({ apply: true, initial: true })
    assert.deepEqual(r.errors, [])
    assert.equal(world.state.initialized, true)
    assert.equal(world.state.running_until, null)
    // 짝: 내용은 그대로
    assert.equal(act('a1').notion_page_id, pDaedal)
    assert.equal(act('a1').description, '[담당자] 권현달 대표\n텔레그램 통화 요약')
    assert.equal(textOf(pDaedal), '가격 네고 요청\n일원화 예정')
    // CRM -> 노션
    const p2 = world.pages.get(act('a2').notion_page_id)
    assert.equal(p2.properties['방식'].select.name, '유선')
    assert.equal(p2.properties['거래처'].relation[0].id, nHyundai)
    assert.equal(p2.properties['다음 할 일'].rich_text[0].plain_text, '견적서 발송')
    assert.equal(p2.properties['목적'].select.name, '관리')
    assert.equal(textOf(p2.id), '샘플 요청\n단가 협의')
    // 노션 -> CRM: 새 거래처 '천보'(잠재고객)와 활동
    const chunbo = world.clients.find((c) => c.company === '천보')
    assert.equal(chunbo.status, '잠재고객')
    const a3 = world.activities.find((a) => a.notion_page_id === pChunbo)
    assert.equal(a3.client_id, chunbo.id)
    assert.equal(a3.type, '미팅')
    assert.equal(a3.description, '1. 첫 방문')
    assert.equal(a3.user_name, '이헌일')
    // 사내 업무는 CRM에 안 들어간다
    assert.equal(world.activities.length, 3)
})

test('다시 돌려도 바뀐 것이 없다 — 서로 주고받지 않는다', async () => {
    const r = await runSync({ apply: true })
    assert.deepEqual([r.createdInCrm, r.createdInNotion, r.updatedCrm, r.updatedNotion, r.trashedCrm, r.trashedNotion], [0, 0, 0, 0, 0, 0])
    const r2 = await runSync({ apply: true })
    assert.deepEqual([r2.updatedCrm, r2.updatedNotion], [0, 0])
})

test('노션에서 고치면 CRM으로 온다 (짝만 이었던 것도)', async () => {
    const p = world.pages.get(pDaedal)
    p.children.push(normBlock(para('12월 재방문')))
    p.properties['다음 할 일'] = { type: 'rich_text', rich_text: [{ plain_text: '단가표 송부' }] }
    p.last_edited_time = tick()
    const r = await runSync({ apply: true })
    assert.equal(r.updatedCrm, 1)
    assert.equal(r.updatedNotion, 0)
    assert.equal(act('a1').description, '[담당자] 권현달 대표\n1. 가격 네고 요청\n2. 일원화 예정\n3. 12월 재방문')
    assert.equal(act('a1').next_action_detail, '단가표 송부')
    assert.equal(act('a1').type, '미팅')
    const again = await runSync({ apply: true })
    assert.deepEqual([again.updatedCrm, again.updatedNotion], [0, 0])
})

test('CRM에서 고치면 노션으로 간다', async () => {
    act('a2').description = '1. 샘플 요청\n2. 단가 협의\n3. 다음주 발주'
    act('a2').updated_at = tick()
    const r = await runSync({ apply: true })
    assert.equal(r.updatedNotion, 1)
    assert.equal(textOf(act('a2').notion_page_id), '샘플 요청\n단가 협의\n다음주 발주')
    const again = await runSync({ apply: true })
    assert.deepEqual([again.updatedCrm, again.updatedNotion], [0, 0])
})

test('양쪽에서 고치면 나중에 고친 쪽이 남는다', async () => {
    const pid = act('a2').notion_page_id
    act('a2').description = 'CRM에서 고침'
    act('a2').updated_at = tick()
    const p = world.pages.get(pid)
    p.children = [normBlock({ type: 'paragraph', paragraph: { rich_text: rt('노션에서 나중에 고침') } })]
    p.last_edited_time = tick()
    const r = await runSync({ apply: true })
    assert.equal(r.updatedCrm, 1)
    assert.equal(act('a2').description, '노션에서 나중에 고침')
    assert.equal(r.warnings.length, 1)
})

test('CRM에서 지우면 노션 페이지가 휴지통으로, 되살리면 돌아온다', async () => {
    const pid = act('a2').notion_page_id
    act('a2').deleted_at = tick()
    let r = await runSync({ apply: true })
    assert.equal(r.trashedNotion, 1)
    assert.equal(world.pages.get(pid).archived, true)
    r = await runSync({ apply: true })
    assert.deepEqual([r.trashedCrm, r.trashedNotion, r.updatedNotion], [0, 0, 0]) // 사라진 페이지를 'CRM도 지워라'로 읽지 않는다

    act('a2').deleted_at = null
    act('a2').updated_at = tick()
    r = await runSync({ apply: true })
    assert.equal(r.updatedNotion, 1)
    assert.equal(world.pages.get(pid).archived, false)
})

test('노션에서 지우면 CRM 활동이 휴지통으로 (진짜로 지우지 않는다)', async () => {
    world.pages.get(pDaedal).archived = true
    const r = await runSync({ apply: true })
    assert.equal(r.trashedCrm, 1)
    assert.ok(act('a1').deleted_at)
    assert.ok(world.activities.includes(act('a1')))
})

test('봇 직후 — 그 활동만 바로 노션으로', async () => {
    world.activities.push({ id: 'a9', client_id: 'cA', client_name: '대달인터내셔널(주)', activity_date: '2026-12-10', type: '전화',
        description: '봇이 넣은 통화', updated_at: tick(), deleted_at: null })
    const r = await runSync({ apply: true, onlyCrmIds: ['a9'] })
    assert.equal(r.createdInNotion, 1)
    const p = world.pages.get(act('a9').notion_page_id)
    assert.equal(p.properties['방식'].select.name, '유선')
    assert.equal(p.properties['거래처'].relation[0].id, nDaedal)
})

test('관계 이름이 달라도 제목으로 짝을 찾는다 — 같은 방문을 두 번 만들지 않는다', async () => {
    // 노션 관계는 '현대드럼산업'인데 제목은 '대달산업', CRM 기록은 대달 쪽에 있다
    world.activities.push({ id: 'a10', client_id: 'cA', client_name: '대달인터내셔널(주)', activity_date: '2026-12-11', type: '미팅',
        description: 'CRM 쪽 기록', updated_at: tick(), deleted_at: null })
    const pid = addPage('ADB', logProps('대달산업', '2026-12-11', '방문', nHyundai), [para('노션 쪽 기록')])
    const before = world.activities.length
    const r = await runSync({ apply: true })
    assert.equal(act('a10').notion_page_id, pid)
    assert.equal(world.activities.length, before)
    assert.equal(r.createdInCrm, 0)
    // 그 뒤 노션에서 고쳐도 거래처를 관계 쪽(현대드럼)으로 옮기지 않는다
    world.pages.get(pid).children.push(normBlock(para('추가')))
    world.pages.get(pid).last_edited_time = tick()
    await runSync({ apply: true })
    assert.equal(act('a10').client_id, 'cA')
    assert.match(act('a10').description, /추가/)
})

test('노션에만 있는 일지는 관계보다 제목의 거래처로 들어간다 — 관계사·계열사를 섞지 않는다', async () => {
    // 노션 거래처 목록에 없는 회사라 가까운 곳(현대드럼)을 관계로 골랐고, 제목에 진짜 이름을 적었다
    const pid = addPage('ADB', logProps('대달산업', '2026-12-12', '방문', nHyundai), [para('제목 쪽 회사 방문')])
    await runSync({ apply: true })
    const made = world.activities.find((a) => a.notion_page_id === pid)
    assert.ok(made)
    assert.equal(made.client_id, 'cA')
})

test('노션 쪽이 한꺼번에 많이 사라지면 CRM에서 지우지 않는다', async () => {
    const live = world.activities.filter((a) => a.notion_page_id && !a.deleted_at)
    // 연결 권한이 빠진 것처럼 — 목록이 텅 빈다. 실제 한도(10건)를 넘기려고 짝을 늘린다.
    for (let i = 0; i < 11; i++) {
        const pid = addPage('ADB', logProps('현대드럼산업', `2026-10-${String(i + 1).padStart(2, '0')}`, '유선', nHyundai), [para(`x${i}`)])
        world.activities.push({ id: `z${i}`, client_id: 'cB', activity_date: `2026-10-${String(i + 1).padStart(2, '0')}`, type: '전화', description: `1. x${i}`, updated_at: tick(), deleted_at: null })
        void pid
    }
    await runSync({ apply: true }) // 짝 짓기
    for (const p of world.pages.values()) if (p.db === 'ADB') p.archived = true
    const r = await runSync({ apply: true })
    assert.equal(r.trashedCrm, 0)
    assert.equal(r.warnings.length >= 1, true)
    assert.ok(live.every((a) => !a.deleted_at || a.id === 'a1'))
})
