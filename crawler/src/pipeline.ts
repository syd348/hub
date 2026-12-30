import type { Subsidy } from '@hub/shared'
import { enrichAnnouncements } from './ai-enrichment.js'
import { applyAiExtraction } from './apply-ai-extraction.js'
import { parseAttachment } from './attachment.js'
import type { BizinfoAnnouncement } from './bizinfo-client.js'
import { getCachedExtractions } from './document-cache.js'
import type { ExtractedFields } from './gemini-extract.js'
import { mapAnnouncementToSubsidy } from './mapper.js'
import { upsertSubsidies } from './upsert.js'

export interface ProcessResult {
  upserted: number
  expired: number
}

export interface ProcessOptions {
  /** AI 추출에 쓸 최대 시간(ms). 생략하면 제한 없음, 0이면 추출을 건너뛴다 */
  enrichBudgetMs?: number
}

function toSubsidy(item: BizinfoAnnouncement, cache: Map<string, ExtractedFields>): Subsidy {
  const atchFileId = parseAttachment(item)?.atchFileId
  const base = { ...mapAnnouncementToSubsidy(item), atchFileId }
  return applyAiExtraction(base, atchFileId ? (cache.get(atchFileId) ?? null) : null)
}

/** 처리 가능한 첨부파일이 있는데 아직 AI 추출 캐시가 없는 공고인지 */
function needsEnrichment(item: BizinfoAnnouncement, cache: Map<string, ExtractedFields>): boolean {
  const attachment = parseAttachment(item)
  return attachment !== null && attachment.format !== 'unsupported' && !cache.has(attachment.atchFileId)
}

function attachmentIds(items: BizinfoAnnouncement[]): string[] {
  return items.map((item) => parseAttachment(item)?.atchFileId).filter((id): id is string => id !== undefined)
}

/**
 * 공고 배열 -> Subsidy 정규화 -> 이미 마감된 공고 제외 -> Supabase upsert -> AI 추출 -> 결과 반영.
 * index.ts(일일 실행)와 backfill.ts(전체 순회)가 공유하는 파이프라인.
 *
 * 느린 AI 추출(이슈 #67)보다 저장을 먼저 한다 — 신규 공고가 많이 밀리면 추출만으로 크론의
 * 10분 제한을 넘겨, 공고가 한 건도 저장되지 않은 채 종료됐다.
 * 추출 대상은 "DB에 없는 공고"가 아니라 "추출 캐시가 없는 공고"다 — 먼저 저장하므로 신규
 * 여부로 고르면 시간 예산 안에 처리하지 못한 공고가 영영 추출되지 않는다.
 */
export async function processAnnouncements(
  items: BizinfoAnnouncement[],
  { enrichBudgetMs }: ProcessOptions = {},
): Promise<ProcessResult> {
  if (items.length === 0) return { upserted: 0, expired: 0 }

  const cache = await getCachedExtractions(attachmentIds(items))
  const entries = items.map((item) => ({ item, subsidy: toSubsidy(item, cache) }))
  const active = entries.filter(({ subsidy }) => subsidy.dday >= 0)
  const { count } = await upsertSubsidies(active.map(({ subsidy }) => subsidy))

  const pending = active.map(({ item }) => item).filter((item) => needsEnrichment(item, cache))
  if (pending.length > 0 && enrichBudgetMs !== 0) {
    await enrichAnnouncements(pending, enrichBudgetMs)
    const extracted = await getCachedExtractions(attachmentIds(pending))
    const enriched = pending.filter((item) => !needsEnrichment(item, extracted))
    await upsertSubsidies(enriched.map((item) => toSubsidy(item, extracted)))
  }

  return { upserted: count, expired: items.length - active.length }
}
