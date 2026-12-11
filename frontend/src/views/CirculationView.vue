<template>
  <section class="page circulation">
    <div class="page-head"><h2>合同材料流转</h2></div>
    <section class="desk-panel" aria-labelledby="intake-title">
      <h3 id="intake-title">收件登记</h3>
      <div class="desk-actions">
        <button class="btn" type="button" @click="input = JSON.stringify(samplePacket, null, 2)">填入示例材料</button>
        <label>从文件选择 <input type="file" accept="application/json,.json" @change="chooseFile" /></label>
      </div>
      <label class="desk-field">材料 JSON
        <textarea v-model="input" rows="5" spellcheck="false" />
      </label>
      <button class="btn primary" type="button" @click="receive">登记材料</button>
    </section>

    <p v-if="message" class="desk-feedback" role="status">{{ message }}</p>
    <section class="desk-panel" aria-labelledby="review-title">
      <h3 id="review-title">审阅记录</h3>
      <label v-if="docket.reviews.length" class="desk-field">合同与版本
        <select v-model="reviewKey" @change="reason = ''">
          <option value="">请选择材料</option>
          <option v-for="review in docket.reviews" :key="packetKey(review.packet)" :value="packetKey(review.packet)">
            {{ packetKey(review.packet) }} · {{ review.state }}
          </option>
        </select>
      </label>
      <p v-else>还没有登记的材料。</p>
      <template v-if="current">
        <p>交付对象 {{ current.packet.counterparty }}</p>
        <div class="desk-columns">
          <section aria-label="经办原件">
            <h4>经办原件</h4>
            <ContractSections :sections="current.packet.sections" show-scope />
          </section>
          <section aria-label="交付预览">
            <h4>交付预览</h4>
            <ContractSections v-if="visibleSections.length" :sections="visibleSections" />
            <p v-else>没有可交付正文。</p>
          </section>
        </div>
        <template v-if="current.state === '待审阅'">
          <button class="btn primary" type="button" @click="issueCurrent">签发给交付对象</button>
          <label class="desk-field">退回原因 <input v-model="reason" maxlength="1000" /></label>
          <button class="btn" type="button" @click="returnCurrent">退回材料</button>
        </template>
        <p v-else-if="current.reason">退回原因 {{ current.reason }}</p>
      </template>
    </section>

    <section class="desk-panel" aria-labelledby="delivery-title">
      <h3 id="delivery-title">签发和归档</h3>
      <RouterLink to="/delivery-reader">打开交付件查验页</RouterLink>
      <label v-if="docket.deliveries.length" class="desk-field">签发编号
        <select v-model="deliveryKey">
          <option value="">请选择签发件</option>
          <option v-for="item in docket.deliveries" :key="item.copy.reference" :value="item.copy.reference">
            {{ item.copy.reference }} · {{ item.copy.counterparty }}
          </option>
        </select>
      </label>
      <p v-else>还没有签发件。</p>
      <article v-if="delivery" aria-label="交付件">
        <p>{{ delivery.copy.reference }} · {{ delivery.copy.counterparty }}</p>
        <ContractSections :sections="delivery.copy.sections" />
        <p v-if="delivery.acknowledgedAt">已登记收件回执<span v-if="delivery.receipt">（文件已核对）</span></p>
        <p v-if="delivery.archivedAt">已归档</p>
        <div class="desk-actions">
          <button class="btn" type="button" @click="downloadCopy(delivery.copy)">下载交付件</button>
          <button class="btn" type="button" :disabled="!!delivery.acknowledgedAt" @click="markReceived">手工登记收件回执</button>
          <label>核对收件回执文件 <input type="file" accept="application/json,.json" :disabled="!!delivery.archivedAt" @change="checkReceiptFile" /></label>
          <button class="btn" type="button" :disabled="!delivery.acknowledgedAt || !!delivery.archivedAt" @click="markArchived">归档交付件</button>
        </div>
      </article>
    </section>
    <section class="desk-panel" aria-labelledby="dispatch-title">
      <h3 id="dispatch-title">交接批次</h3>
      <form v-if="docket.deliveries.length" @submit.prevent="createDispatch">
        <label class="desk-field">交接批号 <input v-model="dispatchId" required maxlength="48" /></label>
        <fieldset>
          <legend>选入签发件</legend>
          <div v-for="item in docket.deliveries" :key="item.copy.reference">
            <label><input v-model="dispatchReferences" type="checkbox" :value="item.copy.reference" /> {{ item.copy.reference }} · {{ item.copy.counterparty }}</label>
          </div>
        </fieldset>
        <button class="btn" type="submit">登记交接批次</button>
      </form>
      <p v-else>签发后可将多份材料整理为一个交接包。</p>
      <ul class="reply-list">
        <li v-for="item in docket.dispatches" :key="item.id">
          {{ item.id }} · {{ item.recipient }} · {{ item.references.length }} 份
          <button class="btn" type="button" @click="exportDispatch(item.id)">下载交接包</button>
        </li>
      </ul>
    </section>
    <section class="desk-panel handover-panel" aria-labelledby="handover-title">
      <h3 id="handover-title">补交归档交接</h3>
      <p class="desk-hint">从交接批次多选实际已签收材料发起，逐件核对办结范围；重启工作台后仍可从原批恢复办理。接班人在<RouterLink to="/archive-check">档案查验页</RouterLink>逐件打开并签收。</p>
      <form v-if="docket.dispatches.length" @submit.prevent="openHandover">
        <div class="desk-columns">
          <label class="desk-field">来源交接批次
            <select v-model="handoverBatchId" required>
              <option value="">请选择批次</option>
              <option v-for="batch in docket.dispatches" :key="batch.id" :value="batch.id">
                {{ batch.id }} · {{ batch.recipient }} · {{ batch.references.length }} 份
              </option>
            </select>
          </label>
          <label class="desk-field">归档交接号 <input v-model="handoverId" required maxlength="48" placeholder="如 H-20261211-01" /></label>
          <label class="desk-field">封存方式
            <select v-model="handoverMode">
              <option value="independent">独立封存：逐件直接交档，先交已就绪实件</option>
              <option value="batch">完整封存：原批保留，全部核准签收后一次封存</option>
            </select>
          </label>
        </div>
        <fieldset v-if="batchOptions.length">
          <legend>选入实件（仅限批次内已实际签收的签发件）</legend>
          <div v-for="option in batchOptions" :key="option.reference">
            <label :class="{ 'is-disabled': !option.acknowledged }">
              <input v-model="handoverReferences" type="checkbox" :value="option.reference" :disabled="!option.acknowledged" />
              {{ option.reference }} · {{ option.acknowledged ? '已签收' : '未签收，不可选' }}
            </label>
          </div>
        </fieldset>
        <button class="btn primary" type="submit">发起补交归档交接</button>
      </form>
      <p v-else>先在上方登记交接批次，才能发起补交归档。</p>

      <ul v-if="docket.handovers.length" class="reply-list handover-list">
        <li v-for="handover in docket.handovers" :key="handover.id">
          <button class="btn" type="button" @click="activeHandoverId = handover.id">
            {{ handover.id }} · 批次 {{ handover.batchId }} · {{ handover.mode === 'independent' ? '独立封存' : '完整封存' }}
            · {{ handover.items.filter(item => item.sealedAt).length }}/{{ handover.items.length }} 已封存
          </button>
        </li>
      </ul>

      <article v-if="activeHandover" class="handover-detail" aria-live="polite">
        <header class="handover-head">
          <h4>交接 {{ activeHandover.id }}（来源批次 {{ activeHandover.batchId }}）</h4>
          <p>交付对象 {{ activeHandover.recipient }} · {{ activeHandover.mode === 'independent' ? '临时独立封存，逐件直接交档' : '原批保留，完整封存' }}</p>
          <button class="btn" type="button" @click="downloadArchiveCheck">下载档案查验件（仅已封存实件）</button>
        </header>
        <div v-for="item in activeHandover.items" :key="item.originalReference" class="handover-item">
          <h5>
            原批 {{ item.originalReference }}
            <span v-if="item.reference !== item.originalReference">→ 当前获准 {{ item.reference }}</span>
            <span v-if="item.sealedAt" class="tag tag-sealed">已封存 {{ item.sealedAt }}</span>
            <span v-else class="tag tag-pending">未封存</span>
          </h5>
          <ContractSections :sections="item.copy.sections" />
          <p class="desk-hint">
            版本史：<span v-for="(version, index) in item.history" :key="version.reference">
              {{ version.reference }}<span v-if="index < item.history.length - 1">、</span>
            </span>
          </p>
          <p v-if="item.receipt" class="desk-hint">真实回执 {{ item.receipt.acknowledgedAt }}，摘要 {{ shortDigest(item.receipt.copyDigest) }}</p>
          <ul v-if="item.receiptFailures.length" class="failure-list">
            <li v-for="(failure, index) in item.receiptFailures" :key="`${index}-${failure}`">失败 {{ index + 1 }}：{{ failure }}</li>
          </ul>
          <template v-if="!item.sealedAt">
            <div class="desk-actions">
              <label>核对真实回执文件
                <input type="file" accept="application/json,.json" @change="event => checkHandoverReceipt(event, item.reference)" />
              </label>
              <button class="btn" type="button" @click="markHandoverFailure(item.reference)">登记一次回执失败</button>
            </div>
            <form v-if="!item.receipt" class="desk-actions" @submit.prevent="event => submitSubstitute(event, item.originalReference)">
              <label>替代版本（同合同已签发的新版本）<input name="revision" required maxlength="48" placeholder="如 R2" /></label>
              <button class="btn" type="submit">核准替代件</button>
            </form>
            <button
              v-if="activeHandover.mode === 'independent'"
              class="btn primary"
              type="button"
              :disabled="!item.receipt"
              @click="sealItem(item.reference)"
            >独立封存并交档</button>
          </template>
        </div>
        <button
          v-if="activeHandover.mode === 'batch'"
          class="btn primary"
          type="button"
          :disabled="activeHandover.items.some(item => !item.receipt) || activeHandover.items.every(item => item.sealedAt)"
          @click="sealBatch"
        >全部核准且真签收，完整封存</button>
      </article>
    </section>

    <section v-if="delivery" class="desk-panel" aria-labelledby="reply-title">
      <h3 id="reply-title">办理修订回传</h3>
      <label>选择修订回传文件 <input type="file" accept="application/json,.json" @change="readReplyFile" /></label>
      <p v-if="!replies.length">此签发件没有登记回传。</p>
      <ul v-else class="reply-list">
        <li v-for="reply in replies" :key="JSON.stringify(reply.edit)">
          <p>{{ reply.edit.sectionId }} · {{ reply.edit.replacement }}</p>
          <button v-if="reply.nextReference" class="btn" type="button" @click="reviewKey = reply.nextReference || ''">打开后续材料</button>
          <form v-else @submit.prevent="revise(reply.edit, $event)">
            <label>后续版本 <input name="version" required maxlength="48" /></label>
            <button class="btn" type="submit">创建后续材料</button>
          </form>
        </li>
      </ul>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { listRows } from '@/data/local-store'
import ContractSections from '@/components/ContractSections.vue'
import {
  acknowledge, approveSubstitute, archiveCopy, buildArchiveCheck, completeHandover, copyDigest, counterpartySections,
  createHandover, createRevisedPacket, downloadCopy, downloadDispatch, downloadJson, hydrateHandoverDigests, issue,
  loadDocket, packetKey, readPacket, recordHandoverFailure, recordHandoverReceipt, recordReceipt, register, registerDispatch,
  returnForChange, samplePacket, saveReturnedEdit, sealHandoverItem, updateDocket, verifyReceipt, verifyReturnedEdit,
} from '@/domain/material-circulation'
import type { Docket, HandoverMode, ReturnedEdit } from '@/domain/material-circulation'

const docket = ref<Docket>({ reviews: [], deliveries: [], replies: [], dispatches: [], handovers: [] })
const route = useRoute()
const input = ref('')
const message = ref('')
const reason = ref('')
const reviewKey = ref('')
const deliveryKey = ref('')
const dispatchId = ref('')
const dispatchReferences = ref<string[]>([])
const handoverId = ref('')
const handoverBatchId = ref('')
const handoverMode = ref<HandoverMode>('independent')
const handoverReferences = ref<string[]>([])
const activeHandoverId = ref('')
const current = computed(() => docket.value.reviews.find(review => packetKey(review.packet) === reviewKey.value))
const visibleSections = computed(() => current.value ? counterpartySections(current.value.packet) : [])
const delivery = computed(() => docket.value.deliveries.find(item => item.copy.reference === deliveryKey.value))

const replies = computed(() => docket.value.replies.filter(item => item.edit.reference === deliveryKey.value))

const batchOptions = computed(() => {
  const batch = docket.value.dispatches.find(item => item.id === handoverBatchId.value)
  if (!batch) return []
  return batch.references.map(reference => {
    const item = docket.value.deliveries.find(delivery => delivery.copy.reference === reference)
    return { reference, acknowledged: !!item?.acknowledgedAt }
  })
})
const activeHandover = computed(() => docket.value.handovers.find(item => item.id === activeHandoverId.value) ?? null)

function refresh() {
  try {
    docket.value = loadDocket(localStorage)
  } catch {
    message.value = '本地材料记录无法读取，请保留原记录以备核查。'
  }
}

function prepareSource() {
  const contract = route.query.contract
  if (typeof contract !== 'string' || !contract) return
  const rows = listRows('clause').filter(row => row['文档编号'] === contract && row.status === '已核准')
  if (!rows.length) {
    message.value = '这份合同没有已核准条款。'
    return
  }
  input.value = JSON.stringify({
    documentId: contract,
    revision: '',
    counterparty: '',
    sections: rows.map(row => ({
      id: `clause-${row.id}`,
      text: String(row['条款正文'] ?? ''),
      format: '正文',
      scope: '仅供经办',
    })),
  }, null, 2)
  message.value = '已载入核准条款。请确认版本、交付对象及每段的阅览范围。'
}

onMounted(() => {
  refresh()
  prepareSource()
  window.addEventListener('storage', refresh)
})
onUnmounted(() => window.removeEventListener('storage', refresh))

async function chooseFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  try {
    if (file.size > 256 * 1024) throw new Error('材料超过 256 KiB')
    input.value = await file.text()
    message.value = '文件已载入，确认内容后登记。'
  } catch (error) {
    message.value = error instanceof Error ? error.message : '文件无法读取'
  } finally {
    target.value = ''
  }
}

function change(action: (current: Docket) => void, feedback: string): boolean {
  try {
    docket.value = updateDocket(localStorage, action)
    message.value = feedback
    return true
  } catch (error) {
    message.value = error instanceof Error ? error.message : '材料无法办理'
    return false
  }
}

function receive() {
  let key = ''
  if (change(data => {
    const packet = readPacket(input.value)
    register(data, packet)
    key = packetKey(packet)
  }, '材料已登记。')) {
    reviewKey.value = key
    reason.value = ''
    input.value = ''
  }
}

function issueCurrent() {
  if (change(data => issue(data, reviewKey.value, new Date().toISOString()), '交付件已签发。')) {
    deliveryKey.value = reviewKey.value
  }
}

function returnCurrent() {
  if (change(data => returnForChange(data, reviewKey.value, reason.value), '材料已退回。')) reason.value = ''
}

async function checkReceiptFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  const copy = delivery.value?.copy
  if (!copy || !file) return
  try {
    if (file.size > 8192) throw new Error('收件回执文件超过 8 KiB')
    const receipt = await verifyReceipt(await file.text(), copy)
    if (deliveryKey.value !== copy.reference) throw new Error('选中的签发件已改变，请重新选择回执文件')
    change(data => recordReceipt(data, receipt), '收件回执文件已核对。')
  } catch (error) {
    message.value = error instanceof Error ? error.message : '收件回执无法核对'
  } finally {
    target.value = ''
  }
}

async function readReplyFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  const copy = delivery.value?.copy
  if (!copy || !file) return
  try {
    if (file.size > 16 * 1024) throw new Error('修订回传文件超过 16 KiB')
    const edit = await verifyReturnedEdit(await file.text(), copy)
    if (deliveryKey.value !== copy.reference) throw new Error('签发件已切换，请重新选择回传文件')
    change(data => saveReturnedEdit(data, edit), '修订回传已登记。')
  } catch (error) {
    message.value = error instanceof Error ? error.message : '修订回传无法办理'
  } finally {
    target.value = ''
  }
}

function revise(edit: ReturnedEdit, event: Event) {
  const form = event.target as HTMLFormElement
  const version = String(new FormData(form).get('version') ?? '')
  let next = ''
  if (change(data => { next = createRevisedPacket(data, edit, version) }, '后续材料已登记，等待审阅。')) {
    reviewKey.value = next
    reason.value = ''
  }
}

function createDispatch() {
  if (change(data => registerDispatch(data, dispatchId.value, dispatchReferences.value, new Date().toISOString()), '交接批次已登记。')) {
    dispatchId.value = ''
    dispatchReferences.value = []
  }
}

function exportDispatch(id: string) {
  try {
    downloadDispatch(loadDocket(localStorage), id)
  } catch (error) {
    message.value = error instanceof Error ? error.message : '交接包无法下载'
  }
}

function markReceived() {
  change(data => acknowledge(data, deliveryKey.value, new Date().toISOString()), '收件回执已登记。')
}

function markArchived() {
  change(data => archiveCopy(data, deliveryKey.value, new Date().toISOString()), '交付件已归档。')
}

// 交接写操作可能并发（摘要补算、回执核对、封存），统一排队避免互相覆盖本地台账。
let handoverQueue: Promise<unknown> = Promise.resolve()
function enqueueHandover(action: () => Promise<unknown> | unknown): Promise<unknown> {
  const run = handoverQueue.then(action, action)
  handoverQueue = run.catch(() => {})
  return run
}

// ── 补交归档交接 ──

function openHandover() {
  let created = ''
  const ok = change(data => {
    const handover = createHandover(
      data, handoverId.value, handoverBatchId.value, handoverReferences.value, handoverMode.value, new Date().toISOString(),
    )
    created = handover.id
  }, '补交归档交接已发起，请逐件核对。')
  if (!ok) return
  activeHandoverId.value = created
  void enqueueHandover(() => hydrate(created))
  handoverId.value = ''
  handoverReferences.value = []
}

async function hydrate(id: string) {
  try {
    await updateDocketAsync(localStorage, current => hydrateHandoverDigests(current, id))
    refresh()
  } catch (error) {
    message.value = error instanceof Error ? error.message : '交接摘要无法计算'
  }
}

async function checkHandoverReceipt(event: Event, reference: string) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  const handover = activeHandover.value
  const item = handover?.items.find(entry => entry.reference === reference)
  if (!file || !handover || !item) return
  await enqueueHandover(async () => {
    try {
      if (file.size > 8192) throw new Error('收件回执文件超过 8 KiB')
      const raw = JSON.parse(await file.text()) as { reference?: unknown; copyDigest?: unknown; acknowledgedAt?: unknown }
      if (raw.reference !== item.reference || typeof raw.copyDigest !== 'string') throw new Error('回执与当前获准版本不匹配')
      const digest = await copyDigest(item.copy)
      if (raw.copyDigest !== digest) throw new Error('回执与当前获准版本不匹配，已记为失败结果，不能作为实收依据')
      const receipt = await verifyReceipt(await file.text(), item.copy)
      if (activeHandoverId.value !== handover.id) throw new Error('选中的交接已切换，请重新选择回执文件')
      change(data => recordHandoverReceipt(data, handover.id, receipt), '真实回执已核对，可封存这份实件。')
    } catch (error) {
      const text = error instanceof Error ? error.message : '收件回执无法核对'
      message.value = text
      change(data => recordHandoverFailure(data, handover.id, reference, text), text)
    } finally {
      target.value = ''
    }
  })
}

function markHandoverFailure(reference: string) {
  const handover = activeHandover.value
  if (!handover) return
  void enqueueHandover(() =>
    change(data => recordHandoverFailure(data, handover.id, reference, '值班核对未通过'), '已登记一条失败结果。'))
}

function submitSubstitute(event: Event, originalReference: string) {
  const form = event.target as HTMLFormElement
  const revision = String(new FormData(form).get('revision') ?? '')
  const handover = activeHandover.value
  if (!handover) return
  const ok = change(
    data => approveSubstitute(data, handover.id, originalReference, revision, new Date().toISOString()),
    '替代件已核准，等待收件人实际签收。',
  )
  if (ok) void enqueueHandover(() => hydrate(handover.id))
}

function sealItem(reference: string) {
  const handover = activeHandover.value
  if (!handover) return
  void enqueueHandover(async () => {
    try {
      const check = await updateDocketAsync(localStorage, current =>
        sealHandoverItem(current, handover.id, reference, new Date().toISOString()),
      )
      refresh()
      message.value = `实件已独立封存，本次档案查验件含 ${check.copies.length} 份。`
    } catch (error) {
      message.value = error instanceof Error ? error.message : '封存无法办理'
    }
  })
}

function sealBatch() {
  const handover = activeHandover.value
  if (!handover) return
  void enqueueHandover(async () => {
    try {
      const check = await updateDocketAsync(localStorage, current =>
        completeHandover(current, handover.id, new Date().toISOString()),
      )
      refresh()
      message.value = `整批已完整封存，档案查验件含 ${check.copies.length} 份。`
    } catch (error) {
      message.value = error instanceof Error ? error.message : '整批封存无法办理'
    }
  })
}

function downloadArchiveCheck() {
  const handover = activeHandover.value
  if (!handover) return
  try {
    const check = buildArchiveCheck(handover)
    downloadJson(check, `${handover.id}-archive-check.json`)
    message.value = '档案查验件已下载，只包含当次获准的对外段落。'
  } catch (error) {
    message.value = error instanceof Error ? error.message : '档案查验件无法生成'
  }
}

function shortDigest(digest: string): string {
  return digest.length > 12 ? `${digest.slice(0, 12)}…` : digest
}

// updateDocket 只接受同步变更；封存与摘要计算是异步的，用这个助手保持同一份持久化语义。
async function updateDocketAsync<T>(storage: Storage, action: (current: Docket) => Promise<T> | T): Promise<T> {
  const current = loadDocket(storage)
  const result = await action(current)
  storage.setItem('contract-review-desk:circulation:v1', JSON.stringify(current))
  return result
}
</script>

<style scoped>
.circulation { max-width: 72rem; }
.desk-panel { margin-block: 1rem; padding: 1rem; border: 1px solid #d7dee8; border-radius: .5rem; background: white; }
.desk-panel h3 { margin: 0 0 .8rem; }
.desk-actions { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem; }
.desk-field { display: grid; gap: .35rem; margin-block: .75rem; max-width: 44rem; }
.desk-field textarea, .desk-field input, .desk-field select { font: inherit; padding: .5rem; border: 1px solid #aab5c3; border-radius: .3rem; width: 100%; }
.desk-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 1rem; margin-block: .75rem; }
.desk-columns section { padding: .7rem; background: #f6f8fa; border-radius: .3rem; }
.desk-columns h4 { margin: 0; }
.desk-feedback { padding: .7rem; background: #eef4fc; }
.reply-list { padding-inline-start: 1.5rem; }
.desk-hint { color: #4b5563; font-size: .92rem; }
.handover-list { margin-block: .8rem; }
.handover-detail { margin-block-start: 1rem; padding: .9rem; border: 1px solid #b8c4d4; border-radius: .4rem; background: #f8fafc; }
.handover-head { display: grid; gap: .4rem; justify-items: start; }
.handover-item { margin-block: .8rem; padding: .7rem; border: 1px solid #d7dee8; border-radius: .4rem; background: white; }
.handover-item h5 { margin: 0 0 .4rem; display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
.tag { font-size: .8rem; padding: .1rem .45rem; border-radius: 1rem; }
.tag-sealed { background: #dcf5e7; color: #176c3b; }
.tag-pending { background: #fdeed8; color: #92590c; }
.is-disabled { color: #8a94a3; }
.failure-list { color: #9b2c2c; padding-inline-start: 1.4rem; margin: .3rem 0; }
</style>
