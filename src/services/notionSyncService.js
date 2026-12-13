/**
 * 노션 '영업 일지' 연동 — 앱 쪽 창구 (서버 본체는 api/_notionSync.js)
 *
 * 언제 부르나:
 *   - 앱이 열려 자료를 다 받은 뒤 (노션에서 적은 것을 CRM으로)       autoSync()
 *   - 활동을 넣고·고치고·지운 뒤 몇 초 뒤 (CRM에서 적은 것을 노션으로) scheduleSync()
 *   - 설정 > 노션 연동의 단추                                          callNotionSync()
 *
 * **실패해도 화면을 막지 않는다.** 연동은 부수적인 일이다 — 활동은 이미 CRM에 들어갔고
 * 다음 연동(또는 매일 아침 브리핑 직전)이 다시 맞춘다.
 */
import { apiHeaders } from '../utils/apiHeaders'

const LAST_KEY = 'xavian_notion_sync_at'
const MIN_GAP_MS = 3 * 60 * 1000 // 앱을 자주 열어도 3분에 한 번만

export async function callNotionSync(mode = 'status', { initial = false } = {}) {
  const res = await fetch('/api/notion-sync', {
    method: 'POST',
    headers: await apiHeaders(),
    body: JSON.stringify({ mode, initial }),
  })
  let json = null
  try { json = await res.json() } catch { /* 본문 없음 */ }
  if (!res.ok) {
    const err = new Error(json?.message || `노션 연동 요청 실패 (${res.status})`)
    err.code = json?.error
    throw err
  }
  return json
}

/** CRM 쪽이 바뀌었나 — 그러면 화면 자료를 다시 받아야 한다 */
export const changedCrm = (r) => Boolean(r && (r.createdInCrm || r.updatedCrm || r.trashedCrm))

/** 평소 연동. 처음 맞추기 전이거나 키가 없으면 서버가 아무것도 안 하고 돌아온다. */
export async function autoSync({ force = false } = {}) {
  try {
    const last = Number(localStorage.getItem(LAST_KEY) || 0)
    if (!force && Date.now() - last < MIN_GAP_MS) return null
    localStorage.setItem(LAST_KEY, String(Date.now()))
    const r = await callNotionSync('apply')
    if (r?.error && !['NOT_INITIALIZED', 'NO_TOKEN', 'NO_MIGRATION', 'BUSY'].includes(r.error)) {
      console.warn('[노션 연동]', r.error, r.detail || '')
    }
    if (r?.errors?.length) console.warn('[노션 연동]', r.errors)
    return r
  } catch (e) {
    // 읽기 전용 계정(403)·오프라인 등 — 조용히 넘어간다
    if (import.meta.env.DEV) console.warn('[노션 연동] 건너뜀:', e.message)
    return null
  }
}

let timer = null
/** 활동을 저장한 뒤. 여러 건을 잇달아 고치면 마지막 것 뒤에 한 번만 돈다. */
export function scheduleSync(onDone) {
  clearTimeout(timer)
  timer = setTimeout(async () => {
    const r = await autoSync({ force: true })
    if (onDone) onDone(r)
  }, 4000)
}
