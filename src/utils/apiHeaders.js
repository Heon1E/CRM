import { supabase } from '../lib/supabase'

/**
 * `/api/*` 서버 함수에 보낼 머리글 — 로그인 토큰을 붙인다.
 *
 * 서버 함수(`api/_auth.js`)는 이 토큰으로 '로그인했고 관리자가 승인한 사람'인지 확인한 뒤에만
 * Gemini를 부른다. 토큰을 안 붙이면 401이 온다. 새로 `/api/…`를 부를 때도 이것을 쓸 것.
 */
export async function apiHeaders() {
  const { data } = await supabase.auth.getSession()
  const token = data?.session?.access_token
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}
