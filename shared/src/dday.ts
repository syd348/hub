/**
 * `now`(UTC 인스턴트)를 한국 시간(KST, UTC+9) 기준 "오늘 자정"을 나타내는 Date로 변환한다.
 *
 * 크론이 실행되는 GitHub Actions 러너의 시스템 타임존은 UTC다. `now.getFullYear()` 같은
 * local-time getter를 그대로 쓰면 "오늘"이 실행 서버의 UTC 달력 날짜가 되어, KST 자정
 * 전후(00:00~09:00 KST) 구간에서 실제 한국 날짜보다 하루 뒤처진 값을 "오늘"로 오인한다
 * (이슈 #87). `getUTCFullYear()` 등 UTC getter로 KST 인스턴트의 날짜 성분을 뽑아내면 러너의
 * 시스템 타임존과 무관하게 항상 올바른 KST 달력 날짜를 얻는다.
 */
export function kstToday(now: Date): Date {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000)
  return new Date(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate())
}

/**
 * DB에 저장된 `deadline` 텍스트에서 오늘 날짜 기준 dday를 다시 계산한다 (이슈 #63).
 *
 * `deadline`은 크롤링 시점에 `parseDeadline()`(mapper.ts)이 원본 API 텍스트("2026-07-20 ~
 * 2026-08-14")를 변환해 저장한 결과라 원본과 포맷이 다르다 — 성공적으로 파싱된 경우
 * "2026. 9. 30" 형태, 실패한 경우(비-날짜 텍스트 "상시 접수" 등, 또는 하이픈이 아닌 다른
 * 구분자를 쓴 원문)는 원문이 그대로 남아있다. 그래서 `parseDeadline`을 그대로 재사용할 수
 * 없고, 저장된 포맷(`YYYY. M. D`)만 다시 파싱한다 — 매칭되지 않으면(비-날짜 텍스트) 마감
 * 여부를 판단할 수 없다는 뜻이라 `null`을 반환해 정리 대상에서 제외한다.
 */
const STORED_DEADLINE_PATTERN = /^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})$/

export function recomputeDday(deadline: string, now: Date): number | null {
  const match = deadline.match(STORED_DEADLINE_PATTERN)
  if (!match) return null

  const [, year, month, day] = match
  const endDate = new Date(Number(year), Number(month) - 1, Number(day))
  const today = kstToday(now)
  return Math.round((endDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
}
