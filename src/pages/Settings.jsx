import React, { useState, useEffect } from 'react'
import { Plus, Edit, Trash2, Download, RefreshCw, TriangleAlert } from 'lucide-react'
import { useData } from '../contexts/DataContext'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'
import AddProductModal from '../components/AddProductModal'
import EditProductModal from '../components/EditProductModal'
import ProductExcelUpload from '../components/ProductExcelUpload'
import ClientExcelUpload from '../components/ClientExcelUpload'
import SalesExcelUpload from '../components/SalesExcelUpload'
import ErpScreenshotImport from '../components/ErpScreenshotImport'
import InboxPanel from '../components/InboxPanel'
import ProductImages from '../components/ProductImages'
import UserAdmin from '../components/UserAdmin'
import CompanyProfilePanel from '../components/CompanyProfilePanel'
import ContactImport from '../components/ContactImport'
import NotionSyncPanel from '../components/NotionSyncPanel'
import TrashAndAudit from '../components/TrashAndAudit'
import { showSuccess, showError, showConfirm, showWarning } from '../utils/alert'

const ROLE_LABEL = { admin: '관리자', sales: '영업', viewer: '조회 전용' }
import { exportClientsToExcel } from '../utils/excelExport'
import { exportSalesToExcel } from '../utils/excelExport'

const DEMO_USER_ID = '00000000-0000-0000-0000-000000000000'

// --- UI Components ---
const Panel = ({ title, children, className = "" }) => (
  <div className={`oem-panel ${className} mb-6`}>
    <div className="oem-panel-header">
      <div className="flex items-center gap-2">
        <span className="text-[10px] text-oem-text-secondary">▼</span>
        <span>{title}</span>
      </div>
    </div>
    <div className="oem-panel-content p-4">
      {children}
    </div>
  </div>
)

const Settings = () => {
  const { products, clients, sales, deleteProduct, loading, registerMissingProductsFromSales } = useData()
  const { user, role } = useAuth()
  const [activeTab, setActiveTab] = useState('general') // 'general' or 'products'
  const [editingProductId, setEditingProductId] = useState(null)
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [settingsLoading, setSettingsLoading] = useState(true)

  // 설정 상태
  const [settings, setSettings] = useState({
    company_name: '',
    email: '',
    email_notification: true,
    new_client_notification: true,
    sales_goal_notification: false,
  })

  // Supabase에서 설정 불러오기
  useEffect(() => {
    if (!user) {
      setSettingsLoading(false)
      return
    }

    const loadSettings = async () => {
      // [수정] 데모 사용자일 경우 DB 연동 스킵 (FK 에러 방지)
      if (user.id === DEMO_USER_ID) {
        setSettings({
          company_name: '아이앤디 주식회사',
          email: 'demo@example.com',
          email_notification: true,
          new_client_notification: true,
          sales_goal_notification: false,
        })
        setSettingsLoading(false)
        return
      }

      try {
        // 먼저 데이터 조회 시도
        const { data, error } = await supabase
          .from('settings')
          .select('*')
          .eq('user_id', user.id)
          .maybeSingle()

        if (error) {
          console.warn('⚠️ [loadSettings] 설정 조회 실패 (기본값 사용):', error.message)
          setSettingsLoading(false)
          return
        }

        if (data) {
          setSettings({
            company_name: data.company_name || '',
            email: data.email || '',
            email_notification: data.email_notification !== false,
            new_client_notification: data.new_client_notification !== false,
            sales_goal_notification: data.sales_goal_notification === true,
          })
        } else {
          // 데이터가 없으면 기본값 INSERT 시도
          const defaultSettings = {
            user_id: user.id,
            company_name: '아이앤디 주식회사',
            email: '',
            email_notification: true,
            new_client_notification: true,
            sales_goal_notification: false,
          }

          const { data: insertData, error: insertError } = await supabase
            .from('settings')
            .insert([defaultSettings])
            .select()
            .single()

          if (insertError) {
            // 409 Conflict 또는 23505 Unique Violation은 무시 (이미 존재함)
            if (insertError.code === '23505' || insertError.status === 409) {
              console.log('ℹ️ [loadSettings] 기본 설정이 이미 존재합니다. (Insert Skipped)')
            } else if (insertError.code === '42501' || /row-level security/i.test(insertError.message || '')) {
              /*
               * `settings` 표에 쓰기 정책이 없다. RLS를 닫을 때 업무 표 16개만
               * 열어 줬는데 이 표가 빠졌다. **막혀도 화면은 기본값으로 돈다** —
               * 알림 켜고 끄는 개인 설정이라 업무를 막지 않는다.
               * 콘솔에 붉은 오류로 남기면 진짜 고장으로 읽히므로 한 번만 알린다.
               * 고치려면 execution/sql/settings_rls.sql 을 실행한다.
               */
              if (!window.__settingsRlsWarned) {
                window.__settingsRlsWarned = true
                console.warn('[설정] 개인 설정을 저장할 수 없습니다 (RLS). 기본값으로 표시합니다. execution/sql/settings_rls.sql 참고')
              }
            } else {
              console.error('❌ [loadSettings] 기본 설정 생성 실패:', insertError)
            }

            // UI는 기본값으로 표시
            setSettings({
              company_name: '아이앤디 주식회사',
              email: '',
              email_notification: true,
              new_client_notification: true,
              sales_goal_notification: false,
            })
          } else {
            setSettings({
              company_name: insertData.company_name || '아이앤디 주식회사',
              email: insertData.email || '',
              email_notification: insertData.email_notification !== false,
              new_client_notification: insertData.new_client_notification !== false,
              sales_goal_notification: insertData.sales_goal_notification === true,
            })
          }
        }
      } catch (error) {
        console.error('❌ [loadSettings] 예외 발생:', error)
      } finally {
        setSettingsLoading(false)
      }
    }

    loadSettings()
  }, [user])

  // 저장 핸들러 (Update First Strategy)
  const handleSave = async () => {
    if (!user) {
      await showWarning('Login required.')
      return
    }

    // [수정] 데모 사용자일 경우 DB 저장 흉내 (FK 에러 방지)
    if (user.id === DEMO_USER_ID) {
      setSettingsLoading(true)
      await new Promise(resolve => setTimeout(resolve, 500)) // Fake network delay
      window.dispatchEvent(new Event('settingsUpdated'))
      await showSuccess('Configuration saved locally (Demo Mode).')
      setSettingsLoading(false)
      return
    }

    try {
      setSettingsLoading(true)

      const payload = {
        user_id: user.id,
        company_name: settings.company_name || null,
        email: settings.email || null,
        email_notification: settings.email_notification,
        new_client_notification: settings.new_client_notification,
        sales_goal_notification: settings.sales_goal_notification,
        updated_at: new Date().toISOString()
      }

      // 1. 무조건 Update 먼저 시도 (User ID 기준)
      const { data: updatedData, error: updateError } = await supabase
        .from('settings')
        .update(payload)
        .eq('user_id', user.id)
        .select()

      if (updateError) throw updateError

      // 2. 업데이트된 행이 없다면? -> Insert 시도
      if (!updatedData || updatedData.length === 0) {
        console.log('ℹ️ [handleSave] 업데이트 대상 없음. 신규 생성(Insert) 시도...')
        const { error: insertError } = await supabase
          .from('settings')
          .insert([payload])

        if (insertError) {
          if (insertError.code === '23505' || insertError.status === 409) {
            console.log('ℹ️ [handleSave] Insert 중 중복 발견. 이미 저장된 것으로 간주.')
          } else {
            throw insertError
          }
        }
      }

      // 회사명 변경 시 전역 상태 업데이트를 위한 이벤트 발생
      window.dispatchEvent(new Event('settingsUpdated'))
      await showSuccess('Configuration saved successfully.')
    } catch (error) {
      console.error('설정 저장 오류:', error)
      await showError('Failed to save configuration. Please try again.')
    } finally {
      setSettingsLoading(false)
    }
  }

  // 취소 핸들러 (Supabase에서 다시 불러오기)
  const handleCancel = async () => {
    if (!user) return

    // 데모 사용자 처리
    if (user.id === DEMO_USER_ID) {
      setSettings({
        company_name: '아이앤디 주식회사',
        email: 'demo@example.com',
        email_notification: true,
        new_client_notification: true,
        sales_goal_notification: false,
      })
      return
    }

    try {
      setSettingsLoading(true)
      const { data, error } = await supabase
        .from('settings')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle()

      if (error && error.code !== 'PGRST116') {
        console.error('설정 불러오기 오류:', error)
      } else if (data) {
        setSettings({
          company_name: data.company_name || '',
          email: data.email || '',
          email_notification: data.email_notification !== false,
          new_client_notification: data.new_client_notification !== false,
          sales_goal_notification: data.sales_goal_notification === true,
        })
      } else {
        // 데이터가 없으면 기본값으로 리셋
        setSettings({
          company_name: '',
          email: '',
          email_notification: true,
          new_client_notification: true,
          sales_goal_notification: false,
        })
      }
    } catch (error) {
      console.error('설정 불러오기 예외:', error)
    } finally {
      setSettingsLoading(false)
    }
  }

  const handleDelete = async (id) => {
    const confirmed = await showConfirm(
      '이 제품 정보가 영구적으로 삭제되며, 관련된 계약 단가 정보도 함께 삭제됩니다.',
      '정말 삭제하시겠습니까?',
      '삭제',
      '취소'
    )
    if (confirmed) {
      try {
        await deleteProduct(id)
        await showSuccess('제품이 삭제되었습니다.')
      } catch (error) {
        console.error('제품 삭제 오류:', error)
        await showError('제품 삭제 중 오류가 발생했습니다.')
      }
    }
  }


  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen bg-oem-bg-app">
        <div className="text-oem-text-secondary text-sm">설정을 불러오는 중…</div>
      </div>
    )
  }

  return (
    <div className="bg-oem-bg-app p-6 text-oem-text-primary">
      <div className="max-w-[1200px] mx-auto space-y-6">

        {/* Page Header */}
        <div className="flex items-center justify-between border-b border-oem-border pb-3">
          <div>
            {/* 예전엔 'ADMIN_MODE'라고 박아 두었다. 실제 권한과 무관한 장식이라
                관리자가 아닌데도 관리자처럼 보여 혼동을 줬다. 진짜 권한을 보여준다. */}
            <h1 className="text-xl font-bold tracking-tight text-oem-blue flex items-center gap-2">
              설정
              <span className="text-[11px] bg-oem-bg-header text-oem-text-secondary px-2 py-0.5 rounded-full font-normal">
                {ROLE_LABEL[role] || '권한 확인 중'}
              </span>
            </h1>
            <p className="text-[11px] text-oem-text-secondary mt-1">
              회사 정보, 알림, 품목·거래처 일괄 등록을 관리합니다.
            </p>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-oem-border mb-4">
          <button
            onClick={() => setActiveTab('general')}
            className={`px-4 py-2 text-xs font-bold transition-colors border-b-2 ${activeTab === 'general'
              ? 'border-oem-blue text-oem-blue'
              : 'border-transparent text-oem-text-secondary hover:text-oem-text-primary'
              }`}
          >
            일반
          </button>
          <button
            onClick={() => setActiveTab('products')}
            className={`px-4 py-2 text-xs font-bold transition-colors border-b-2 ${activeTab === 'products'
              ? 'border-oem-blue text-oem-blue'
              : 'border-transparent text-oem-text-secondary hover:text-oem-text-primary'
              }`}
          >
            품목 관리
          </button>
        </div>

        {/* Content Area */}
        <div className="animate-fade-in">
          {activeTab === 'general' && (
            <>
              <Panel title="회사 정보">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-4xl">
                  <div>
                    <label className="block text-[13px] font-bold text-oem-text-secondary mb-1.5 uppercase">회사명</label>
                    <input
                      type="text"
                      value={settings.company_name}
                      onChange={(e) => setSettings({ ...settings, company_name: e.target.value })}
                      className="w-full px-3 py-2 text-sm border border-oem-border rounded-sm focus:border-oem-blue outline-none transition-colors placeholder:text-gray-500"
                      placeholder="예) 아이앤디"
                    />
                  </div>
                  <div>
                    <label className="block text-[13px] font-bold text-oem-text-secondary mb-1.5 uppercase">대표 이메일</label>
                    <input
                      type="email"
                      value={settings.email}
                      onChange={(e) => setSettings({ ...settings, email: e.target.value })}
                      className="w-full px-3 py-2 text-sm border border-oem-border rounded-sm focus:border-oem-blue outline-none transition-colors placeholder:text-gray-500"
                      placeholder="alert@idibc.kr"
                    />
                  </div>
                </div>
              </Panel>

              <Panel title="알림">
                <div className="space-y-3 max-w-lg">
                  <label className="flex items-center gap-3 p-3 border border-oem-border rounded-sm hover:border-oem-blue/50 transition-colors cursor-pointer bg-white">
                    <input
                      type="checkbox"
                      checked={settings.email_notification}
                      onChange={(e) => setSettings({ ...settings, email_notification: e.target.checked })}
                      className="rounded-sm border-gray-300 text-oem-blue focus:ring-oem-blue"
                    />
                    <span className="text-sm font-medium">이메일 알림 받기</span>
                  </label>
                  <label className="flex items-center gap-3 p-3 border border-oem-border rounded-sm hover:border-oem-blue/50 transition-colors cursor-pointer bg-white">
                    <input
                      type="checkbox"
                      checked={settings.new_client_notification}
                      onChange={(e) => setSettings({ ...settings, new_client_notification: e.target.checked })}
                      className="rounded-sm border-gray-300 text-oem-blue focus:ring-oem-blue"
                    />
                    <span className="text-sm font-medium">새 거래처가 등록되면 알림</span>
                  </label>
                  <label className="flex items-center gap-3 p-3 border border-oem-border rounded-sm hover:border-oem-blue/50 transition-colors cursor-pointer bg-white">
                    <input
                      type="checkbox"
                      checked={settings.sales_goal_notification}
                      onChange={(e) => setSettings({ ...settings, sales_goal_notification: e.target.checked })}
                      className="rounded-sm border-gray-300 text-oem-blue focus:ring-oem-blue"
                    />
                    <span className="text-sm font-medium">매출 목표를 달성하면 알림</span>
                  </label>
                </div>
              </Panel>

              <Panel title="자료 일괄 등록">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="bg-oem-bg-app p-4 rounded-sm border border-oem-border">
                    <h3 className="text-sm font-bold text-oem-text-primary mb-2 flex items-center gap-2">
                      거래처 일괄 등록
                    </h3>
                    <p className="text-[11px] text-oem-text-secondary mb-4">
                      엑셀·CSV를 올리면 거래처가 한꺼번에 등록됩니다. 담당자 칸이 있으면 함께 들어갑니다.
                    </p>
                    <ClientExcelUpload />
                  </div>
                  <div className="bg-oem-bg-app p-4 rounded-sm border border-oem-border">
                    <h3 className="text-sm font-bold text-oem-text-primary mb-2 flex items-center gap-2">
                      매출 일괄 등록
                    </h3>
                    <p className="text-[11px] text-oem-text-secondary mb-4">
                      엑셀로 매출을 올립니다. 같은 기간을 다시 올려도 대사를 거쳐 중복이 생기지 않습니다.
                    </p>
                    <SalesExcelUpload />
                  </div>
                </div>

                {/* ERP 화면을 캡처해서 그대로 넣는 경로.
                    매출은 엑셀과 같은 대사(useSalesImport)를 타므로 중복되지 않는다. */}
                <div className="mt-6">
                  <ErpScreenshotImport />
                </div>

                {/* 텔레그램 봇이 담아둔 항목. 매출은 여기서도 대사를 거쳐 반영된다. */}
                <div className="mt-6">
                  <InboxPanel />
                </div>

                {/* 견적서에 나갈 품목·악세서리 사진 */}
                <div className="mt-6">
                  <ProductImages />

                  {/* 계정·권한 — 관리자만 내용이 보인다 */}
                  {/* 휴대폰 연락처 가져오기 — 번호는 휴대폰에서만 온다 */}
                  <div style={{ marginTop: 12 }}>
                    <ContactImport />
                  </div>

                  {/* 노션 영업 일지 연동 — 어디에 적어도 양쪽에 남는다 */}
                  <div style={{ marginTop: 12 }}>
                    <NotionSyncPanel />
                  </div>

                  {/* 회사 정보 · 문서 안내문구 — 견적서·발주서에 나가는 값 */}
                  <div style={{ marginTop: 12 }}>
                    <CompanyProfilePanel />
                  </div>

                  <div style={{ marginTop: 12 }}>
                    <UserAdmin />
                  </div>

                  {/* 휴지통 · 변경 이력 — 지운 것을 되돌릴 수 있어야 한다 */}
                  <div style={{ marginTop: 12 }}>
                    <TrashAndAudit />
                  </div>
                </div>
              </Panel>

              <Panel title="내보내기 · 정리">
                <div className="space-y-6">
                  {/* Export Section */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-white p-4 border border-oem-border rounded-sm flex items-center justify-between">
                      <div>
                        <h4 className="text-sm font-bold text-oem-text-primary">거래처 내려받기</h4>
                        <p className="text-[10px] text-oem-text-secondary mt-1">등록된 거래처를 엑셀로 내려받습니다.</p>
                      </div>
                      <button
                        onClick={async () => {
                          try {
                            setSettingsLoading(true)
                            /* **다시 조회하지 않는다.** 예전에는 여기서
                               `select('*')`를 새로 던졌는데 `.range()`가 없어
                               **1,000곳에서 잘렸고**(거래처는 1,167곳이다)
                               휴지통에 든 것도 함께 나갔다. 앱이 이미 들고 있는
                               것을 쓴다 — 매출을 함께 넘겨 최근거래일·누적매출을
                               실제 값으로 적는다. */
                            const rows = [...(clients || [])].sort((a, b) =>
                              String(a.company || '').localeCompare(String(b.company || ''), 'ko'))
                            if (!rows.length) { await showWarning('내보낼 거래처가 없습니다.'); return }
                            exportClientsToExcel(rows, sales || [])
                            showSuccess(`거래처 ${rows.length.toLocaleString()}곳을 엑셀로 내려받았습니다.`)
                          } catch (e) {
                            showError('엑셀 내려받기에 실패했습니다.')
                          } finally { setSettingsLoading(false) }
                        }}
                        className="oem-btn-secondary flex items-center gap-2 px-3 py-1.5"
                      >
                        <Download className="w-4 h-4" /> 엑셀 내리기
                      </button>
                    </div>

                    <div className="bg-white p-4 border border-oem-border rounded-sm flex items-center justify-between">
                      <div>
                        <h4 className="text-sm font-bold text-oem-text-primary">매출 내려받기</h4>
                        <p className="text-[10px] text-oem-text-secondary mt-1">전체 매출 이력을 내려받습니다.</p>
                      </div>
                      <button
                        onClick={async () => {
                          try {
                            setSettingsLoading(true)
                            const { data, error } = await supabase.from('sales').select('*').order('sale_date', { ascending: false })
                            if (error) throw error
                            exportSalesToExcel(data)
                            showSuccess('Sales journal exported successfully.')
                          } catch (e) {
                            showError('Export failed.')
                          } finally { setSettingsLoading(false) }
                        }}
                        className="oem-btn-secondary flex items-center gap-2 px-3 py-1.5"
                      >
                        <Download className="w-4 h-4" /> 엑셀 내리기
                      </button>
                    </div>
                  </div>

                  {/* Maintenance Section */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-oem-border">
                    <div className="bg-oem-bg-app p-4 border border-oem-border rounded-sm">
                      <h4 className="text-sm font-bold text-amber-800 mb-2 flex items-center gap-2">
                        <RefreshCw className="w-4 h-4" /> 품목 동기화
                      </h4>
                      <p className="text-[10px] text-oem-text-secondary mb-3">
                        매출에 있는데 품목 목록에 없는 것을 찾아 등록하고, 매출에 품목 번호를 채웁니다.
                      </p>
                      <button
                        onClick={async () => {
                          if (settingsLoading) return
                          setSettingsLoading(true)
                          try {
                            const { count, updatedSales } = await registerMissingProductsFromSales()
                            let msg = ''
                            if (count > 0) msg += `${count} products registered. `
                            if (updatedSales > 0) msg += `${updatedSales} sales records linked. `
                            if (!msg) msg = 'All products are already synchronized.'
                            await showSuccess(msg)
                          } catch (err) {
                            showError('Sync failed.')
                          } finally {
                            setSettingsLoading(false)
                          }
                        }}
                        className="oem-btn-secondary w-full justify-center"
                        disabled={settingsLoading}
                      >
                        동기화 실행
                      </button>
                    </div>

                    {/*
                      * **'전체 삭제' 단추를 없앴다.**
                      *
                      * 이 자리에 `clients` · `sales` · `activities` · `client_contacts`를
                      * `.delete()`로 **진짜 지우는** 단추가 있었다. 확인 창 한 번이면
                      * 매출 15,221행 · 거래처 1,150곳 · 활동 265건 · 연락처 585명이
                      * 되돌릴 방법 없이 사라진다. 설명은 영어였고
                      * ("Permanently delete ALL client data…") 엑셀을 올리러 오는
                      * 화면 안, '동기화 실행' 바로 아래에 있었다.
                      *
                      * 저장소의 규칙과 정면으로 어긋난다 — **"지우기는 '표시'다.
                      * 거래처 하나를 잘못 누르면 그 회사의 매출이 통째로 사라지고
                      * 되돌릴 방법이 없었다. 지금은 deleted_at만 채운다."**
                      * 초기 개발 때 만든 것이 그대로 남아 있던 것으로 보인다.
                      *
                      * 3년치 실제 자료가 든 CRM에서 이것을 누를 이유가 없다.
                      * 한 건씩 지우는 길은 이미 있고 되돌릴 수도 있다.
                      */}
                    <div className="bg-oem-grey-light p-4 border border-oem-border rounded-sm">
                      <h4 className="text-sm font-bold mb-2 flex items-center gap-2">
                        <TriangleAlert className="w-4 h-4" style={{ color: 'var(--warning)' }} /> 자료 지우기
                      </h4>
                      <p className="text-xs text-[color:var(--text-secondary)] leading-relaxed">
                        거래처·매출을 <b>한꺼번에 지우는 단추는 없앴습니다.</b> 실수로 한 번 누르면
                        3년치 자료가 되돌릴 수 없이 사라지기 때문입니다.
                        <br />
                        지울 것은 각 화면에서 한 건씩 지웁니다. 지운 것은 아래
                        <b> 휴지통 · 변경 이력</b>에 남아 되살릴 수 있습니다.
                      </p>
                    </div>
                  </div>
                </div>
              </Panel>

              <div className="flex justify-end gap-3 mt-6 border-t border-oem-border pt-4">
                <button
                  onClick={handleCancel}
                  className="oem-btn-secondary px-4 py-2"
                  disabled={settingsLoading}
                >
                  되돌리기
                </button>
                <button
                  onClick={handleSave}
                  className="oem-btn-primary px-6 py-2"
                  disabled={settingsLoading}
                >
                  {settingsLoading ? '저장 중…' : '설정 저장'}
                </button>
              </div>
            </>
          )}

          {activeTab === 'products' && (
            <>
              <div className="flex justify-end gap-2 mb-4">
                <ProductExcelUpload />
                <button
                  onClick={() => setIsAddModalOpen(true)}
                  className="oem-btn-primary flex items-center gap-2 px-3 py-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>품목 추가</span>
                </button>
              </div>

              <div className="bg-white border border-oem-border rounded-sm overflow-hidden shadow-sm">
                <div className="overflow-x-auto">
                  <table className="oem-table min-w-full">
                    <thead>
                      <tr>
                        <th className="pl-4 text-left">품목명</th>
                        <th className="text-left w-[20%]">종류</th>
                        <th className="text-left w-[20%]">규격</th>
                        <th className="text-center w-[150px]">관리</th>
                      </tr>
                    </thead>
                    <tbody>
                      {products.length > 0 ? (
                        products.map((product) => (
                          <tr key={product.id}>
                            <td className="pl-4 font-bold text-[12px] text-oem-text-primary">{product.name || '-'}</td>
                            <td className="text-[11px] text-oem-text-secondary">{product.type || '-'}</td>
                            <td className="text-[11px] text-oem-text-secondary">{product.standard || '-'}</td>
                            <td className="text-center">
                              <div className="flex items-center justify-center gap-2">
                                <button
                                  onClick={() => setEditingProductId(product.id)}
                                  className="p-1 hover:bg-gray-100 rounded text-oem-blue transition-colors"
                                  title="수정" aria-label="품목 수정"
                                >
                                  <Edit className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  onClick={() => handleDelete(product.id)}
                                  className="p-1 hover:bg-gray-100 rounded text-[color:var(--danger)] transition-colors"
                                  title="삭제" aria-label="품목 삭제"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan="4" className="py-8 text-center text-sm text-oem-text-secondary">
                            등록된 품목이 없습니다
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Modals */}
              <AddProductModal
                isOpen={isAddModalOpen}
                onClose={() => setIsAddModalOpen(false)}
              />
              <EditProductModal
                isOpen={editingProductId !== null}
                onClose={() => setEditingProductId(null)}
                productId={editingProductId}
              />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default Settings
