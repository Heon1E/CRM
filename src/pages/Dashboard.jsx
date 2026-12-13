import React, { useState, useEffect, useMemo, lazy, Suspense } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import { useData } from '../contexts/DataContext'
import { useDashboardData } from '../hooks/useDashboardData'
import EditActivityModal from '../components/EditActivityModal'
/*
 * 매출 추정 패널만 **열 때 받는다.**
 *
 * 이 패널은 대시보드에서 유일하게 recharts를 쓴다(5MB 짜리 묶음이다).
 * 대시보드는 로그인 직후 바로 뜨는 화면이라 미리 넣어 두는데, 그 바람에
 * 차트 라이브러리까지 첫 화면에 딸려 왔다. 패널은 화면 아래쪽이고 계산도
 * 단추를 눌러야 도는 것이라, 조금 늦게 와도 아무도 기다리지 않는다.
 *
 * `Dashboard`와 `KPIWidget`은 recharts를 **import만 하고 차트를 하나도
 * 그리지 않고 있었다** — 'Weekly Revenue Trend'를 없앨 때 import가 남은 것이다.
 * 그것도 함께 걷어냈다.
 */
const RevenueForecastPanel = lazy(() => import('../components/RevenueForecastPanel'))
import ActivityTimeline from '../components/ActivityTimeline'
import { formatKoreanCurrency } from '../utils/formatters'
import { openFollowUps, ymd } from '../utils/followUps'

import SalesCoach from '../components/SalesCoach'
import KPIWidget from '../components/KPIWidget'
import { SALES_REP_OPTIONS, setStoredRep } from '../utils/salesRep'
import ScheduleCalendar from '../components/ScheduleCalendar'
import PullToRefresh from '../components/PullToRefresh'
import { growthLabel } from '../utils/growthClients'


const Dashboard = () => {
  const { activities, loading, refreshData, dashboardStats, clients } = useData()
  const {
    user,
    upcomingEvents,
    rawSalesData,
    totalClientsCount: repClientsCount,
    myAccounts,
    getUserSalesRep,
  } = useDashboardData()

  const navigate = useNavigate()
  const [editingActivityId, setEditingActivityId] = useState(null)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [lastRefreshed, setLastRefreshed] = useState(new Date())

  // Manual Refresh Handler
  const handleRefresh = async () => {
    if (isRefreshing) return
    try {
      setIsRefreshing(true)
      await refreshData()
      await new Promise(resolve => setTimeout(resolve, 300))
      setLastRefreshed(new Date())
    } catch (e) {
      console.error("Refresh failed", e)
    } finally {
      setIsRefreshing(false)
    }
  }

  // --- Pre-computed Data & Safe Access ---
  // DataContext(dashboardStats)와 useDashboardData가 각각 따로 데이터를 가져온다.
  // 앞쪽이 비어 상단 카드가 전부 0으로 보이는 일이 있어, 그럴 때는 이미 받아온
  // rawSalesData로 채운다. (근본적으로는 두 벌 조회를 하나로 합쳐야 한다)
  const fallback = useMemo(() => {
    if (!rawSalesData || rawSalesData.length === 0) return null
    const now = new Date()
    const y = now.getFullYear(), m = now.getMonth()
    const amount = (s) => Number(s.total_amount ?? s.totalAmount ?? 0) || 0
    const inMonth = (s, yy, mm) => {
      const d = new Date(s.sale_date || s.date || s.created_at)
      return d.getFullYear() === yy && d.getMonth() === mm
    }
    const thisMonth = rawSalesData.reduce((a, s) => a + (inMonth(s, y, m) ? amount(s) : 0), 0)
    const lastYearMonth = rawSalesData.reduce((a, s) => a + (inMonth(s, y - 1, m) ? amount(s) : 0), 0)
    const activeIds = new Set()
    rawSalesData.forEach((s) => {
      const d = new Date(s.sale_date || s.date || s.created_at)
      if (s.client_id && d >= new Date(y, m - 3, 1)) activeIds.add(s.client_id)
    })
    return {
      currentMonthSalesTotal: thisMonth,
      totalClientsCount: repClientsCount || new Set(rawSalesData.map((s) => s.client_id).filter(Boolean)).size,
      currentActiveClientsCount: activeIds.size,
      revenueYoY: lastYearMonth > 0 ? (((thisMonth / lastYearMonth) - 1) * 100).toFixed(1) : '0.0',
      clientGrowthVal: 0,
      aggregatedMonthlyTrend: [],
      topRevenueClients: [],
      topGrowthClients: []
    }
  }, [rawSalesData, repClientsCount])

  const stats = (dashboardStats && dashboardStats.totalClientsCount > 0)
    ? dashboardStats
    : (fallback || dashboardStats) || {
    currentMonthSalesTotal: 0,
    totalClientsCount: 0,
    currentActiveClientsCount: 0,
    currentChurnedCount: 0,
    revenueYoY: '0.0',
    clientGrowthVal: 0,
    aggregatedMonthlyTrend: [],
    topRevenueClients: [],
    topGrowthClients: []
  }

  const ytdRevenue = useMemo(() => {
    const y = new Date().getFullYear()
    return (rawSalesData || []).reduce((a, sale) => {
      const d = new Date(sale.sale_date || sale.date || sale.created_at)
      return d.getFullYear() === y ? a + (Number(sale.total_amount ?? sale.totalAmount ?? 0) || 0) : a
    }, 0)
  }, [rawSalesData])

  // 자료가 실제로 도착했는지. 이게 false면 숫자 대신 '—'를 보여준다.
  const dataReady = !loading && (rawSalesData?.length > 0 || clients?.length > 0)

  /*
   * 작년 같은 기간 — 1월 1일부터 **작년의 오늘 날짜까지**.
   * 작년 12월까지와 비교하면 매년 실적이 줄어든 것처럼 나온다(매출 추정의 ytdLastYear와 같은 규칙).
   */
  const ytdLastYear = useMemo(() => {
    const now = new Date()
    const y = now.getFullYear() - 1
    const end = ymd(new Date(y, now.getMonth(), now.getDate()))
    return (rawSalesData || []).reduce((a, sale) => {
      const s = String(sale.sale_date || sale.date || '').slice(0, 10)
      return s >= `${y}-01-01` && s <= end ? a + (Number(sale.total_amount ?? sale.totalAmount ?? 0) || 0) : a
    }, 0)
  }, [rawSalesData])
  const ytdGrowth = ytdLastYear > 0 ? (ytdRevenue / ytdLastYear - 1) * 100 : null

  /*
   * 노랑 띠 — '지금 여기를 보라'. 달력 옆 '하기로 한 것'과 **같은 함수·같은 인자**로 센다.
   * 두 곳의 숫자가 다르면 어느 쪽을 믿어야 할지 알 수 없다. 챙길 것이 없으면 띠를 띄우지 않는다
   * (노랑은 한 화면에 한둘이어야 눈에 들어온다).
   */
  const followUps = useMemo(() => {
    const names = new Map((clients || []).map((c) => [c.id, c.company]))
    return openFollowUps(activities || [], { today: ymd(new Date()), names })
  }, [activities, clients])

  const todayLabel = useMemo(() => {
    const n = new Date()
    return `${ymd(n)} (${'일월화수목금토'[n.getDay()]})`
  }, [])

  // 큰 숫자와 단위를 나눈다 — '146억 8,665' + '만원'. 단위는 작게, 숫자가 먼저 읽히게.
  const splitUnit = (v) => {
    const m = String(v).match(/^(.*?)(만원|원|곳)$/)
    return m ? [m[1], m[2]] : [String(v), '']
  }
  const pct = (v) => `${v > 0 ? '▲' : v < 0 ? '▼' : ''} ${Math.abs(v).toFixed(1)}%`

  const cells = useMemo(() => {
    const yoy = Number(stats?.revenueYoY)
    return [
      { label: '올해 누적 매출', value: formatKoreanCurrency(ytdRevenue),
        delta: ytdGrowth == null ? null : ytdGrowth, deltaText: ytdGrowth == null ? `${new Date().getFullYear()}년 1월~오늘` : `${pct(ytdGrowth)} 작년 같은 기간 대비` },
      { label: '이번 달 매출', value: formatKoreanCurrency(stats?.currentMonthSalesTotal || 0),
        delta: Number.isFinite(yoy) ? yoy : null, deltaText: Number.isFinite(yoy) ? `${pct(yoy)} 작년 같은 달 대비` : ' ' },
      { label: '최근 거래 거래처', value: `${(stats?.currentActiveClientsCount || 0).toLocaleString('ko-KR')}곳`, deltaText: '최근 3개월 주문' },
      // '전체 거래처'라고 적혀 있었지만 등록된 거래처 수(1,190여 곳)가 아니라 2023년 이후 매출이 있는 곳의 수다
      { label: '거래한 거래처', value: `${(stats?.totalClientsCount || 0).toLocaleString('ko-KR')}곳`, deltaText: `2023년 이후 · 내 담당 ${myAccounts?.length || 0}곳` },
    ]
  }, [stats, myAccounts, ytdRevenue, ytdGrowth])
  const lastUpdatedTime = lastRefreshed ? lastRefreshed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'N/A'


  /*
   * 당겨서 새로고침은 **상단바의 '새로고침' 단추와 같은 일**을 한다
   * (`handleRefresh`). 두 경로가 다른 일을 하면 어느 쪽이 맞는지 알 수 없다.
   * 데스크톱에서는 터치 이벤트가 없어 아무것도 걸리지 않는다.
   */
  return (
    <PullToRefresh onRefresh={handleRefresh}>
    <div className="dash-ps">
      {/* 노랑 띠 — 챙길 것이 있을 때만. 누르면 달력 옆 '하기로 한 것'으로 간다 */}
      {dataReady && (followUps.overdue.length > 0 || followUps.today.length > 0) && (
        <div className="dash-band" role="status">
          <span>
            {followUps.today.length > 0 && <>오늘 할 일 <b>{followUps.today.length}건</b></>}
            {followUps.today.length > 0 && followUps.overdue.length > 0 && ' · '}
            {followUps.overdue.length > 0 && <>기한 지난 할 일 <b>{followUps.overdue.length}건</b></>}
          </span>
          <button
            type="button"
            className="dash-band-btn"
            onClick={() => (document.getElementById('followups') || document.getElementById('dash-schedule'))?.scrollIntoView({
              // '동작 줄이기'를 켠 사람에게는 미끄러지지 않고 바로 간다
              behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
              block: 'start',
            })}
          >
            확인 →
          </button>
        </div>
      )}

      <div className="dash-body">
        <header className="dash-head">
          <h1>영업 현황 <span className="dash-date">· {todayLabel}</span></h1>
          <div className="dash-tools">
            <button className="tb-btn" onClick={handleRefresh} disabled={isRefreshing}>
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} /> 새로고침
            </button>
            {/* 여기서 고른 이름을 기기에 저장해 KPI·영업 코치·거래처 정렬이 모두 이 이름을
                기준으로 돈다. 고르지 않으면 '내 담당'이 하나도 안 잡혀 전부 0으로 나온다. */}
            <label className="dash-rep">
              담당
              <select value={getUserSalesRep || ''} onChange={(e) => setStoredRep(e.target.value || null)}>
                <option value="">전사 (내 담당 없음)</option>
                {SALES_REP_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          </div>
        </header>

        {/* 숫자 네 칸보다 **문장을 먼저** 둔다 — 무엇이 좋아졌고 나빠졌는지가 한 번에 읽힌다.
            자료가 오기 전에는 문장 대신 자리만 그린다(틀린 숫자보다 빈 자리가 낫다). */}
        {dataReady ? (
          <p className="dash-lede">
            올해 누적 매출은 <b>{formatKoreanCurrency(ytdRevenue)}</b>
            {ytdGrowth == null ? '입니다. ' : (
              <>으로 작년 같은 기간보다{' '}
                <b className={ytdGrowth >= 0 ? 'up' : 'down'}>{Math.abs(ytdGrowth).toFixed(1)}% {ytdGrowth >= 0 ? '늘었습니다' : '줄었습니다'}</b>.{' '}
              </>
            )}
            이번 달은 <b>{formatKoreanCurrency(stats?.currentMonthSalesTotal || 0)}</b>, 최근 3개월 동안 주문한 거래처는{' '}
            <b>{(stats?.currentActiveClientsCount || 0).toLocaleString('ko-KR')}곳</b>입니다.
          </p>
        ) : (
          <div className="dash-lede"><span className="skeleton" style={{ display: 'block', height: 18, width: '80%', borderRadius: 4 }} /></div>
        )}

        <div className="dash-grid">
          {cells.map((c) => {
            const [num, unit] = splitUnit(c.value)
            return (
              <div key={c.label} className="dash-cell stat-card">
                <div className="card-label">{c.label}</div>
                <div className="stat-value">
                  {dataReady ? <>{num}<small>{unit}</small></> : <span className="skeleton" style={{ display: 'block', height: 22, width: '70%', borderRadius: 4 }} />}
                </div>
                <div className={`card-label ${c.delta == null ? '' : c.delta >= 0 ? 'up' : 'down'}`}>
                  {dataReady ? c.deltaText : <span className="skeleton" style={{ display: 'block', height: 10, width: '45%', borderRadius: 3, marginTop: 4 }} />}
                </div>
              </div>
            )
          })}
        </div>

        {/* 일정 달력 + 영업 코치 — 매일 여는 화면이라 맨 위에 둔다.
            일정은 텔레그램으로 보낸 것이 바로 뜨고, 코치는 오늘 누구부터
            챙길지 거래처별 매출·접점을 함께 보고 정해 준다. */}
        <div id="dash-schedule" style={{ scrollMarginTop: 72 }} className="grid grid-cols-1 xl:grid-cols-[1.6fr_1fr] gap-x-8 gap-y-10">
          <ScheduleCalendar />
          <SalesCoach
            sales={rawSalesData}
            clients={clients}
            activities={activities}
            salesRepName={getUserSalesRep}
          />
        </div>

        {/* KPI Performance Tracker */}
        <div>
          <KPIWidget
            rawSalesData={rawSalesData}
            clients={clients}
            activities={activities}
            myAccounts={myAccounts}
            salesRepName={getUserSalesRep}
          />
        </div>

        <div>
          {/* 오는 동안 자리를 지킨다 — 갑자기 아래 내용이 밀려 올라가지 않게 */}
          <Suspense fallback={<div className="skeleton" style={{ height: 76, borderRadius: 8 }} />}>
            <RevenueForecastPanel />
          </Suspense>
        </div>

        {/* 아래 두 칸 — 크는 거래처와 최근 활동을 나란히. 예전에는 크는 거래처 표가
            반쪽만 쓰고 오른쪽 절반이 비어 있었고, 최근 활동은 그 아래 따로 한 줄을 차지했다. */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-8 gap-y-10 items-start">
          {/* 빠르게 크는 거래처 */}
          <div className="win">
            <div className="win-title">
              <span>빠르게 크는 거래처</span>
              <span className="meta">
                {new Date().getDate() <= 5 ? '지난달 · 그 전달 대비' : `이번 달 1~${new Date().getDate()}일 · 지난달 같은 날짜까지 대비`}
              </span>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="dgrid">
                <thead>
                  <tr>
                    <th className="seq" style={{ width: 36 }}>#</th>
                    <th style={{ minWidth: 160 }}>거래처</th>
                    <th style={{ minWidth: 110, textAlign: 'right' }}>월 매출</th>
                    <th style={{ minWidth: 80, textAlign: 'right' }}>성장률</th>
                  </tr>
                </thead>
                <tbody>
                  {(stats?.topGrowthClients || []).slice(0, 8).map((client, idx) => (
                    <tr key={idx}>
                      <td className="seq">{idx + 1}</td>
                      <td>{client.name}</td>
                      <td className="num">{formatKoreanCurrency(client.amount)}</td>
                      {/* 부호는 숫자에서 가져온다 — 예전에는 '+'를 박아 두어 '+-60%'가 떴다 */}
                      <td className="num" style={{
                        color: client.kind === 'new' ? 'var(--text-primary)' : 'var(--success)',
                        fontWeight: 600,
                      }}>
                        {growthLabel(client)}
                      </td>
                    </tr>
                  ))}
                  {(!stats?.topGrowthClients || stats.topGrowthClients.length === 0) && (
                    <tr><td colSpan={4} style={{ textAlign: 'center', padding: 18, color: 'var(--text-secondary)' }}>
                      {dataReady ? '해당하는 거래처가 없습니다.' : '불러오는 중…'}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 최근 활동 */}
          <div className="win">
            <div className="win-title">
              <span>최근 활동</span>
              <span className="meta">다녀온 기록</span>
            </div>
            <ActivityTimeline maxItems={5} />
            <div className="statusbar">
              <Link to="/activities" className="tap-box" style={{ color: 'var(--text-secondary)', padding: '0 4px' }}>전체 활동 보기 &rsaquo;</Link>
            </div>
          </div>

        </div>

        {/* 맨 아래 한 줄 — 지금 보는 숫자가 언제 것인지, 얼마나 받았는지 */}
        <footer className="dash-foot">
          <span><i className="dot" /> {dataReady ? `${lastUpdatedTime} 기준` : '불러오는 중…'}</span>
          <span>등록 거래처 {(clients?.length || 0).toLocaleString('ko-KR')}곳</span>
        </footer>

        <EditActivityModal
          isOpen={editingActivityId !== null}
          onClose={() => setEditingActivityId(null)}
          activityId={editingActivityId}
        />
      </div>
    </div>
    </PullToRefresh>
  )
}

export default Dashboard
