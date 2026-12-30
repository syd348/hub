import { recomputeDday } from '@hub/shared'
import { SUBSIDIES_TABLE, supabase } from './supabase.js'

/** PostgREST가 .range() 없이는 최대 1000행까지만 반환하므로, 페이지 단위로 순회해 전부 가져온다 */
const PAGE_SIZE = 1000

/** `.in()` 필터는 URL에 실리므로, 오래 밀린 마감 공고를 한꺼번에 지울 때 URL 길이 제한에 걸리지 않게 나눈다 */
const DELETE_CHUNK_SIZE = 100

interface DeadlineRow {
  id: string
  deadline: string
}

async function loadAllDeadlines(): Promise<DeadlineRow[]> {
  const rows: DeadlineRow[] = []
  let from = 0

  for (;;) {
    const { data, error } = await supabase
      .from(SUBSIDIES_TABLE)
      .select('id, deadline')
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)

    if (error) {
      throw new Error(`Supabase 조회 실패: ${error.message}`)
    }

    rows.push(...(data as DeadlineRow[]))
    if (data.length < PAGE_SIZE) break
    from += PAGE_SIZE
  }

  return rows
}

/**
 * 이미 저장된 공고 중 마감이 지난 것을 삭제한다 (이슈 #63).
 * 그날 새로 수집된 공고만 거르는 `processAnnouncements`의 필터와 달리, 재수집 여부와
 * 무관하게 DB에 남아있는 모든 row를 재검증한다.
 */
export async function sweepExpired(now: Date = new Date()): Promise<{ deleted: number }> {
  const rows = await loadAllDeadlines()
  const expiredIds = rows
    .map((row) => ({ id: row.id, dday: recomputeDday(row.deadline, now) }))
    .filter((row) => row.dday !== null && row.dday < 0)
    .map((row) => row.id)

  if (expiredIds.length === 0) {
    return { deleted: 0 }
  }

  for (let i = 0; i < expiredIds.length; i += DELETE_CHUNK_SIZE) {
    const chunk = expiredIds.slice(i, i + DELETE_CHUNK_SIZE)
    const { error } = await supabase.from(SUBSIDIES_TABLE).delete().in('id', chunk)
    if (error) {
      throw new Error(`Supabase 삭제 실패: ${error.message}`)
    }
  }

  return { deleted: expiredIds.length }
}
