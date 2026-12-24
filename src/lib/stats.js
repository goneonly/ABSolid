// 기록 통계 계산 — 리더보드 순위, 기간, 주간 리포트 요약 (화면과 분리한 순수 함수)
import { t } from './i18n.js'
import { todayKey, computeStreak, lastNDays } from './storage.js'

// 'YYYY-MM-DD' 를 그 날짜 자정(기기 시간대)으로
function parseKey(key) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}

// 'YYYY-MM-DD' 를 'MM.DD' 로 (화면 표시용)
export const shortDate = (key) => key.slice(5).replace('-', '.')

// 날짜 키 범위의 일수 (양 끝 포함)
export function daysInRange(startKey, endKey) {
  return Math.round((parseKey(endKey) - parseKey(startKey)) / 86400000) + 1
}

// 그 주의 월요일 자정
export function mondayOf(d) {
  const x = new Date(d)
  const day = x.getDay() // 0=일 … 6=토
  x.setDate(x.getDate() - (day === 0 ? 6 : day - 1))
  x.setHours(0, 0, 0, 0)
  return x
}

// start 부터 n일의 날짜 키
function keysFrom(start, n) {
  const out = []
  const d = new Date(start)
  for (let i = 0; i < n; i++) {
    out.push(todayKey(d))
    d.setDate(d.getDate() + 1)
  }
  return out
}

// ── 리더보드 ─────────────────────────────────
// 직접 설정으로 볼 수 있는 가장 긴 기간 (윤년 1년). 서버 한도(server/validate.js)와 같아야 하고, 테스트가 확인함
export const MAX_RANGE_DAYS = 366

const daysBefore = (date, n) => {
  const d = new Date(date)
  d.setDate(d.getDate() - n)
  return todayKey(d)
}

// 직접 설정으로 고른 [시작키, 끝키]: 비워 두면 최근 7일, 시작, 끝이 뒤바뀌면 바로잡음 (최대 기간으로 줄이기 전)
function chosenRange(customStart, customEnd, today) {
  const a = customStart || daysBefore(today, 6)
  const b = customEnd || todayKey(today)
  return a <= b ? [a, b] : [b, a]
}

// 고른 기간이 최대 기간을 넘어 getRange 가 줄였는지 (화면 안내용)
export function isRangeShortened(customStart, customEnd, today = new Date()) {
  return daysInRange(...chosenRange(customStart, customEnd, today)) > MAX_RANGE_DAYS
}

// 기간 표시: '10.12 ~ 10.15', 해가 바뀌면 '2025.12.24 ~ 2026.12.24'
export function rangeLabel(startKey, endKey) {
  const sameYear = startKey.slice(0, 4) === endKey.slice(0, 4)
  const show = (key) => (sameYear ? shortDate(key) : key.replaceAll('-', '.'))
  return `${show(startKey)} ~ ${show(endKey)}`
}

// 기간의 [시작키, 끝키] (week: 이번 주 월요일~오늘, month: 1일~오늘, 30d: 최근 30일, custom: 직접 설정)
export function getRange(period, customStart, customEnd, today = new Date()) {
  const end = todayKey(today)
  if (period === 'week') return [todayKey(mondayOf(today)), end]
  if (period === 'month') return [`${end.slice(0, 8)}01`, end]
  if (period === '30d') return [daysBefore(today, 29), end]
  // custom: 고른 기간이 최대 기간을 넘으면 시작일을 당김
  const [from, to] = chosenRange(customStart, customEnd, today)
  return daysInRange(from, to) <= MAX_RANGE_DAYS ? [from, to] : [daysBefore(parseKey(to), MAX_RANGE_DAYS - 1), to]
}

// 직전 동일 길이 기간 (순위 변동 비교용)
export function getPrevRange(startKey, endKey) {
  const days = daysInRange(startKey, endKey)
  const pe = parseKey(startKey)
  pe.setDate(pe.getDate() - 1)
  const ps = new Date(pe)
  ps.setDate(ps.getDate() - (days - 1))
  return [todayKey(ps), todayKey(pe)]
}

// 인증 횟수로 순위 매기기 (동점은 같은 순위, 같은 횟수면 이름순)
// dateSets: { memberId: ['YYYY-MM-DD', …] } / 내 기록은 로컬 기록으로 보충 (서버 동기화 지연 대비)
export function rankRows(members, dateSets, myId, records, startKey, endKey) {
  const rows = members.map((m) => {
    const set = new Set(dateSets[m.id] || [])
    if (m.id === myId && records) {
      for (const [k, v] of Object.entries(records)) {
        if (v?.completed && k >= startKey && k <= endKey) set.add(k)
      }
    }
    return { ...m, count: set.size }
  })
  rows.sort((a, b) => b.count - a.count || String(a.name ?? '').localeCompare(String(b.name ?? '')))
  let rank = 0
  let prevCount = null
  rows.forEach((r, i) => {
    if (r.count !== prevCount) {
      rank = i + 1
      prevCount = r.count
    }
    r.rank = rank
  })
  return rows
}

// 현재 순위에 직전 기간 대비 변동(delta: 양수 = 올라감) 추가
export function withRankDelta(current, before) {
  const prevRank = Object.fromEntries(before.map((r) => [r.id, r.rank]))
  return current.map((r) => ({ ...r, delta: (prevRank[r.id] ?? r.rank) - r.rank }))
}

// ── 주간 리포트 ──────────────────────────────
// 이번 주(월~일) 인증 수, 지난주 대비, 달성률(지난 날 기준), 연속 기록, 최근 7일
export function weeklySummary(records, now = new Date()) {
  const monday = mondayOf(now)
  const lastMonday = new Date(monday)
  lastMonday.setDate(lastMonday.getDate() - 7)
  const today = todayKey(now)

  const weekKeys = keysFrom(monday, 7)
  const lastWeekKeys = keysFrom(lastMonday, 7)
  const done = (k) => !!records[k]?.completed

  const count = weekKeys.filter(done).length
  const lastCount = lastWeekKeys.filter(done).length
  const elapsed = Math.max(1, weekKeys.filter((k) => k <= today).length)

  return {
    count,
    lastCount,
    delta: count - lastCount,
    rate: Math.round((count / elapsed) * 100),
    streak: computeStreak(records),
    recent: lastNDays(7, records),
    range: `${shortDate(weekKeys[0])} ~ ${shortDate(weekKeys[6])}`,
  }
}

// 연속 기록, 프로그램 진행에 맞춘 축하 문구 (운동 완료 = 앱에서 가장 기억에 남을 순간)
const STREAK_MILESTONES = {
  3: t('3일 연속! 좋은 출발이에요.'),
  7: t('일주일 연속 달성! 습관이 되고 있어요.'),
  14: t('2주 연속 달성! 꾸준함이 보여요.'),
  21: t('3주 연속! 이제 완전히 습관이에요.'),
  30: t('30일 연속 달성! 정말 최고예요.'),
  50: t('50일 연속! 누구도 못 말리는 꾸준함이에요.'),
  100: t('100일 연속! 전설이 되었어요.'),
}

// 운동 완료 축하 문구 — day: 오늘 Day(1~30), streak: 오늘 포함 연속 일수
export function cheerMessage(day, streak) {
  if (day === 30) return t('30일 프로그램 완주! 정말 대단해요.')
  if (STREAK_MILESTONES[streak]) return STREAK_MILESTONES[streak]
  return streak <= 1 ? t('첫걸음을 뗐어요. 내일도 만나요!') : t('오늘도 해냈어요. 내일도 만나요!')
}
