<template>
  <section class="page">
    <div class="page-head"><h2>档案查验</h2></div>
    <p class="reader-hint">打开档案员导出的档案查验件，逐件打开核对正文与格式，并对每份实件单独签收。查验件只含当次获准的对外段落。</p>
    <label class="reader-field">选择档案查验件
      <input type="file" accept="application/json,.json" @change="openCheck" />
    </label>
    <p v-if="message" role="status">{{ message }}</p>

    <template v-if="check">
      <header class="check-head">
        <h3>归档交接 {{ check.handoverId }}</h3>
        <p>封存时间 {{ check.packagedAt }} · 共 {{ check.copies.length }} 份实件</p>
      </header>
      <label class="reader-field">逐件打开
        <select v-model="reference">
          <option value="">请选择要查验的实件</option>
          <option v-for="copy in check.copies" :key="copy.reference" :value="copy.reference">{{ copy.reference }}</option>
        </select>
      </label>

      <article v-if="copy" aria-label="查验中的实件">
        <h4>{{ copy.reference }}</h4>
        <p>交付对象 {{ copy.counterparty }} · 签发时间 {{ copy.issuedAt }}</p>
        <ContractSections :sections="copy.sections" />
        <p class="reader-hint" v-if="copy.sections.every(section => section.scope === '对方可阅')">
          已逐段核对：全部为对方可阅段落，共 {{ copy.sections.length }} 段。
        </p>
        <button class="btn primary" type="button" :disabled="busy || signedReferences.has(copy.reference)" @click="sign">
          {{ signedReferences.has(copy.reference) ? '该实件已签收' : '签收这份实件并下载查验回执' }}
        </button>
      </article>

      <section v-if="signedReferences.size" class="signed-summary" aria-label="本次查验签收范围">
        <h4>本次查验已签收范围（{{ signedReferences.size }}/{{ check.copies.length }}）</h4>
        <ol>
          <li v-for="reference in [...signedReferences]" :key="reference">{{ reference }}</li>
        </ol>
        <p class="reader-hint">每份查验回执只对应一份具体实件，不代表整批其他实件已签收。</p>
      </section>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import ContractSections from '@/components/ContractSections.vue'
import {
  downloadJson, makeArchiveCheckReceipt, readArchiveCheck, verifyArchiveCheckReceipt,
} from '@/domain/material-circulation'
import type { ArchiveCheck } from '@/domain/material-circulation'

const check = ref<ArchiveCheck | null>(null)
const reference = ref('')
const message = ref('')
const busy = ref(false)
const signedReferences = ref<Set<string>>(new Set())
const copy = computed(() => check.value?.copies.find(item => item.reference === reference.value) ?? null)

async function openCheck(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  target.value = ''
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('档案查验件超过 2 MiB')
    check.value = readArchiveCheck(await file.text())
    reference.value = ''
    signedReferences.value = new Set()
    message.value = `档案查验件已打开：${check.value.copies.length} 份已封存实件。`
  } catch (error) {
    check.value = null
    message.value = error instanceof Error ? error.message : '档案查验件无法打开'
  }
}

async function sign() {
  const opened = check.value
  const selected = copy.value
  if (!opened || !selected || busy.value) return
  busy.value = true
  try {
    const receipt = await makeArchiveCheckReceipt(opened, selected.reference)
    await verifyArchiveCheckReceipt(JSON.stringify(receipt), opened)
    downloadJson(receipt, `${opened.handoverId}-${selected.reference}-check-receipt.json`)
    signedReferences.value = new Set([...signedReferences.value, selected.reference])
    message.value = `实件 ${selected.reference} 已签收，查验回执已下载。`
  } catch (error) {
    message.value = error instanceof Error ? error.message : '查验回执无法生成'
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.reader-field { display: block; margin-block: .65rem; max-width: 42rem; }
.reader-hint { color: #4b5563; }
.check-head { margin-block: 1rem .4rem; }
.signed-summary { margin-block-start: 1.2rem; padding: .8rem; border: 1px solid #b8c4d4; border-radius: .4rem; background: #f6f8fa; }
.signed-summary ol { padding-inline-start: 1.5rem; }
</style>
