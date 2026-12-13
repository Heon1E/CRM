/**
 * CRM 영업활동 <-> 노션 '영업 일지' 변환 규칙 (순수 함수)
 *
 * 노션 쪽 칸 (IND 업무 관리 > 영업 일지):
 *   제목(title) · 날짜(date) · 시간(text) · 방식(방문/유선/기타) · 목적(관리/신규/기타)
 *   · 담당자(text, 상대측 사람) · 거래처(relation -> 노션 '거래처')
 *   · 다음 할 일(text) · 다음 날짜(date)    + 본문(번호 목록)
 *   (다음 할 일·다음 날짜는 2026-12-13에 노션에 더한 칸이다)
 *
 * CRM 쪽 칸 (activities):
 *   activity_date · activity_time · type(미팅/전화/…) · description · client_id
 *
 * **오가는 길이 같아야 한다.** 노션에서 받아 CRM에 쓴 것을 다시 노션으로 보냈을 때
 * 글자 하나라도 달라지면 양쪽이 서로를 '바뀌었다'고 보고 끝없이 주고받는다.
 * `tests/notionActivity.test.mjs`가 왕복을 고정한다.
 */

/** 노션 '방식' -> CRM 유형. 일일업무보고서 반영(import_daily_report)과 같은 규칙이다 —
 *  KPI 정기적방문횟수가 미팅/방문만 세므로 이 구분이 곧 KPI 숫자다. */
export const methodToType = (method) => {
    if (method === '유선') return '전화'
    if (method === '방문') return '미팅'
    return '기타'
}

/** CRM 유형 -> 노션 '방식' */
export const typeToMethod = (type) => {
    if (type === '전화') return '유선'
    if (type === '미팅' || type === '방문') return '방문'
    return '기타'
}

/** '담당자' 줄 — 봇·일일업무보고서가 CRM 본문 맨 위에 심는 형식이다 */
const PERSON_LINE = /^\[담당자\]\s*(.*)$/

/**
 * CRM 본문 -> { person, body }.
 * 노션은 담당자를 칸으로 따로 두므로 본문에서 그 줄만 떼어 낸다.
 */
export const splitPerson = (description) => {
    const lines = String(description || '').replace(/\r\n?/g, '\n').split('\n')
    let person = ''
    const rest = []
    for (const line of lines) {
        const m = !person && line.trim().match(PERSON_LINE)
        if (m) { person = m[1].trim(); continue }
        rest.push(line)
    }
    return { person, body: trimBlank(rest.join('\n')) }
}

/** { person, body } -> CRM 본문. splitPerson의 반대다. */
export const joinPerson = (person, body) => {
    const p = String(person || '').trim()
    const b = trimBlank(body)
    if (!p) return b
    return b ? `[담당자] ${p}\n${b}` : `[담당자] ${p}`
}

const trimBlank = (s) => String(s || '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/^\n+|\n+$/g, '')

// ---------------------------------------------------------------------------
// 본문 <-> 노션 블록
// ---------------------------------------------------------------------------

const RICH_MAX = 2000 // 노션 rich_text 한 조각의 글자 한도

const richText = (text) => {
    const s = String(text || '')
    const out = []
    for (let i = 0; i < s.length; i += RICH_MAX) out.push({ type: 'text', text: { content: s.slice(i, i + RICH_MAX) } })
    return out.length ? out : []
}

const plain = (rt) => (rt || []).map((t) => t.plain_text ?? t.text?.content ?? '').join('')

const NUMBERED = /^\s*\d+[.)]\s+/
const BULLET = /^\s*[-•·]\s+/

/**
 * CRM 본문 -> 노션 블록.
 * `1. …` 줄은 번호 목록, `- …` 줄은 점 목록, 나머지는 문단. 빈 줄은 버린다
 * (노션은 블록 사이가 이미 떨어져 있다 — 빈 문단을 넣으면 왕복할 때 늘어난다).
 */
export const textToBlocks = (text) => {
    const blocks = []
    for (const raw of trimBlank(text).split('\n')) {
        const line = raw.trimEnd()
        if (!line.trim()) continue
        if (NUMBERED.test(line)) {
            blocks.push({ object: 'block', type: 'numbered_list_item', numbered_list_item: { rich_text: richText(line.replace(NUMBERED, '')) } })
        } else if (BULLET.test(line)) {
            blocks.push({ object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: richText(line.replace(BULLET, '')) } })
        } else {
            blocks.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: richText(line) } })
        }
    }
    return blocks
}

/**
 * 노션 블록 -> CRM 본문. 번호 목록은 이어지는 동안 1, 2, 3…으로 다시 센다.
 * 블록의 `children`(들여쓴 하위 줄)이 실려 있으면 두 칸 들여 덧붙인다.
 */
export const blocksToText = (blocks, depth = 0) => {
    const out = []
    let n = 0
    const pad = '  '.repeat(depth)
    for (const b of blocks || []) {
        const t = b?.type
        const data = b?.[t] || {}
        if (t === 'numbered_list_item') {
            n += 1
            out.push(`${pad}${n}. ${plain(data.rich_text)}`)
        } else {
            n = 0
            if (t === 'bulleted_list_item') out.push(`${pad}- ${plain(data.rich_text)}`)
            else if (t === 'to_do') out.push(`${pad}- [${data.checked ? 'x' : ' '}] ${plain(data.rich_text)}`)
            else if (/^heading_[123]$/.test(t)) out.push(`${pad}■ ${plain(data.rich_text)}`)
            else if (t === 'paragraph' || t === 'quote' || t === 'callout' || t === 'toggle') {
                const s = plain(data.rich_text)
                if (s.trim()) out.push(`${pad}${s}`)
            } else if (t === 'divider') {
                // 선은 글로 옮기지 않는다
            } else if (data.rich_text) {
                const s = plain(data.rich_text)
                if (s.trim()) out.push(`${pad}${s}`)
            }
        }
        if (Array.isArray(b?.children) && b.children.length) {
            const sub = blocksToText(b.children, depth + 1)
            if (sub) out.push(sub)
        }
    }
    return out.join('\n')
}

// ---------------------------------------------------------------------------
// 노션 페이지 <-> CRM 활동
// ---------------------------------------------------------------------------

const propText = (p) => {
    if (!p) return ''
    if (p.type === 'title') return plain(p.title)
    if (p.type === 'rich_text') return plain(p.rich_text)
    if (p.type === 'select') return p.select?.name || ''
    return ''
}

/**
 * 노션 페이지(+ 본문 글) -> CRM에 쓸 값.
 * 거래처는 이름만 돌려준다 — 실제 client_id 찾기는 부르는 쪽(거래처 목록을 가진 쪽)이 한다.
 * `relationIds`는 노션 '거래처' 관계의 페이지 id들.
 */
export const pageToActivity = (page, bodyText) => {
    const pr = page?.properties || {}
    const method = propText(pr['방식'])
    const person = propText(pr['담당자'])
    return {
        title: propText(pr['제목']).trim(),
        relationIds: (pr['거래처']?.relation || []).map((r) => r.id),
        activity_date: (pr['날짜']?.date?.start || '').slice(0, 10) || null,
        activity_time: normalizeTime(propText(pr['시간'])),
        type: methodToType(method),
        method,
        purpose: propText(pr['목적']),
        description: joinPerson(person, bodyText),
        next_action_detail: propText(pr['다음 할 일']).trim() || null,
        next_action_date: (pr['다음 날짜']?.date?.start || '').slice(0, 10) || null,
    }
}

/** '11:00' · '9:5' · '오후 2시' 등 -> 'HH:MM' (못 읽으면 null). CRM 칸은 시각형이다. */
export const normalizeTime = (s) => {
    const t = String(s || '').trim()
    if (!t) return null
    let m = t.match(/^(\d{1,2}):(\d{1,2})/)
    if (m) return `${m[1].padStart(2, '0')}:${m[2].padStart(2, '0')}`
    m = t.match(/(오전|오후)?\s*(\d{1,2})\s*시\s*(?:(\d{1,2})\s*분)?/)
    if (m) {
        let h = Number(m[2])
        if (m[1] === '오후' && h < 12) h += 12
        if (m[1] === '오전' && h === 12) h = 0
        return `${String(h).padStart(2, '0')}:${String(Number(m[3] || 0)).padStart(2, '0')}`
    }
    return null
}

/**
 * CRM 활동 -> 노션 속성.
 * `create`일 때만 제목·목적을 채운다 — 이미 있는 페이지에서는 사람이 노션에서 고친
 * 제목(짧은 이름)과 목적을 덮어쓰지 않는다.
 */
export const activityToProps = (act, { clientPageId = null, title = '', purpose = '', create = false } = {}) => {
    const { person } = splitPerson(act.description)
    const props = {
        '날짜': act.activity_date ? { date: { start: String(act.activity_date).slice(0, 10) } } : { date: null },
        '시간': { rich_text: richText(act.activity_time ? String(act.activity_time).slice(0, 5) : '') },
        '방식': { select: { name: typeToMethod(act.type) } },
        '담당자': { rich_text: richText(person) },
        '다음 할 일': { rich_text: richText(act.next_action_detail || '') },
        '다음 날짜': act.next_action_date ? { date: { start: String(act.next_action_date).slice(0, 10) } } : { date: null },
    }
    if (clientPageId) props['거래처'] = { relation: [{ id: clientPageId }] }
    if (create) {
        props['제목'] = { title: richText(title || act.client_name || '') }
        if (purpose) props['목적'] = { select: { name: purpose } }
    }
    return props
}

/** 본문 블록에 쓸 글 (담당자 줄을 뺀 것) */
export const activityBody = (act) => splitPerson(act.description).body

/**
 * 같은 내용인지 비교하기 위한 지문. 시각·줄끝 공백 차이는 무시한다.
 * 노션의 마지막 수정 시각은 **분 단위**라 시각만으로는 '방금 우리가 쓴 것'과
 * '그 직후 사람이 고친 것'을 가르지 못한다. 내용으로 한 번 더 본다.
 */
export const activityHash = (a) => {
    const s = [
        String(a.activity_date || '').slice(0, 10),
        a.activity_time ? String(a.activity_time).slice(0, 5) : '',
        typeToMethod(a.type),
        canonicalDescription(a.description),
        String(a.next_action_detail || '').trim(),
        String(a.next_action_date || '').slice(0, 10),
        a.client_id || '',
    ].join('\u0001')
    let h = 0x811c9dc5
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
    return h.toString(16).padStart(8, '0')
}

/**
 * 노션을 한 바퀴 돌고 온 모양으로 맞춘 본문. 빈 줄이 빠지고 `1)`이 `1.`이 되고
 * 담당자 줄이 맨 위로 오는 것처럼, **왕복에서 생기는 차이는 차이로 치지 않는다.**
 * 이걸 안 하면 같은 기록을 양쪽이 서로 '바뀌었다'며 끝없이 주고받는다.
 */
export const canonicalDescription = (description) => {
    const { person, body } = splitPerson(description)
    return joinPerson(person, blocksToText(textToBlocks(body)))
}

/** '성진실업 외 2업체' -> '성진실업' (여러 곳을 한 줄에 적은 일지) */
export const firstOfMany = (name) => {
    const m = String(name || '').match(/^(.+?)\s*외\s*\d+\s*(?:업체|곳|개사)$/)
    return m ? m[1].trim() : null
}

/** 거래처가 아닌 일지 (사내 업무 등) */
export const isInternalNote = (name) => /^(사내\s*업무|사무실|내근|휴가|교육|회의|기타|-)$/.test(String(name || '').trim())

/** 노션 페이지 주소 (CRM 화면에서 '노션에서 열기') */
export const notionUrl = (pageId) => pageId ? `https://www.notion.so/${String(pageId).replace(/-/g, '')}` : ''
