import React, { useEffect, useState, useCallback } from 'react'
import { RefreshCw, Loader2, Check, Link2 } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { useData } from '../contexts/DataContext'
import { callNotionSync, changedCrm } from '../services/notionSyncService'
import { showError, showSuccess, showConfirm } from '../utils/alert'

/**
 * 설정 > 노션 연동
 *
 * 노션 'IND 업무 관리 > 영업 일지'와 CRM 영업활동을 양쪽으로 맞춘다(api/_notionSync.js).
 * 처음 한 번은 **미리보기를 보고 관리자가 승인해야** 돈다. 그 뒤로는 앱을 열 때·활동을
 * 저장한 뒤·매일 아침 브리핑 전에 저절로 맞춘다. 이 화면은 상태를 보여주고, 급할 때
 * '지금 맞추기'를 누르는 자리다.
 */

const fmtTime = (iso) => {
    if (!iso) return '—'
    const d = new Date(iso)
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const ERROR_TEXT = {
    NO_TOKEN: '노션 연결 키가 아직 없습니다. 아래 순서대로 한 번만 넣어 주세요.',
    NO_MIGRATION: 'DB 준비가 안 됐습니다 (execution/sql/notion_sync.sql).',
    NO_SERVICE_KEY: '서버에 SUPABASE_SERVICE_ROLE_KEY가 없습니다.',
    NOT_INITIALIZED: '처음 맞추기를 아직 안 했습니다.',
    BUSY: '다른 기기에서 연동이 도는 중입니다. 잠시 뒤 다시 눌러 주세요.',
}

/** 결과 한 줄 — 0인 것은 빼고 적는다 */
const summary = (r) => {
    if (!r) return ''
    const parts = [
        r.linked && `짝 ${r.linked}건`,
        r.createdInCrm && `노션 → CRM ${r.createdInCrm}건`,
        r.createdInNotion && `CRM → 노션 ${r.createdInNotion}건`,
        r.updatedCrm && `CRM 고침 ${r.updatedCrm}건`,
        r.updatedNotion && `노션 고침 ${r.updatedNotion}건`,
        r.trashedCrm && `CRM 휴지통 ${r.trashedCrm}건`,
        r.trashedNotion && `노션 휴지통 ${r.trashedNotion}건`,
    ].filter(Boolean)
    return parts.length ? parts.join(' · ') : '바뀐 것 없음'
}

const NotionSyncPanel = () => {
    const { isAdmin, canWrite } = useAuth()
    const { refreshData } = useData()
    const [status, setStatus] = useState(null)
    const [preview, setPreview] = useState(null)
    const [busy, setBusy] = useState('')

    const load = useCallback(async () => {
        try { setStatus(await callNotionSync('status')) }
        catch (e) { setStatus({ error: e.code || 'FAIL', message: e.message }) }
    }, [])
    useEffect(() => { load() }, [load])

    const runPreview = async () => {
        setBusy('preview')
        try {
            const r = await callNotionSync('preview')
            if (r.error) await showError(ERROR_TEXT[r.error] || r.message || r.error)
            else setPreview(r)
        } catch (e) { await showError(e.message) }
        finally { setBusy('') }
    }

    /** 처음 맞추기·지금 맞추기 둘 다. 한 번에 20초까지라(함수 시간 한도) 남으면 이어서 부른다. */
    const runApply = async ({ initial = false } = {}) => {
        if (initial) {
            const ok = await showConfirm(
                `미리보기대로 맞춥니다.\n\n${summary(preview)}${preview?.newClients?.length ? `\n새 거래처(잠재고객) ${preview.newClients.length}곳` : ''}\n\n겹친 기록은 내용을 바꾸지 않고 짝만 잇습니다.`,
                '노션과 처음 맞추기', '맞추기')
            if (!ok) return
        }
        setBusy('apply')
        const total = {}
        try {
            for (let round = 0; round < 40; round++) {
                const r = await callNotionSync('apply', { initial })
                if (r.error) { await showError(ERROR_TEXT[r.error] || r.message || r.error); break }
                for (const k of ['linked', 'createdInCrm', 'createdInNotion', 'updatedCrm', 'updatedNotion', 'trashedCrm', 'trashedNotion']) {
                    total[k] = (total[k] || 0) + (r[k] || 0)
                }
                if (r.errors?.length) { await showError(`일부를 맞추지 못했습니다.\n${r.errors[0]}`); break }
                if (!r.more) {
                    await showSuccess(`노션과 맞췄습니다.\n${summary(total)}${r.warnings?.length ? `\n\n${r.warnings.slice(0, 3).join('\n')}` : ''}`)
                    break
                }
            }
            setPreview(null)
            if (changedCrm(total)) await refreshData()
        } catch (e) { await showError(e.message) }
        finally { setBusy(''); load() }
    }

    const initialized = status?.initialized
    const notConfigured = status && status.configured === false
    const last = status?.last_result

    return (
        <div className="win">
            <div className="win-title">
                <span><Link2 size={13} style={{ verticalAlign: -2, marginRight: 4 }} />노션 연동 — 영업 일지</span>
                <span className="meta">
                    {!status ? '확인 중…' : notConfigured ? '연결 전' : initialized ? `마지막 ${fmtTime(status.last_run_at)}` : '처음 맞추기 전'}
                </span>
            </div>

            <div style={{ padding: 14, fontSize: 13, lineHeight: 1.8, color: 'var(--text-secondary)' }}>
                {notConfigured && (
                    <>
                        <b style={{ color: 'var(--text-primary)' }}>노션 연결 키 넣기 (한 번만)</b>
                        <ol style={{ margin: '6px 0 10px', paddingLeft: 18 }}>
                            <li><b>notion.so/profile/integrations</b> → <b>새 API 통합</b> → 이름 'CRM' · 유형 '내부' → 저장</li>
                            <li>나온 <b>내부 통합 시크릿</b>(ntn_…)을 복사</li>
                            <li>Vercel → crm-dashboard → Settings → Environment Variables → 이름 <b>NOTION_TOKEN</b>, 값 붙여넣기 → 저장 후 다시 배포</li>
                            <li>노션 <b>IND 업무 관리</b> 페이지 오른쪽 위 ••• → <b>연결</b> → 'CRM' 추가</li>
                        </ol>
                    </>
                )}

                {status?.configured && !initialized && (
                    <>
                        <p style={{ margin: '0 0 8px' }}>
                            처음 한 번은 <b>무엇을 할지 먼저 보고</b> 맞춥니다. 같은 거래처·같은 날 기록은
                            내용을 바꾸지 않고 짝만 잇고, 한쪽에만 있는 것은 반대쪽에 새로 만듭니다.
                        </p>
                        {!preview ? (
                            <button className="tb-btn primary" onClick={runPreview} disabled={!!busy || !isAdmin}>
                                {busy === 'preview' ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} 미리보기
                            </button>
                        ) : (
                            <div className="statusbar" style={{ flexWrap: 'wrap', gap: 10, marginBottom: 8 }}>
                                <span>짝 잇기 <b>{preview.linked}</b></span>
                                <span>노션 → CRM <b>{preview.createdInCrm}</b></span>
                                <span>CRM → 노션 <b>{preview.createdInNotion}</b></span>
                                {preview.skipped?.length > 0 && <span>건너뜀 {preview.skipped.length} (사내 업무 등)</span>}
                            </div>
                        )}
                        {preview?.newClients?.length > 0 && (
                            <p style={{ margin: '4px 0 8px' }}>
                                CRM에 없어 <b>잠재고객으로 새로 만들 거래처 {preview.newClients.length}곳</b>: {preview.newClients.join(', ')}
                            </p>
                        )}
                        {preview && (
                            <button className="tb-btn primary" onClick={() => runApply({ initial: true })} disabled={!!busy}>
                                {busy === 'apply' ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} 이대로 맞추기
                            </button>
                        )}
                        {!isAdmin && <p style={{ margin: '8px 0 0' }}>처음 맞추기는 관리자만 할 수 있습니다.</p>}
                    </>
                )}

                {initialized && (
                    <>
                        <p style={{ margin: '0 0 8px' }}>
                            앱을 열 때 · 활동을 저장한 뒤 · 매일 아침 브리핑 전에 <b>저절로</b> 맞춥니다.
                            양쪽에서 같은 기록을 고쳤으면 <b>나중에 고친 쪽</b>이 남습니다.
                            지우면 반대쪽은 휴지통으로 갑니다.
                        </p>
                        {last && (
                            <p style={{ margin: '0 0 8px' }}>
                                마지막 결과: {last.error ? (ERROR_TEXT[last.error] || last.error) : summary(last)}
                                {last.errors?.length > 0 && <span style={{ color: 'var(--danger)' }}> · 오류 {last.errors.length}건</span>}
                            </p>
                        )}
                        <button className="tb-btn primary" onClick={() => runApply()} disabled={!!busy || !canWrite}>
                            {busy === 'apply' ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} 지금 맞추기
                        </button>
                    </>
                )}

                {status?.error && !notConfigured && (
                    <p style={{ margin: '8px 0 0', color: 'var(--danger)' }}>{ERROR_TEXT[status.error] || status.message}</p>
                )}
                {status && status.configured && status.migrated === false && (
                    <p style={{ margin: '8px 0 0', color: 'var(--danger)' }}>{ERROR_TEXT.NO_MIGRATION}</p>
                )}
            </div>
        </div>
    )
}

export default NotionSyncPanel
