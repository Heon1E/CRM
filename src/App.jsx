import React, { lazy, Suspense } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import { AuthProvider, useAuth } from './contexts/AuthContext'
import { useDevAutoLogin } from './hooks/useDevAutoLogin'
import { DataProvider } from './contexts/DataContext'
import { BackgroundTaskProvider } from './contexts/BackgroundTaskContext'
import { I18nProvider } from './contexts/I18nContext'
import PageLoading from './components/PageLoading'
import RouteTransition from './components/RouteTransition'
import Layout from './components/Layout'
import Dashboard from './pages/Dashboard'

/* ---------------------------------------------------------------------------
   화면은 **열 때 받는다.**

   예전에는 전부 한 덩어리(2.3MB)로 묶여서, 대시보드만 보려 해도 견적서·지도·
   요금표까지 다 받아야 했다. 첫 화면이 그만큼 늦어진다.
   대시보드만 미리 넣고 나머지는 그 화면으로 갈 때 받는다.
--------------------------------------------------------------------------- */
const Clients = lazy(() => import('./pages/Clients'))
const ClientDetail = lazy(() => import('./pages/ClientDetail'))
const Activities = lazy(() => import('./pages/Activities'))
const Sales = lazy(() => import('./pages/Sales'))
const Receivables = lazy(() => import('./pages/Receivables'))
const Quotes = lazy(() => import('./pages/Quotes'))
const Statements = lazy(() => import('./pages/Statements'))
const PurchaseOrders = lazy(() => import('./pages/PurchaseOrders'))
const Products = lazy(() => import('./pages/Products'))
const Issues = lazy(() => import('./pages/Issues'))
const Settings = lazy(() => import('./pages/Settings'))
const PipelineBoard = lazy(() => import('./pages/PipelineBoard'))
/*
 * 모션 확인 화면 — 개발 서버 전용.
 * **`lazy()`를 가드 밖에 두면 안 된다.** 라우트만 감싸면 `import()`는 그대로
 * 남아 Rollup이 조각을 만들어 배포물에 싣는다(실측 3.12KB). 절대 불러오지
 * 않는 조각이라 해가 되진 않지만, 넣지 않기로 한 것이 들어가 있는 상태다.
 * 삼항 안에 두면 빌드 때 `false`로 접혀 통째로 지워진다.
 */
const MotionLab = import.meta.env.DEV ? lazy(() => import('./pages/MotionLab')) : null
const Login = lazy(() => import('./pages/Login'))
const Landing = lazy(() => import('./pages/Landing'))
const Pricing = lazy(() => import('./pages/Pricing'))
const Onboarding = lazy(() => import('./pages/Onboarding'))
const ShareProcessing = lazy(() => import('./pages/ShareProcessing'))
const Map = lazy(() => import('./pages/Map'))
const Calendar = lazy(() => import('./pages/Calendar'))
const MyAccounts = lazy(() => import('./pages/MyAccounts'))

import ErrorBoundary from './components/ErrorBoundary'

const DocumentTitleUpdater = () => {
  const location = useLocation()

  React.useEffect(() => {
    const path = location.pathname
    // 브라우저 탭에 뜨는 이름. 여러 탭을 띄워 두면 이것만 보고 고른다.
    const TITLES = {
      '/landing': '소개', '/pricing': '요금', '/login': '로그인',
      '/onboarding': '시작하기', '/': '대시보드', '/clients': '거래처',
      '/pipeline': '영업기회', '/sales': '매출', '/my-accounts': '내 담당',
      '/map': '지도', '/activities': '영업활동', '/calendar': '일정',
      '/products': '품목', '/issues': '이슈', '/settings': '설정',
      '/quotes': '견적서', '/statements': '거래명세서', '/purchase-orders': '발주서', '/receivables': '채권관리',
    }
    let title = '아이앤디 CRM'
    const sub = path.startsWith('/clients/') ? '거래처 상세' : TITLES[path]
    if (sub) title += ` | ${sub}`

    document.title = title
  }, [location])

  return null
}

/* 화면 조각을 받는 동안 보이는 자리 — 스켈레톤. `components/PageLoading.jsx` */

/**
 * 로그인해야 볼 수 있는 화면들.
 *
 * 예전에는 인증을 확인하지 않고 바로 그렸다. 배포 번들에 anon 키가 박혀 있고
 * RLS도 anon 전체 허용이라, **주소를 아는 사람은 누구나 거래처·매출·채권을
 * 전부 볼 수 있었다.** 이제 세션이 없으면 로그인 화면으로 보낸다.
 *
 * 개발 중에는 `.env.local`에 `VITE_DEV_AUTOLOGIN_ID`/`VITE_DEV_AUTOLOGIN_PW`를
 * 넣어 두면 자동으로 로그인한다 (`useDevAutoLogin`). **개발 서버에서만 동작하고
 * 배포 빌드에는 들어가지 않는다.**
 */
/**
 * 승인 대기 화면 — 로그인은 됐지만 관리자가 아직 역할을 올려 주지 않은 계정.
 *
 * 예전에는 로그인만 하면 화면 안으로 들어왔다. 자료는 DB(RLS)가 막아 텅 비어 보였지만
 * 메뉴·화면 구성은 그대로 보였다. **승인 전에는 화면 자체를 열지 않는다.**
 * 자료를 막는 본체는 여전히 DB다 — 이 화면은 안내일 뿐이고, 요청을 직접 보내도 RLS가 0행을 준다.
 */
const PendingApproval = ({ status, email, onSignOut }) => (
  <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, background: 'var(--bg-app)' }}>
    <div className="win" style={{ maxWidth: 420, width: '100%' }}>
      <div className="win-title"><span>{status === 'error' ? '계정을 확인하지 못했습니다' : '관리자 승인 대기 중'}</span></div>
      <div style={{ padding: 16, fontSize: 14, lineHeight: 1.7, color: 'var(--text-primary)' }}>
        {status === 'error' ? (
          <p>계정 권한을 확인하는 중에 문제가 생겼습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.</p>
        ) : (
          <p>
            <b>{String(email || '').replace(/@idibc\.local$/, '')}</b> 계정은 아직 승인되지 않았습니다.
            관리자가 권한을 열어 주면 쓸 수 있습니다.
          </p>
        )}
        <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
          {status === 'error' && (
            <button className="tb-btn primary" onClick={() => window.location.reload()}>다시 시도</button>
          )}
          <button className="tb-btn" onClick={onSignOut}>로그아웃</button>
        </div>
      </div>
    </div>
  </div>
)

const ProtectedRoutes = () => {
  const { user, loading, profileStatus, isApproved, signOut } = useAuth()
  const location = useLocation()

  useDevAutoLogin()

  if (loading) {
    return (
      <div style={{
        minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: 'var(--text-secondary)', fontSize: 13,
      }}>
        불러오는 중…
      </div>
    )
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />
  }

  // 역할을 확인하기 전에는 화면을 열지 않는다 — 확인 전에 그려 버리면 승인 안 된 계정에도 화면이 잠깐 보인다
  if (profileStatus === 'idle' || profileStatus === 'loading') {
    return (
      <div style={{
        minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: 'var(--text-secondary)', fontSize: 13,
      }}>
        권한 확인 중…
      </div>
    )
  }

  if (!isApproved) {
    return <PendingApproval status={profileStatus} email={user.email} onSignOut={signOut} />
  }

  return (
    <ErrorBoundary>
      <Layout>
        {/* 화면 묶음이 도착할 때까지 자리를 지킨다 */}
        <Suspense fallback={<PageLoading />}>
        {/* 앞으로 가면 오른쪽에서, 뒤로 가면 왼쪽에서 들어온다 */}
        <RouteTransition>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/clients" element={<Clients />} />
          <Route path="/clients/:id" element={<ClientDetail />} />
          <Route path="/activities" element={<Activities />} />
          <Route path="/sales" element={<Sales />} />
          <Route path="/receivables" element={<Receivables />} />
          <Route path="/quotes" element={<Quotes />} />
          <Route path="/statements" element={<Statements />} />
          <Route path="/purchase-orders" element={<PurchaseOrders />} />
          <Route path="/products" element={<Products />} />
          <Route path="/issues" element={<Issues />} />
          <Route path="/pipeline" element={<PipelineBoard />} />
          <Route path="/map" element={<Map />} />
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/share-processing" element={<ShareProcessing />} />
          <Route path="/my-accounts" element={<MyAccounts />} />
        </Routes>
        </RouteTransition>
        </Suspense>
      </Layout>
    </ErrorBoundary>
  )
}

function App() {
  return (
    <I18nProvider>
      <AuthProvider>
        <DataProvider>
          <BackgroundTaskProvider>
            <Router>
              <DocumentTitleUpdater />
              <Suspense fallback={<PageLoading />}>
              <Routes>
                <Route path="/landing" element={<Landing />} />
                <Route path="/pricing" element={<Pricing />} />
                <Route path="/onboarding" element={<Onboarding />} />
                <Route path="/login" element={<Login />} />
                {/*
                  모션 확인 화면 — 개발 서버에서만 존재한다.
                  `import.meta.env.DEV`가 false면 Vite가 이 가지를 통째로 지우므로
                  MotionLab 코드가 배포 산출물에 들어가지 않는다.
                */}
                {import.meta.env.DEV && <Route path="/__motion" element={<MotionLab />} />}
                <Route path="/*" element={<ProtectedRoutes />} />
              </Routes>
              </Suspense>
            </Router>
            <Toaster
              position="top-center"
              toastOptions={{
                duration: 4000,
                /* 저장할 때마다 뜨는 알림 — 예전엔 Oracle 파랑 막대 · 2px 모서리 ·
                   Noto Sans KR(담아 두지 않은 글꼴) · Tailwind 초록/빨강이었다.
                   앱 토큰(index.css)을 그대로 쓴다. */
                style: {
                  background: 'var(--bg-card)',
                  color: 'var(--ind-ink)',
                  boxShadow: 'var(--shadow-md)',
                  borderRadius: 'var(--radius-lg)',
                  fontSize: '14px',
                  fontWeight: 700,
                  fontFamily: 'var(--font-ui)',
                  padding: '10px 16px',
                  border: '1px solid var(--border)',
                  borderLeft: '4px solid var(--accent)',
                  maxWidth: '450px'
                },
                success: {
                  iconTheme: {
                    primary: 'var(--success)',
                    secondary: '#ffffff',
                  },
                  style: {
                    borderLeft: '4px solid var(--success)',
                  },
                },
                error: {
                  iconTheme: {
                    primary: 'var(--danger)',
                    secondary: '#ffffff',
                  },
                  style: {
                    borderLeft: '4px solid var(--danger)',
                  },
                },
              }}
            />
          </BackgroundTaskProvider>
        </DataProvider>
      </AuthProvider>
    </I18nProvider>
  )
}

export default App

