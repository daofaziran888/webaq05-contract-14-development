export const formats = ['正文', '强调', '重点', '删除线'] as const
export const scopes = ['对方可阅', '仅供经办'] as const
const storageKey = 'contract-review-desk:circulation:v1'
const maxIntakeSize = 256 * 1024

export type Format = (typeof formats)[number]
export type Scope = (typeof scopes)[number]
export type Section = { id: string; text: string; format: Format; scope: Scope }
export type Packet = {
  documentId: string
  revision: string
  counterparty: string
  sections: Section[]
}
export type Review = { packet: Packet; state: '待审阅' | '已签发' | '已退回'; reason: string }
export type Copy = {
  reference: string
  documentId: string
  revision: string
  counterparty: string
  sections: Section[]
  issuedAt: string
}
export type Receipt = { reference: string; copyDigest: string; acknowledgedAt: string }
export type Delivery = { copy: Copy; acknowledgedAt: string | null; archivedAt: string | null; receipt?: Receipt }
export type ReturnedEdit = { reference: string; copyDigest: string; sectionId: string; replacement: string }
export type ReplyRecord = { edit: ReturnedEdit; nextReference: string | null }
export type Dispatch = {
  id: string
  recipient: string
  references: string[]
  createdAt: string
}
export type HandoverMode = 'independent' | 'batch'
export type HandoverVersion = { reference: string; copyDigest: string; approvedAt: string }
export type HandoverItem = {
  originalReference: string
  reference: string
  copyDigest: string
  copy: Copy
  receipt?: Receipt
  acknowledgedAt: string | null
  receiptFailures: string[]
  sealedAt: string | null
  sealedDigest: string | null
  history: HandoverVersion[]
}
export type ArchivePackage = { packagedAt: string; copies: Copy[] }
export type ArchiveHandover = {
  id: string
  batchId: string
  recipient: string
  mode: HandoverMode
  references: string[]
  createdAt: string
  items: HandoverItem[]
  packages: ArchivePackage[]
}
export type ArchiveCheck = { handoverId: string; packagedAt: string; copies: Copy[] }
export type ArchiveCheckReceipt = {
  handoverId: string
  packagedAt: string
  reference: string
  copyDigest: string
  checkedAt: string
}
export type Docket = {
  reviews: Review[]
  deliveries: Delivery[]
  replies: ReplyRecord[]
  dispatches: Dispatch[]
  handovers: ArchiveHandover[]
}

export const samplePacket: Packet = {
  documentId: 'HT-041', revision: 'R1', counterparty: '北岭设备合作方',
  sections: [
    { id: 'delivery', text: '验收件周五 16 时交接', format: '重点', scope: '对方可阅' },
    { id: 'legal-note', text: '经办律师另行确认备用验收人', format: '强调', scope: '仅供经办' },
  ],
}

function text(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw new Error(`${label}需要填写，且最多 ${maximum} 个字符`)
  }
  return value.trim()
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}无效`)
  return value as Record<string, unknown>
}

function editionId(value: unknown, label: string): string {
  const id = text(value, label, 48)
  if (!/^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/.test(id)) throw new Error(`${label}只能使用字母、数字、点、连字符和下划线`)
  return id
}

function parseDocument(input: string, label: string, maxSize = maxIntakeSize): Record<string, unknown> {
  if (new TextEncoder().encode(input).length > maxSize) throw new Error(`${label}超过 ${maxSize / 1024} KiB`)
  let value: unknown
  try {
    value = JSON.parse(input)
  } catch {
    throw new Error(`${label}需要使用 JSON 格式`)
  }
  return record(value, label)
}

export function readPacket(input: string): Packet {
  return parsePacket(parseDocument(input, '收件材料'))
}

function parsePacket(raw: Record<string, unknown>): Packet {
  if (!Array.isArray(raw.sections) || !raw.sections.length || raw.sections.length > 100) {
    throw new Error('材料需要包含 1 至 100 段内容')
  }
  const known = new Set<string>()
  const sections = raw.sections.map((value: unknown, index: number): Section => {
    const item = record(value, `第 ${index + 1} 段`)
    const id = editionId(item.id, '段落编号')
    if (known.has(id)) throw new Error(`段落编号重复：${id}`)
    known.add(id)
    const format = formats.find(candidate => candidate === item.format)
    const scope = scopes.find(candidate => candidate === item.scope)
    if (!format || !scope) throw new Error(`段落 ${id} 的格式或阅览范围无效`)
    return { id, format, scope, text: text(item.text, '段落正文', 2000) }
  })
  return {
    documentId: editionId(raw.documentId, '合同编号'),
    revision: editionId(raw.revision, '材料版本'),
    counterparty: text(raw.counterparty, '交付对象', 120),
    sections,
  }
}

export function packetKey(packet: Packet): string {
  return `${packet.documentId}/${packet.revision}`
}

export function counterpartySections(packet: Packet): Section[] {
  return packet.sections.filter(section => section.scope === '对方可阅')
}

export function loadDocket(storage: Storage): Docket {
  const saved = storage.getItem(storageKey)
  if (!saved) return { reviews: [], deliveries: [], replies: [], dispatches: [], handovers: [] }
  const docket = JSON.parse(saved) as Docket
  return {
    ...docket,
    replies: docket.replies ?? [],
    dispatches: docket.dispatches ?? [],
    handovers: docket.handovers ?? [],
  }
}

export function updateDocket(storage: Storage, change: (current: Docket) => void): Docket {
  const current = loadDocket(storage)
  change(current)
  storage.setItem(storageKey, JSON.stringify(current))
  return current
}

export function register(docket: Docket, packet: Packet) {
  if (docket.reviews.some(review => packetKey(review.packet) === packetKey(packet))) {
    throw new Error('同一合同和版本已经登记，请打开原审阅记录')
  }
  docket.reviews.push({ packet, state: '待审阅', reason: '' })
}

export function issue(docket: Docket, key: string, date: string) {
  const review = pendingReview(docket, key)
  const { documentId, revision, counterparty } = review.packet
  const sections = counterpartySections(review.packet)
  if (!sections.length) throw new Error('材料没有可交付正文，无法签发')
  const copy = { reference: key, documentId, revision, counterparty, sections, issuedAt: date }
  docket.deliveries.push({ copy, acknowledgedAt: null, archivedAt: null })
  review.state = '已签发'
}

export function returnForChange(docket: Docket, key: string, reason: string) {
  const review = pendingReview(docket, key)
  review.reason = text(reason, '退回原因', 1000)
  review.state = '已退回'
}

function pendingReview(docket: Docket, key: string): Review {
  const review = docket.reviews.find(item => packetKey(item.packet) === key)
  if (!review || review.state !== '待审阅') throw new Error('这份材料已办结，请重新打开记录核对')
  return review
}

export function acknowledge(docket: Docket, reference: string, date: string) {
  const delivery = findDelivery(docket, reference)
  if (!delivery.acknowledgedAt) delivery.acknowledgedAt = date
}

export function archiveCopy(docket: Docket, reference: string, date: string) {
  const delivery = findDelivery(docket, reference)
  if (!delivery.acknowledgedAt) throw new Error('请先登记收件回执')
  if (!delivery.archivedAt) delivery.archivedAt = date
}

function findDelivery(docket: Docket, reference: string): Delivery {
  const delivery = docket.deliveries.find(item => item.copy.reference === reference)
  if (!delivery) throw new Error('请先选中要办理的签发件')
  return delivery
}

function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new Error('签发或收件时间无效')
  }
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf()) || date.toISOString() !== value) throw new Error('签发或收件时间无效')
  return value
}

export function readCopy(input: string): Copy {
  const raw = parseDocument(input, '交付件')
  const { documentId, revision, counterparty, sections } = parsePacket(raw)
  const reference = `${documentId}/${revision}`
  if (raw.reference !== reference || sections.some(section => section.scope !== '对方可阅')) {
    throw new Error('该文件无法作为交付件查阅')
  }
  return { reference, documentId, revision, counterparty, sections, issuedAt: timestamp(raw.issuedAt) }
}

export async function makeReceipt(copy: Copy): Promise<Receipt> {
  return { reference: copy.reference, copyDigest: await copyDigest(copy), acknowledgedAt: new Date().toISOString() }
}

export async function verifyReceipt(input: string, copy: Copy): Promise<Receipt> {
  const raw = parseDocument(input, '收件回执')
  const digest = await copyDigest(copy)
  if (raw.reference !== copy.reference || raw.copyDigest !== digest) throw new Error('该回执与选中的签发件不匹配')
  const acknowledgedAt = timestamp(raw.acknowledgedAt)
  if (acknowledgedAt < copy.issuedAt) throw new Error('收件时间早于签发时间')
  return { reference: copy.reference, copyDigest: digest, acknowledgedAt }
}

export async function copyDigest(copy: Copy): Promise<string> {
  const stable = readCopy(JSON.stringify(copy))
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(stable)))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function recordReceipt(docket: Docket, receipt: Receipt) {
  const delivery = findDelivery(docket, receipt.reference)
  if (delivery.archivedAt) throw new Error('该签发件已经归档')
  if (delivery.receipt) {
    if (delivery.receipt.acknowledgedAt !== receipt.acknowledgedAt) throw new Error('该签发件已有收件回执')
    return
  }
  delivery.receipt = receipt
  delivery.acknowledgedAt = receipt.acknowledgedAt
}

function replyFields(copy: Copy, sectionId: unknown, replacement: unknown) {
  const id = editionId(sectionId, '回传段落')
  if (!copy.sections.some(section => section.id === id)) throw new Error('签发件里没有这个段落')
  return { sectionId: id, replacement: text(replacement, '拟改正文', 2000) }
}

export async function makeReturnedEdit(copy: Copy, sectionId: string, replacement: string): Promise<ReturnedEdit> {
  const fields = replyFields(copy, sectionId, replacement)
  return { reference: copy.reference, copyDigest: await copyDigest(copy), ...fields }
}

export async function verifyReturnedEdit(input: string, copy: Copy): Promise<ReturnedEdit> {
  const raw = parseDocument(input, '修订回传')
  const digest = await copyDigest(copy)
  if (raw.reference !== copy.reference || raw.copyDigest !== digest) throw new Error('修订回传与选中的签发件不匹配')
  return { reference: copy.reference, copyDigest: digest, ...replyFields(copy, raw.sectionId, raw.replacement) }
}

export function saveReturnedEdit(docket: Docket, edit: ReturnedEdit) {
  findDelivery(docket, edit.reference)
  const same = docket.replies.some(({ edit: known }) =>
    known.reference === edit.reference && known.sectionId === edit.sectionId && known.replacement === edit.replacement,
  )
  if (!same) docket.replies.push({ edit, nextReference: null })
}

export function createRevisedPacket(docket: Docket, edit: ReturnedEdit, version: string): string {
  const candidate = docket.replies.find(item => item.edit.reference === edit.reference &&
    item.edit.sectionId === edit.sectionId && item.edit.replacement === edit.replacement)
  if (!candidate) throw new Error('请先登记修订回传')
  if (candidate.nextReference) return candidate.nextReference
  const original = docket.reviews.find(item => packetKey(item.packet) === edit.reference)
  if (!original || original.state !== '已签发') throw new Error('签发原件无法找到')
  const packet: Packet = {
    ...original.packet,
    revision: editionId(version, '后续材料版本'),
    sections: original.packet.sections.map(section => section.id === edit.sectionId && section.scope === '对方可阅'
      ? { ...section, text: edit.replacement }
      : section),
  }
  register(docket, packet)
  const key = packetKey(packet)
  candidate.nextReference = key
  return key
}

export function registerDispatch(docket: Docket, id: string, references: string[], date: string) {
  id = editionId(id, '交接批号')
  if (!references.length || references.length > 20) throw new Error('请选择 1 至 20 份签发件')
  if (docket.dispatches.some(item => item.id === id)) throw new Error('交接批号已经存在，请打开原批次')
  const copies = [...new Set(references)].map(reference => findDelivery(docket, reference).copy)
  const recipient = copies[0].counterparty
  if (copies.some(copy => copy.counterparty !== recipient)) throw new Error('请将不同交付对象分开交接')
  const encoded = JSON.stringify({ batch: id, recipient, copies }, null, 2)
  readDispatchFile(encoded)
  docket.dispatches.push({ id, recipient, references: copies.map(copy => copy.reference), createdAt: date })
}

export function downloadDispatch(docket: Docket, id: string) {
  const dispatch = docket.dispatches.find(item => item.id === id)
  if (!dispatch) throw new Error('交接批次不存在')
  const copies = dispatch.references.map(reference => findDelivery(docket, reference).copy)
  downloadJson({ batch: dispatch.id, recipient: dispatch.recipient, copies }, `${dispatch.id}-dispatch.json`)
}

type DispatchFile = { batch: string; recipient: string; copies: Copy[] }

export function readDispatchFile(input: string): DispatchFile {
  const raw = parseDocument(input, '合同交接包', 2 * 1024 * 1024)
  const batch = editionId(raw.batch, '交接批号')
  const recipient = text(raw.recipient, '交付对象', 120)
  if (!Array.isArray(raw.copies) || !raw.copies.length || raw.copies.length > 20) throw new Error('交接包需要包含 1 至 20 份签发件')
  const copies = raw.copies.map(value => readCopy(JSON.stringify(value)))
  if (new Set(copies.map(copy => copy.reference)).size !== copies.length || copies.some(copy => copy.counterparty !== recipient)) {
    throw new Error('交接包内的签发件重复或交付对象不一致')
  }
  return { batch, recipient, copies }
}

export function downloadJson(value: Copy | Receipt | ReturnedEdit | DispatchFile | ArchiveCheck | ArchiveCheckReceipt, filename: string) {
  const body = JSON.stringify(value, null, 2)
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.download = filename
  anchor.href = url
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function downloadCopy(copy: Copy) {
  downloadJson(copy, `${copy.documentId}-${copy.revision}.json`)
}

// ────────────────────────────────────────────────────────
// 补交归档交接：可接班的批次化封存，逐件核对、逐件或整批封存
// ────────────────────────────────────────────────────────

function findHandover(docket: Docket, handoverId: string): ArchiveHandover {
  const handover = docket.handovers.find(item => item.id === handoverId)
  if (!handover) throw new Error('请先选中要办理的归档交接')
  return handover
}

function findHandoverItem(handover: ArchiveHandover, reference: string): HandoverItem {
  const item = handover.items.find(entry => entry.reference === reference)
  if (!item) throw new Error('这份实件不在当前归档交接范围内')
  return item
}

// 换发替代件后当前编号会变化，旧回执仍需按原批编号或版本史定位到同一份实件。
function findHandoverItemAcrossVersions(handover: ArchiveHandover, reference: string): HandoverItem {
  const item = handover.items.find(entry =>
    entry.reference === reference
    || entry.originalReference === reference
    || entry.history.some(version => version.reference === reference),
  )
  if (!item) throw new Error('这份实件不在当前归档交接范围内')
  return item
}

function publicCopy(copy: Copy): Copy {
  const sections = copy.sections.filter(section => section.scope === '对方可阅')
  if (!sections.length) throw new Error(`签发件 ${copy.reference} 没有获准对外的段落，不能进入归档交接`)
  return { ...copy, sections }
}

export function createHandover(
  docket: Docket,
  id: string,
  batchId: string,
  references: string[],
  mode: HandoverMode,
  date: string,
): ArchiveHandover {
  id = editionId(id, '归档交接号')
  if (docket.handovers.some(item => item.id === id)) throw new Error('归档交接号已经存在，请打开原交接')
  if (mode !== 'independent' && mode !== 'batch') throw new Error('封存方式无效')
  const batch = docket.dispatches.find(item => item.id === batchId)
  if (!batch) throw new Error('请先登记交接批次，再从批次发起补交归档')
  if (!references.length || references.length > 20) throw new Error('请从批次中选择 1 至 20 份实件')
  const chosen = [...new Set(references)]
  if (chosen.some(reference => !batch.references.includes(reference))) {
    throw new Error('只能选择该交接批次内的签发件')
  }
  const items: HandoverItem[] = chosen.map(reference => {
    const delivery = findDelivery(docket, reference)
    if (!delivery.acknowledgedAt) throw new Error(`签发件 ${reference} 尚未实际签收，不能选入归档交接`)
    const copy = publicCopy(delivery.copy)
    return {
      originalReference: reference,
      reference,
      copyDigest: '',
      copy,
      acknowledgedAt: delivery.acknowledgedAt,
      receiptFailures: [],
      sealedAt: null,
      sealedDigest: null,
      history: [{ reference, copyDigest: '', approvedAt: date }],
    }
  })
  const handover: ArchiveHandover = {
    id,
    batchId,
    recipient: batch.recipient,
    mode,
    references: chosen,
    createdAt: date,
    items,
    packages: [],
  }
  docket.handovers.push(handover)
  return handover
}

export async function hydrateHandoverDigests(docket: Docket, handoverId: string): Promise<void> {
  const handover = findHandover(docket, handoverId)
  for (const item of handover.items) {
    if (!item.copyDigest) item.copyDigest = await copyDigest(item.copy)
    for (const version of item.history) {
      if (version.reference === item.reference && !version.copyDigest) version.copyDigest = item.copyDigest
    }
  }
}

export function recordHandoverFailure(docket: Docket, handoverId: string, reference: string, reason: string): number {
  const handover = findHandover(docket, handoverId)
  const item = findHandoverItemAcrossVersions(handover, reference)
  item.receiptFailures.push(text(reason, '失败原因', 500))
  return item.receiptFailures.length
}

export function recordHandoverReceipt(docket: Docket, handoverId: string, receipt: Receipt): HandoverItem {
  const handover = findHandover(docket, handoverId)
  const item = findHandoverItemAcrossVersions(handover, receipt.reference)
  if (item.sealedAt) throw new Error('这份实件已经封存，不能再登记回执')
  if (receipt.copyDigest !== item.copyDigest) {
    throw new Error('回执与当前获准版本不匹配，已记为失败结果，不能作为实收依据')
  }
  if (item.receipt) {
    if (item.receipt.acknowledgedAt === receipt.acknowledgedAt && item.receipt.copyDigest === receipt.copyDigest) return item
    throw new Error('这份实件已有真实回执，不能重复登记')
  }
  item.receipt = receipt
  item.acknowledgedAt = receipt.acknowledgedAt
  return item
}

export function approveSubstitute(
  docket: Docket,
  handoverId: string,
  reference: string,
  newRevision: string,
  date: string,
): HandoverItem {
  const handover = findHandover(docket, handoverId)
  const item = findHandoverItem(handover, reference)
  if (item.sealedAt) throw new Error('这份实件已经封存，不能再核准替代件')
  if (item.receipt) throw new Error('这份实件已有真实回执，应直接封存而不是换发替代件')
  const documentId = item.copy.documentId
  const key = `${documentId}/${editionId(newRevision, '替代版本')}`
  if (key === reference) throw new Error('替代版本不能与原批版本相同')
  if (item.history.some(version => version.reference === key)) throw new Error('该替代版本已经核准')
  const review = docket.reviews.find(entry => packetKey(entry.packet) === key)
  if (!review || review.state !== '已签发') throw new Error('替代件尚未签发，无法核准')
  const delivery = docket.deliveries.find(entry => entry.copy.reference === key)
  if (!delivery) throw new Error('替代签发件不存在')
  const copy = publicCopy(delivery.copy)
  item.copy = copy
  item.copyDigest = ''
  item.reference = key
  item.acknowledgedAt = null
  item.receiptFailures = []
  item.history.push({ reference: key, copyDigest: '', approvedAt: date })
  return item
}

export async function sealHandoverItem(
  docket: Docket,
  handoverId: string,
  reference: string,
  date: string,
): Promise<ArchiveCheck> {
  const handover = findHandover(docket, handoverId)
  if (handover.mode !== 'independent') throw new Error('完整封存方式必须等整批核准签收后一次封存')
  const item = findHandoverItem(handover, reference)
  if (item.sealedAt) return buildArchiveCheck(handover)
  if (!item.receipt) throw new Error('替代件或原件尚未取得真实回执，不能封存')
  if (!item.copyDigest) item.copyDigest = await copyDigest(item.copy)
  item.sealedAt = date
  item.sealedDigest = item.copyDigest
  return buildArchiveCheck(handover)
}

export async function completeHandover(docket: Docket, handoverId: string, date: string): Promise<ArchiveCheck> {
  const handover = findHandover(docket, handoverId)
  if (handover.mode !== 'batch') throw new Error('独立封存方式按件直接交档，不做整批封存')
  if (!handover.items.length) throw new Error('归档交接没有实件')
  if (handover.items.some(item => !item.receipt)) throw new Error('还有实件未取得真实回执，不能整批封存')
  for (const item of handover.items) {
    if (!item.copyDigest) item.copyDigest = await copyDigest(item.copy)
  }
  for (const item of handover.items) {
    if (!item.sealedAt) {
      item.sealedAt = date
      item.sealedDigest = item.copyDigest
    }
  }
  return buildArchiveCheck(handover)
}

export function buildArchiveCheck(handover: ArchiveHandover): ArchiveCheck {
  const copies = handover.items
    .filter(item => item.sealedAt)
    .map(item => publicCopy(item.copy))
  if (!copies.length) throw new Error('还没有已封存实件，不能生成档案查验件')
  const signature = copies.map(copy => copy.reference).join('|')
  const existing = handover.packages.find(record => record.copies.map(copy => copy.reference).join('|') === signature)
  const packagedAt = existing ? existing.packagedAt : new Date().toISOString()
  const check: ArchiveCheck = { handoverId: handover.id, packagedAt, copies }
  readArchiveCheck(JSON.stringify(check))
  if (!existing) handover.packages.push({ packagedAt, copies })
  return check
}

export function readArchiveCheck(input: string): ArchiveCheck {
  const raw = parseDocument(input, '档案查验件', 2 * 1024 * 1024)
  const handoverId = editionId(raw.handoverId, '归档交接号')
  const packagedAt = timestamp(raw.packagedAt)
  if (!Array.isArray(raw.copies) || !raw.copies.length || raw.copies.length > 20) {
    throw new Error('档案查验件需要包含 1 至 20 份已封存实件')
  }
  const copies = raw.copies.map(value => readCopy(JSON.stringify(value)))
  if (new Set(copies.map(copy => copy.reference)).size !== copies.length) throw new Error('查验件内的实件重复')
  if (copies.some(copy => copy.sections.some(section => section.scope !== '对方可阅'))) {
    throw new Error('查验件只能保留当次获准的对外段落')
  }
  return { handoverId, packagedAt, copies }
}

export async function makeArchiveCheckReceipt(check: ArchiveCheck, reference: string, checkedAt = new Date().toISOString()): Promise<ArchiveCheckReceipt> {
  const copy = check.copies.find(item => item.reference === reference)
  if (!copy) throw new Error('这份实件不在档案查验件范围内')
  return {
    handoverId: check.handoverId,
    packagedAt: check.packagedAt,
    reference,
    copyDigest: await copyDigest(copy),
    checkedAt: timestamp(checkedAt),
  }
}

export async function verifyArchiveCheckReceipt(input: string, check: ArchiveCheck): Promise<ArchiveCheckReceipt> {
  const raw = parseDocument(input, '档案查验回执')
  const handoverId = editionId(raw.handoverId, '归档交接号')
  if (handoverId !== check.handoverId || raw.packagedAt !== check.packagedAt) {
    throw new Error('查验回执与打开的档案查验件不匹配')
  }
  const reference = text(raw.reference, '签发编号', 97)
  const copy = check.copies.find(item => item.reference === reference)
  if (!copy) throw new Error('这份实件不在档案查验件范围内')
  const digest = await copyDigest(copy)
  if (raw.copyDigest !== digest) throw new Error('查验回执摘要与实件不匹配')
  const checkedAt = timestamp(raw.checkedAt)
  if (checkedAt < check.packagedAt) throw new Error('查验时间早于封存时间')
  return { handoverId, packagedAt: check.packagedAt, reference, copyDigest: digest, checkedAt }
}

export function handoverRecovery(handover: ArchiveHandover): {
  id: string
  mode: HandoverMode
  items: Array<{
    reference: string
    currentReference: string
    sealed: boolean
    sealedAt: string | null
    acknowledgedAt: string | null
    hasRealReceipt: boolean
    receiptFailures: number
    history: HandoverVersion[]
  }>
  firstPackageReferences: string[]
  packageCount: number
} {
  return {
    id: handover.id,
    mode: handover.mode,
    items: handover.items.map(item => ({
      reference: item.originalReference,
      currentReference: item.reference,
      sealed: !!item.sealedAt,
      sealedAt: item.sealedAt,
      acknowledgedAt: item.acknowledgedAt,
      hasRealReceipt: !!item.receipt,
      receiptFailures: item.receiptFailures.length,
      history: item.history.map(version => ({ ...version })),
    })),
    firstPackageReferences: handover.packages[0]?.copies.map(copy => copy.reference) ?? [],
    packageCount: handover.packages.length,
  }
}
