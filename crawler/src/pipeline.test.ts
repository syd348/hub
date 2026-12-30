import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BizinfoAnnouncement } from './bizinfo-client.js'

const state = vi.hoisted(() => ({
  cache: new Map<string, unknown>(),
  enrichAnnouncements: vi.fn(),
  upsertSubsidies: vi.fn(),
}))

vi.mock('./document-cache.js', () => ({
  getCachedExtractions: (ids: string[]) =>
    Promise.resolve(new Map(ids.filter((id) => state.cache.has(id)).map((id) => [id, state.cache.get(id)]))),
}))
vi.mock('./ai-enrichment.js', () => ({ enrichAnnouncements: state.enrichAnnouncements }))
vi.mock('./upsert.js', () => ({ upsertSubsidies: state.upsertSubsidies }))

import { processAnnouncements } from './pipeline.js'

function makeItem(id: string, attachment?: { fileName: string; atchFileId: string }): BizinfoAnnouncement {
  return {
    pblancId: id,
    pblancNm: `공고 ${id}`,
    jrsdInsttNm: '기관',
    reqstBeginEndDe: '2026-07-01 ~ 2099-12-31',
    bsnsSumryCn: '',
    pblancUrl: 'https://example.com',
    pldirSportRealmLclasCodeNm: '경영',
    totCnt: 1,
    creatPnttm: '2026-07-01 00:00:00',
    updtPnttm: '2026-07-01 00:00:00',
    inqireCo: 0,
    ...(attachment
      ? {
          printFileNm: attachment.fileName,
          printFlpthNm: `https://www.bizinfo.go.kr/cmm/fms/getImageFile.do?atchFileId=${attachment.atchFileId}&fileSn=1`,
        }
      : {}),
  }
}

const pdf = (atchFileId: string) => ({ fileName: '공고문.pdf', atchFileId })
const extracted = (employees: string) => ({ employees, qualifications: null, documents: null, amount: null })
const upsertedIds = (call: number) =>
  (state.upsertSubsidies.mock.calls[call][0] as { id: string }[]).map((s) => s.id)

describe('processAnnouncements', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    state.cache.clear()
    state.upsertSubsidies.mockImplementation((s: unknown[]) => Promise.resolve({ count: s.length }))
  })

  it('AI 추출이 끝나지 않아도 공고는 이미 저장돼 있다', async () => {
    state.enrichAnnouncements.mockRejectedValue(new Error('중단'))
    await expect(processAnnouncements([makeItem('PBLN_1', pdf('F1'))])).rejects.toThrow('중단')
    expect(upsertedIds(0)).toEqual(['PBLN_1'])
  })

  it('캐시가 없고 처리 가능한 첨부가 있는 공고만 시간 예산과 함께 추출에 넘긴다', async () => {
    state.cache.set('F1', extracted('50인 미만'))
    const items = [
      makeItem('CACHED', pdf('F1')),
      makeItem('PENDING', pdf('F2')),
      makeItem('NO_FILE'),
      makeItem('HWP', { fileName: '공고문.hwp', atchFileId: 'F3' }),
      { ...makeItem('EXPIRED', pdf('F4')), reqstBeginEndDe: '2020-01-01 ~ 2020-01-31' },
    ]

    const result = await processAnnouncements(items, { enrichBudgetMs: 1234 })

    const [targets, budget] = state.enrichAnnouncements.mock.calls[0] as [BizinfoAnnouncement[], number]
    expect(targets.map((i) => i.pblancId)).toEqual(['PENDING'])
    expect(budget).toBe(1234)
    expect(result).toEqual({ upserted: 4, expired: 1 })
  })

  it('이번에 추출된 공고만 결과를 반영해 다시 저장한다', async () => {
    state.enrichAnnouncements.mockImplementation(() => {
      state.cache.set('F1', extracted('50인 미만'))
      return Promise.resolve()
    })

    await processAnnouncements([makeItem('DONE', pdf('F1')), makeItem('LEFT', pdf('F2'))])

    expect(upsertedIds(0)).toEqual(['DONE', 'LEFT'])
    expect(upsertedIds(1)).toEqual(['DONE'])
    expect(state.upsertSubsidies.mock.calls[1][0][0].employees).toBe('50인 미만')
  })

  it('시간 예산이 0이면 추출은 건너뛰되, 기존 캐시는 반영해 전부 저장한다', async () => {
    state.cache.set('F1', extracted('50인 미만'))

    const result = await processAnnouncements(
      [makeItem('CACHED', pdf('F1')), makeItem('PENDING', pdf('F2'))],
      { enrichBudgetMs: 0 },
    )

    expect(state.enrichAnnouncements).not.toHaveBeenCalled()
    expect(state.upsertSubsidies).toHaveBeenCalledTimes(1)
    expect(upsertedIds(0)).toEqual(['CACHED', 'PENDING'])
    expect(state.upsertSubsidies.mock.calls[0][0][0].employees).toBe('50인 미만')
    expect(result.upserted).toBe(2)
  })

  it('빈 배열이면 저장도 추출도 하지 않는다', async () => {
    expect(await processAnnouncements([])).toEqual({ upserted: 0, expired: 0 })
    expect(state.upsertSubsidies).not.toHaveBeenCalled()
    expect(state.enrichAnnouncements).not.toHaveBeenCalled()
  })
})

describe('processAnnouncements — atchFileId 반영 (이슈 #77)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.cache.clear()
    state.upsertSubsidies.mockResolvedValue({ count: 0 })
  })

  it('첨부파일이 있는 공고는 upsert할 subsidy에 atchFileId를 채운다', async () => {
    const items = [makeItem('PBLN_1', { fileName: '공고문.pdf', atchFileId: 'FILE_123' })]

    await processAnnouncements(items)

    const upserted = state.upsertSubsidies.mock.calls[0][0] as { atchFileId?: string }[]
    expect(upserted[0].atchFileId).toBe('FILE_123')
  })

  it('첨부파일이 없는 공고는 atchFileId가 undefined다', async () => {
    const items = [makeItem('PBLN_1')]

    await processAnnouncements(items)

    const upserted = state.upsertSubsidies.mock.calls[0][0] as { atchFileId?: string }[]
    expect(upserted[0].atchFileId).toBeUndefined()
  })
})
