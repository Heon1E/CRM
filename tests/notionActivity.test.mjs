import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
    methodToType, typeToMethod, splitPerson, joinPerson, textToBlocks, blocksToText,
    pageToActivity, activityToProps, activityHash, canonicalDescription, normalizeTime,
    firstOfMany, isInternalNote, notionUrl,
} from '../src/utils/notionActivity.js'

// 노션이 돌려주는 블록은 plain_text를 담는다. 우리가 보내는 블록은 text.content만 있다.
// 둘 다 읽혀야 한다.
const asReturned = (blocks) => blocks.map((b) => {
    const t = b.type
    return { ...b, [t]: { ...b[t], rich_text: b[t].rich_text.map((r) => ({ ...r, plain_text: r.text.content })) } }
})

test('방식 <-> 유형: KPI가 세는 미팅·방문은 노션 방문으로', () => {
    assert.equal(methodToType('방문'), '미팅')
    assert.equal(methodToType('유선'), '전화')
    assert.equal(methodToType('기타'), '기타')
    assert.equal(methodToType(''), '기타')
    assert.equal(typeToMethod('미팅'), '방문')
    assert.equal(typeToMethod('방문'), '방문')
    assert.equal(typeToMethod('전화'), '유선')
    assert.equal(typeToMethod('견적'), '기타')
})

test('담당자 줄은 노션 칸으로 떼고, 돌아오면 맨 위에 다시 붙는다', () => {
    const d = '[통화 2회]\n[담당자] 박경록 과장\n\n■ 1차\n샘플 요청'
    const { person, body } = splitPerson(d)
    assert.equal(person, '박경록 과장')
    assert.equal(body, '[통화 2회]\n\n■ 1차\n샘플 요청')
    assert.equal(joinPerson(person, body), '[담당자] 박경록 과장\n[통화 2회]\n\n■ 1차\n샘플 요청')
    assert.equal(joinPerson('', 'x'), 'x')
    assert.equal(joinPerson('김부장', ''), '[담당자] 김부장')
})

test('본문: 번호 목록은 번호 목록으로, 빈 줄은 버린다', () => {
    const blocks = textToBlocks('1. 첫째\n\n2. 둘째\n- 점\n그냥 문장')
    assert.deepEqual(blocks.map((b) => b.type), ['numbered_list_item', 'numbered_list_item', 'bulleted_list_item', 'paragraph'])
    assert.equal(blocksToText(asReturned(blocks)), '1. 첫째\n2. 둘째\n- 점\n그냥 문장')
})

test('노션 번호는 이어지는 동안만 센다', () => {
    const b = (type, s) => ({ type, [type]: { rich_text: [{ plain_text: s }] } })
    const text = blocksToText([b('numbered_list_item', 'a'), b('numbered_list_item', 'b'), b('paragraph', '중간'), b('numbered_list_item', 'c')])
    assert.equal(text, '1. a\n2. b\n중간\n1. c')
})

test('하위 줄(들여쓰기)은 두 칸 들여 덧붙인다', () => {
    const b = (type, s, children) => ({ type, [type]: { rich_text: [{ plain_text: s }] }, children })
    assert.equal(blocksToText([b('numbered_list_item', '상위', [b('bulleted_list_item', '하위')])]), '1. 상위\n  - 하위')
})

test('2,000자가 넘는 줄은 조각으로 나눠 보내고 다시 붙는다', () => {
    const long = '가'.repeat(4500)
    const blocks = textToBlocks(long)
    assert.equal(blocks[0].paragraph.rich_text.length, 3)
    assert.equal(blocksToText(asReturned(blocks)), long)
})

test('왕복해도 지문이 같다 — 서로 바뀌었다며 주고받지 않는다', () => {
    const act = { activity_date: '2026-11-10', activity_time: '11:00:00', type: '미팅', description: '[통화 2회]\n[담당자] 권현달 대표\n\n1) 가격 네고 요청\n2) 일원화 예정', next_action_detail: '견적서 발송', next_action_date: '2026-11-12', client_id: 'c1' }
    // CRM -> 노션
    const props = activityToProps(act, { create: true, title: '대달산업', purpose: '관리', clientPageId: 'p1' })
    const blocks = asReturned(textToBlocks(splitPerson(act.description).body))
    // 노션 -> CRM
    const page = { properties: {
        '제목': { type: 'title', title: [{ plain_text: '대달산업' }] },
        '날짜': { type: 'date', date: props['날짜'].date },
        '시간': { type: 'rich_text', rich_text: [{ plain_text: props['시간'].rich_text[0].text.content }] },
        '방식': { type: 'select', select: props['방식'].select },
        '담당자': { type: 'rich_text', rich_text: [{ plain_text: props['담당자'].rich_text[0].text.content }] },
        '거래처': { type: 'relation', relation: [{ id: 'p1' }] },
        '다음 할 일': { type: 'rich_text', rich_text: [{ plain_text: props['다음 할 일'].rich_text[0].text.content }] },
        '다음 날짜': { type: 'date', date: props['다음 날짜'].date },
    } }
    const back = { ...pageToActivity(page, blocksToText(blocks)), client_id: 'c1' } // 거래처 id는 부르는 쪽이 찾는다
    assert.equal(back.next_action_detail, '견적서 발송')
    assert.equal(back.next_action_date, '2026-11-12')
    assert.equal(back.activity_date, '2026-11-10')
    assert.equal(back.activity_time, '11:00')
    assert.equal(back.type, '미팅')
    assert.deepEqual(back.relationIds, ['p1'])
    assert.equal(activityHash(back), activityHash(act))
    // 한 바퀴 더 돌아도 그대로
    assert.equal(canonicalDescription(back.description), back.description)
})

test('이미 있는 페이지를 고칠 때는 제목·목적을 덮어쓰지 않는다', () => {
    const act = { activity_date: '2026-11-10', type: '전화', description: 'x', client_name: '대달인터내셔널(주)' }
    const upd = activityToProps(act, { clientPageId: 'p1' })
    assert.equal(upd['제목'], undefined)
    assert.equal(upd['목적'], undefined)
    assert.equal(upd['방식'].select.name, '유선')
    const crt = activityToProps(act, { create: true, purpose: '신규' })
    assert.equal(crt['제목'].title[0].text.content, '대달인터내셔널(주)')
    assert.equal(crt['목적'].select.name, '신규')
})

test('시각 읽기', () => {
    assert.equal(normalizeTime('11:00'), '11:00')
    assert.equal(normalizeTime('9:5'), '09:05')
    assert.equal(normalizeTime('오후 2시'), '14:00')
    assert.equal(normalizeTime('오후 2시 30분'), '14:30')
    assert.equal(normalizeTime('유선'), null)
    assert.equal(normalizeTime(''), null)
})

test('여러 곳·사내 업무', () => {
    assert.equal(firstOfMany('성진실업 외 2업체'), '성진실업')
    assert.equal(firstOfMany('KP한석유화 외 7업체'), 'KP한석유화')
    assert.equal(firstOfMany('대달산업'), null)
    assert.equal(isInternalNote('사내 업무'), true)
    assert.equal(isInternalNote('사내업무'), true)
    assert.equal(isInternalNote('대생산업'), false)
})

test('노션 주소', () => {
    assert.equal(notionUrl('430b1e94-277e-81b4-8749-f338cf73ac05'), 'https://www.notion.so/430b1e94277e81b48749f338cf73ac05')
    assert.equal(notionUrl(null), '')
})

test('거래처가 바뀌면 다른 지문이다', () => {
    const a = { activity_date: '2026-11-10', type: '미팅', description: 'x', client_id: 'c1' }
    assert.notEqual(activityHash(a), activityHash({ ...a, client_id: 'c2' }))
    assert.notEqual(activityHash(a), activityHash({ ...a, next_action_detail: '견적' }))
    // 견적·기타는 노션에서 둘 다 '기타'라 같은 것으로 본다 — 서로 바꾸며 주고받지 않게
    assert.equal(activityHash({ ...a, type: '견적' }), activityHash({ ...a, type: '기타' }))
})
