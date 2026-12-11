import { describe, it, expect, beforeEach } from 'vitest'
import {
  acknowledge,
  approveSubstitute,
  buildArchiveCheck,
  completeHandover,
  copyDigest,
  createHandover,
  handoverRecovery,
  hydrateHandoverDigests,
  issue,
  loadDocket,
  readArchiveCheck,
  recordHandoverFailure,
  recordHandoverReceipt,
  register,
  registerDispatch,
  sealHandoverItem,
  updateDocket,
  verifyReceipt,
} from '@/domain/material-circulation'
import type { Copy, Docket, Packet, Receipt } from '@/domain/material-circulation'

const STORAGE_KEY = 'contract-review-desk:circulation:v1'

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, String(value))
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
    clear: () => map.clear(),
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
  }
}

function packet(documentId: string, revision: string, publicText: string, includePrivate = true): Packet {
  return {
    documentId,
    revision,
    counterparty: '北岭设备合作方',
    sections: [
      { id: 'delivery', text: publicText, format: '重点', scope: '对方可阅' },
      ...(includePrivate
        ? [{ id: 'legal-note', text: '经办律师另行确认备用验收人', format: '强调' as const, scope: '仅供经办' as const }]
        : []),
    ],
  }
}

async function setupDocket(storage: Storage): Promise<void> {
  updateDocket(storage, current => {
    register(current, packet('HT-041', 'R1', '第一件交付资格保持不变'))
    register(current, packet('HT-042', 'R1', '验收件周五 16 时交接'))
    issue(current, 'HT-041/R1', '2026-12-11T01:00:00.000Z')
    issue(current, 'HT-042/R1', '2026-12-11T01:05:00.000Z')
    acknowledge(current, 'HT-041/R1', '2026-12-11T02:00:00.000Z')
    acknowledge(current, 'HT-042/R1', '2026-12-11T02:05:00.000Z')
    registerDispatch(current, 'B1', ['HT-041/R1', 'HT-042/R1'], '2026-12-11T02:30:00.000Z')
  })
}

async function issueRevision(storage: Storage, documentId: string, revision: string, text: string): Promise<void> {
  updateDocket(storage, current => {
    register(current, packet(documentId, revision, text, false))
    issue(current, `${documentId}/${revision}`, '2026-12-11T04:00:00.000Z')
  })
}

// 回执时间固定晚于测试中的签发时间，避免依赖沙箱系统时钟。
async function receiptFor(copy: Copy, acknowledgedAt = '2026-12-11T05:30:00.000Z'): Promise<Receipt> {
  return { reference: copy.reference, copyDigest: await copyDigest(copy), acknowledgedAt }
}

async function checkedReceipt(storage: Storage, handoverId: string, reference: string): Promise<Receipt> {
  const copy = loadDocket(storage).handovers.find(item => item.id === handoverId)!
    .items.find(entry => entry.reference === reference)!.copy
  const receipt = await receiptFor(copy)
  await verifyReceipt(JSON.stringify(receipt), copy)
  return receipt
}

// updateDocket 只接受同步变更，封存与摘要计算是异步的，用这个助手包一层。
async function updateDocketAsync<T>(storage: Storage, change: (current: Docket) => Promise<T> | T): Promise<T> {
  const current = loadDocket(storage)
  const result = await change(current)
  storage.setItem(STORAGE_KEY, JSON.stringify(current))
  return result
}

describe('补交归档交接 · 独立封存（临时独立封存逐件交档）', () => {
  let storage: Storage

  beforeEach(async () => {
    storage = memoryStorage()
    await setupDocket(storage)
  })

  it('从批次多选已签收实件发起交接，未封存前不产生实体归档包', () => {
    updateDocket(storage, current => {
      createHandover(current, 'H1', 'B1', ['HT-041/R1', 'HT-042/R1'], 'independent', '2026-12-11T03:00:00.000Z')
    })
    const handover = loadDocket(storage).handovers[0]
    expect(handover.items).toHaveLength(2)
    expect(handover.items.map(item => item.originalReference)).toEqual(['HT-041/R1', 'HT-042/R1'])
    expect(handover.packages).toEqual([])
    expect(() => buildArchiveCheck(handover)).toThrow('已封存实件')
  })

  it('第一件真实回执核对后独立封存，首个可领取归档包只含第一件且只含对外段落', async () => {
    updateDocket(storage, current => {
      createHandover(current, 'H1', 'B1', ['HT-041/R1', 'HT-042/R1'], 'independent', '2026-12-11T03:00:00.000Z')
    })
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H1'))
    const item1 = loadDocket(storage).handovers[0].items[0]
    expect(item1.copy.sections).toHaveLength(1)
    expect(item1.copy.sections.every(section => section.scope === '对方可阅')).toBe(true)

    const receipt = await checkedReceipt(storage, 'H1', 'HT-041/R1')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H1', receipt))
    const check = await updateDocketAsync(storage, current =>
      sealHandoverItem(current, 'H1', 'HT-041/R1', '2026-12-11T05:00:00.000Z'),
    )

    expect(check.copies.map(copy => copy.reference)).toEqual(['HT-041/R1'])
    expect(check.copies[0].sections.every(section => section.scope === '对方可阅')).toBe(true)
    expect(readArchiveCheck(JSON.stringify(check))).toEqual(check)
    const handover = loadDocket(storage).handovers[0]
    expect(handover.packages).toHaveLength(1)
    expect(handover.packages[0].copies.map(copy => copy.reference)).toEqual(['HT-041/R1'])
  })

  it('并行重试同一份真实回执与同一封存动作得到同一封存结果', async () => {
    updateDocket(storage, current => {
      createHandover(current, 'H1', 'B1', ['HT-041/R1', 'HT-042/R1'], 'independent', '2026-12-11T03:00:00.000Z')
    })
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H1'))
    const receipt = await checkedReceipt(storage, 'H1', 'HT-041/R1')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H1', receipt))
    updateDocket(storage, current => recordHandoverReceipt(current, 'H1', receipt))

    const checkA = await updateDocketAsync(storage, current =>
      sealHandoverItem(current, 'H1', 'HT-041/R1', '2026-12-11T05:00:00.000Z'),
    )
    const checkB = await updateDocketAsync(storage, current =>
      sealHandoverItem(current, 'H1', 'HT-041/R1', '2026-12-11T05:00:00.000Z'),
    )
    expect(checkB).toEqual(checkA)
    const sealed = loadDocket(storage).handovers[0].items[0]
    expect(sealed.sealedAt).toBe('2026-12-11T05:00:00.000Z')
    expect(sealed.sealedDigest).toBe(await copyDigest(sealed.copy))
  })

  it('第二件核准替代件：旧回执与候选预览先记两个失败结果，只有正确替代件的真实回执可作为实收依据', async () => {
    updateDocket(storage, current => {
      createHandover(current, 'H1', 'B1', ['HT-041/R1', 'HT-042/R1'], 'independent', '2026-12-11T03:00:00.000Z')
    })
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H1'))
    const oldCopy2 = loadDocket(storage).handovers[0].items[1].copy

    // 值班审核人班内核准替代件（公开正文收窄）
    await issueRevision(storage, 'HT-042', 'R2', '收窄后的公开正文')
    updateDocket(storage, current =>
      approveSubstitute(current, 'H1', 'HT-042/R1', 'R2', '2026-12-11T04:30:00.000Z'),
    )
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H1'))
    const item2 = loadDocket(storage).handovers[0].items[1]
    expect(item2.reference).toBe('HT-042/R2')
    expect(item2.acknowledgedAt).toBeNull()
    expect(item2.history.map(version => version.reference)).toEqual(['HT-042/R1', 'HT-042/R2'])

    // 失败一：第二件旧回执（对应 R1 正文）
    const oldReceipt = await receiptFor(oldCopy2)
    await expect(verifyReceipt(JSON.stringify(oldReceipt), item2.copy)).rejects.toThrow('不匹配')
    let failureCount = updateDocket(storage, current =>
      recordHandoverFailure(current, 'H1', 'HT-042/R2', '回执与选中的签发件不匹配'),
    ).handovers[0].items[1].receiptFailures.length
    expect(failureCount).toBe(1)
    expect(() => updateDocket(storage, current => recordHandoverReceipt(current, 'H1', oldReceipt))).toThrow('失败结果')

    // 失败二：候选预览回执（正文与核准件不同）
    const preview: typeof item2.copy = {
      ...item2.copy,
      sections: item2.copy.sections.map(section => ({ ...section, text: `${section.text}（候选预览）` })),
    }
    const previewReceipt = await receiptFor(preview)
    await expect(verifyReceipt(JSON.stringify(previewReceipt), item2.copy)).rejects.toThrow('不匹配')
    failureCount = updateDocket(storage, current =>
      recordHandoverFailure(current, 'H1', 'HT-042/R2', '回执与选中的签发件不匹配'),
    ).handovers[0].items[1].receiptFailures.length
    expect(failureCount).toBe(2)
    expect(() => updateDocket(storage, current => recordHandoverReceipt(current, 'H1', previewReceipt))).toThrow('失败结果')

    // 只有正确替代件的真实回执能作为新范围的实收依据
    const realReceipt = await checkedReceipt(storage, 'H1', 'HT-042/R2')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H1', realReceipt))
    const settled = loadDocket(storage).handovers[0].items[1]
    expect(settled.receipt?.copyDigest).toBe(await copyDigest(item2.copy))
    expect(settled.receiptFailures).toHaveLength(2)
  })

  it('第二件真签收后封存，完整归档包同时含第一件与获准的第二件', async () => {
    updateDocket(storage, current => {
      createHandover(current, 'H1', 'B1', ['HT-041/R1', 'HT-042/R1'], 'independent', '2026-12-11T03:00:00.000Z')
    })
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H1'))
    const receipt1 = await checkedReceipt(storage, 'H1', 'HT-041/R1')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H1', receipt1))
    await updateDocketAsync(storage, current => sealHandoverItem(current, 'H1', 'HT-041/R1', '2026-12-11T05:00:00.000Z'))

    await issueRevision(storage, 'HT-042', 'R2', '收窄后的公开正文')
    updateDocket(storage, current => approveSubstitute(current, 'H1', 'HT-042/R1', 'R2', '2026-12-11T04:30:00.000Z'))
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H1'))
    const receipt2 = await checkedReceipt(storage, 'H1', 'HT-042/R2')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H1', receipt2))
    const check = await updateDocketAsync(storage, current =>
      sealHandoverItem(current, 'H1', 'HT-042/R2', '2026-12-11T06:00:00.000Z'),
    )

    expect(check.copies.map(copy => copy.reference)).toEqual(['HT-041/R1', 'HT-042/R2'])
    expect(check.copies.every(copy => copy.sections.every(section => section.scope === '对方可阅'))).toBe(true)
  })

  it('重启工作台后从原批恢复：查得第一件已交、第二件是哪一版，整批选择记录不被当作已封存', async () => {
    updateDocket(storage, current => {
      createHandover(current, 'H1', 'B1', ['HT-041/R1', 'HT-042/R1'], 'independent', '2026-12-11T03:00:00.000Z')
    })
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H1'))
    const receipt3 = await checkedReceipt(storage, 'H1', 'HT-041/R1')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H1', receipt3))
    await updateDocketAsync(storage, current => sealHandoverItem(current, 'H1', 'HT-041/R1', '2026-12-11T05:00:00.000Z'))
    await issueRevision(storage, 'HT-042', 'R2', '收窄后的公开正文')
    updateDocket(storage, current => approveSubstitute(current, 'H1', 'HT-042/R1', 'R2', '2026-12-11T04:30:00.000Z'))

    const recovery = handoverRecovery(loadDocket(storage).handovers[0])
    const [first, second] = recovery.items
    expect(first.reference).toBe('HT-041/R1')
    expect(first.currentReference).toBe('HT-041/R1')
    expect(first.sealed).toBe(true)
    expect(first.sealedAt).toBe('2026-12-11T05:00:00.000Z')
    expect(second.reference).toBe('HT-042/R1')
    expect(second.currentReference).toBe('HT-042/R2')
    expect(second.sealed).toBe(false)
    expect(second.hasRealReceipt).toBe(false)
    expect(second.history.map(version => version.reference)).toEqual(['HT-042/R1', 'HT-042/R2'])
    expect(recovery.firstPackageReferences).toEqual(['HT-041/R1'])

    const restarted = loadDocket(storage)
    expect(restarted.dispatches[0].references).toEqual(['HT-041/R1', 'HT-042/R1'])
    expect(restarted.deliveries.every(delivery => delivery.archivedAt === null)).toBe(true)
  })
})

describe('补交归档交接 · 完整封存（原批保留，核准且真签收后一次封存）', () => {
  let storage: Storage

  beforeEach(async () => {
    storage = memoryStorage()
    await setupDocket(storage)
    updateDocket(storage, current => {
      createHandover(current, 'H2', 'B1', ['HT-041/R1', 'HT-042/R1'], 'batch', '2026-12-11T03:00:00.000Z')
    })
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H2'))
  })

  it('未全部真签收前不能整批封存，也不能按件独立封存', async () => {
    await expect(
      updateDocketAsync(storage, current => completeHandover(current, 'H2', '2026-12-11T06:00:00.000Z')),
    ).rejects.toThrow('未取得真实回执')
    await expect(
      updateDocketAsync(storage, current => sealHandoverItem(current, 'H2', 'HT-041/R1', '2026-12-11T05:00:00.000Z')),
    ).rejects.toThrow('完整封存方式')
    expect(loadDocket(storage).handovers[0].packages).toEqual([])
  })

  it('两件都真签收后一次封存，归档包同时含两件', async () => {
    const receipt4 = await checkedReceipt(storage, 'H2', 'HT-041/R1')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H2', receipt4))
    const receipt5 = await checkedReceipt(storage, 'H2', 'HT-042/R1')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H2', receipt5))
    const check = await updateDocketAsync(storage, current =>
      completeHandover(current, 'H2', '2026-12-11T06:00:00.000Z'),
    )

    expect(check.copies.map(copy => copy.reference)).toEqual(['HT-041/R1', 'HT-042/R1'])
    const handover = loadDocket(storage).handovers[0]
    expect(handover.items.every(item => item.sealedAt === '2026-12-11T06:00:00.000Z')).toBe(true)
    expect(handover.packages).toHaveLength(1)
    // 整批封存是幂等的：再次办理不会产生第二个归档包
    const again = await updateDocketAsync(storage, current => completeHandover(current, 'H2', '2026-12-11T06:30:00.000Z'))
    expect(again.copies.map(copy => copy.reference)).toEqual(['HT-041/R1', 'HT-042/R1'])
    expect(loadDocket(storage).handovers[0].packages).toHaveLength(1)
  })

  it('第二件核准替代件并真签收后，整批封存范围以获准版本为准', async () => {
    await issueRevision(storage, 'HT-042', 'R2', '收窄后的公开正文')
    updateDocket(storage, current => approveSubstitute(current, 'H2', 'HT-042/R1', 'R2', '2026-12-11T04:30:00.000Z'))
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H2'))

    const receipt6 = await checkedReceipt(storage, 'H2', 'HT-041/R1')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H2', receipt6))
    const receipt7 = await checkedReceipt(storage, 'H2', 'HT-042/R2')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H2', receipt7))
    const check = await updateDocketAsync(storage, current =>
      completeHandover(current, 'H2', '2026-12-11T06:00:00.000Z'),
    )

    expect(check.copies.map(copy => copy.reference)).toEqual(['HT-041/R1', 'HT-042/R2'])
    const recovery = handoverRecovery(loadDocket(storage).handovers[0])
    expect(recovery.firstPackageReferences).toEqual(['HT-041/R1', 'HT-042/R2'])
  })
})

describe('补交归档交接 · 规则边界', () => {
  let storage: Storage

  beforeEach(async () => {
    storage = memoryStorage()
    await setupDocket(storage)
  })

  it('发起交接的校验：批次存在、实件属于批次、已实际签收、含对外段落', () => {
    expect(() =>
      updateDocket(storage, current =>
        createHandover(current, 'HX', 'NO-BATCH', ['HT-041/R1'], 'independent', '2026-12-11T03:00:00.000Z'),
      ),
    ).toThrow('交接批次')
    expect(() =>
      updateDocket(storage, current =>
        createHandover(current, 'HX', 'B1', ['HT-999/R9'], 'independent', '2026-12-11T03:00:00.000Z'),
      ),
    ).toThrow('批次内')
    expect(() =>
      updateDocket(storage, current =>
        createHandover(current, 'H1', 'B1', ['HT-041/R1', 'HT-042/R1'], 'independent', '2026-12-11T03:00:00.000Z'),
      ),
    ).not.toThrow()
    expect(() =>
      updateDocket(storage, current =>
        createHandover(current, 'H1', 'B1', ['HT-041/R1'], 'independent', '2026-12-11T03:10:00.000Z'),
      ),
    ).toThrow('已经存在')

    const storage2 = memoryStorage()
    updateDocket(storage2, current => {
      register(current, packet('HT-050', 'R1', '正文'))
      issue(current, 'HT-050/R1', '2026-12-11T01:00:00.000Z')
      registerDispatch(current, 'B2', ['HT-050/R1'], '2026-12-11T02:00:00.000Z')
    })
    expect(() =>
      updateDocket(storage2, current =>
        createHandover(current, 'HY', 'B2', ['HT-050/R1'], 'independent', '2026-12-11T03:00:00.000Z'),
      ),
    ).toThrow('尚未实际签收')

    // 正常流程不允许签发零对外段落的材料；手工构造一份只含内部段落的遗留签发记录，
    // 验证发起交接时仍会拦住没有获准对外段落的实件。
    const storage3 = memoryStorage()
    updateDocket(storage3, current => {
      const secretCopy: Copy = {
        reference: 'HT-051/R1',
        documentId: 'HT-051',
        revision: 'R1',
        counterparty: '北岭设备合作方',
        sections: [{ id: 'inner', text: '仅内部', format: '正文', scope: '仅供经办' }],
        issuedAt: '2026-12-11T01:00:00.000Z',
      }
      current.deliveries.push({ copy: secretCopy, acknowledgedAt: '2026-12-11T02:00:00.000Z', archivedAt: null })
      current.dispatches.push({
        id: 'B3',
        recipient: '北岭设备合作方',
        references: ['HT-051/R1'],
        createdAt: '2026-12-11T02:30:00.000Z',
      })
    })
    expect(() =>
      updateDocket(storage3, current =>
        createHandover(current, 'HZ', 'B3', ['HT-051/R1'], 'independent', '2026-12-11T03:00:00.000Z'),
      ),
    ).toThrow('没有获准对外')
  })

  it('替代件核准边界：同合同、已签发、未回执、未封存、版本不重复', async () => {
    updateDocket(storage, current => {
      createHandover(current, 'H4', 'B1', ['HT-041/R1', 'HT-042/R1'], 'independent', '2026-12-11T03:00:00.000Z')
    })
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H4'))

    expect(() =>
      updateDocket(storage, current =>
        approveSubstitute(current, 'H4', 'HT-042/R1', 'R2', '2026-12-11T04:30:00.000Z'),
      ),
    ).toThrow('尚未签发')
    await issueRevision(storage, 'HT-042', 'R2', '收窄后的公开正文')
    expect(() =>
      updateDocket(storage, current =>
        approveSubstitute(current, 'H4', 'HT-042/R1', 'R1', '2026-12-11T04:30:00.000Z'),
      ),
    ).toThrow('不能与原批版本相同')

    const receipt8 = await checkedReceipt(storage, 'H4', 'HT-042/R1')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H4', receipt8))
    expect(() =>
      updateDocket(storage, current =>
        approveSubstitute(current, 'H4', 'HT-042/R1', 'R2', '2026-12-11T04:30:00.000Z'),
      ),
    ).toThrow('已有真实回执')

    const receipt9 = await checkedReceipt(storage, 'H4', 'HT-041/R1')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H4', receipt9))
    await updateDocketAsync(storage, current => sealHandoverItem(current, 'H4', 'HT-041/R1', '2026-12-11T05:00:00.000Z'))
    expect(() =>
      updateDocket(storage, current =>
        approveSubstitute(current, 'H4', 'HT-041/R1', 'R9', '2026-12-11T04:30:00.000Z'),
      ),
    ).toThrow('已经封存')
  })

  it('查验件被加入仅供经办段落或结构损坏时拒绝打开', async () => {
    updateDocket(storage, current => {
      createHandover(current, 'H5', 'B1', ['HT-041/R1'], 'independent', '2026-12-11T03:00:00.000Z')
    })
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H5'))
    const receipt10 = await checkedReceipt(storage, 'H5', 'HT-041/R1')
    updateDocket(storage, current => recordHandoverReceipt(current, 'H5', receipt10))
    const check = await updateDocketAsync(storage, current =>
      sealHandoverItem(current, 'H5', 'HT-041/R1', '2026-12-11T05:00:00.000Z'),
    )

    const tampered = JSON.parse(JSON.stringify(check))
    tampered.copies[0].sections.push({ id: 'inner', text: '内部备注', format: '正文', scope: '仅供经办' })
    expect(() => readArchiveCheck(JSON.stringify(tampered))).toThrow()

    const broken = JSON.parse(JSON.stringify(check))
    delete broken.handoverId
    expect(() => readArchiveCheck(JSON.stringify(broken))).toThrow('归档交接号')
  })

  it('档案查验页逐件签收：回执绑定交接、封存批次与具体实件，篡改即失效', async () => {
    updateDocket(storage, current => {
      createHandover(current, 'H6', 'B1', ['HT-041/R1', 'HT-042/R1'], 'batch', '2026-12-11T03:00:00.000Z')
    })
    await updateDocketAsync(storage, current => hydrateHandoverDigests(current, 'H6'))
    const receiptA = await checkedReceipt(storage, 'H6', 'HT-041/R1')
    const receiptB = await checkedReceipt(storage, 'H6', 'HT-042/R1')
    updateDocket(storage, current => {
      recordHandoverReceipt(current, 'H6', receiptA)
      recordHandoverReceipt(current, 'H6', receiptB)
    })
    const check = await updateDocketAsync(storage, current =>
      completeHandover(current, 'H6', '2026-12-11T06:00:00.000Z'),
    )

    const { makeArchiveCheckReceipt, verifyArchiveCheckReceipt } = await import('@/domain/material-circulation')
    const signed = await makeArchiveCheckReceipt(check, 'HT-041/R1', '2026-12-11T07:00:00.000Z')
    await expect(verifyArchiveCheckReceipt(JSON.stringify(signed), check)).resolves.toMatchObject({
      handoverId: 'H6',
      reference: 'HT-041/R1',
    })

    const wrongReference = JSON.parse(JSON.stringify(signed))
    wrongReference.reference = 'HT-042/R1'
    await expect(verifyArchiveCheckReceipt(JSON.stringify(wrongReference), check)).rejects.toThrow('摘要')

    const wrongBatch = JSON.parse(JSON.stringify(signed))
    wrongBatch.handoverId = 'H9'
    await expect(verifyArchiveCheckReceipt(JSON.stringify(wrongBatch), check)).rejects.toThrow('不匹配')

    const early = JSON.parse(JSON.stringify(signed))
    early.checkedAt = '2020-01-01T00:00:00.000Z'
    await expect(verifyArchiveCheckReceipt(JSON.stringify(early), check)).rejects.toThrow('查验时间')

    await expect(makeArchiveCheckReceipt(check, 'HT-999/R9')).rejects.toThrow('不在档案查验件范围内')
  })
})
