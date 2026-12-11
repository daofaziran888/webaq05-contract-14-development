import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { mount, flushPromises, type DOMWrapper } from '@vue/test-utils'
import CirculationView from '@/views/CirculationView.vue'
import { loadDocket, updateDocket, acknowledge, copyDigest, issue, register, registerDispatch } from '@/domain/material-circulation'
import type { Packet } from '@/domain/material-circulation'

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

const STORAGE_KEY = 'contract-review-desk:circulation:v1'

function packet(documentId: string, revision: string, text: string): Packet {
  return {
    documentId,
    revision,
    counterparty: '北岭设备合作方',
    sections: [
      { id: 'delivery', text, format: '重点', scope: '对方可阅' },
      { id: 'legal-note', text: '内部安排', format: '强调', scope: '仅供经办' },
    ],
  }
}

function seed() {
  localStorage.clear()
  updateDocket(localStorage, docket => {
    register(docket, packet('HT-041', 'R1', '第一件交付资格不变'))
    register(docket, packet('HT-042', 'R1', '第二件公开正文待收窄'))
    issue(docket, 'HT-041/R1', '2026-12-11T01:00:00.000Z')
    issue(docket, 'HT-042/R1', '2026-12-11T01:05:00.000Z')
    acknowledge(docket, 'HT-041/R1', '2026-12-11T02:00:00.000Z')
    acknowledge(docket, 'HT-042/R1', '2026-12-11T02:05:00.000Z')
    registerDispatch(docket, 'B1', ['HT-041/R1', 'HT-042/R1'], '2026-12-11T02:30:00.000Z')
  })
}

function setSelect(wrapper: ReturnType<typeof mount>, selector: string, value: string) {
  const select = wrapper.find(selector).element as HTMLSelectElement
  select.value = value
  select.dispatchEvent(new Event('input', { bubbles: true }))
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

async function uploadInto(input: DOMWrapper<Element>, content: string, name = 'receipt.json') {
  const file = new File([content], name, { type: 'application/json' })
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
  await flushPromises()
}

async function settle() {
  await new Promise(resolve => setTimeout(resolve, 0))
  await flushPromises()
}

async function waitForStored(predicate: (docket: ReturnType<typeof loadDocket>) => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10))
    if (predicate(loadDocket(localStorage))) return
  }
  throw new Error('等待本地交接台账更新超时')
}

async function openHandoverForm(wrapper: ReturnType<typeof mount>, handover: string, picks: number[]) {
  setSelect(wrapper, '.handover-panel select', 'B1')
  await flushPromises()
  await wrapper.find('.handover-panel input[maxlength="48"]').setValue(handover)
  const checkboxes = wrapper.findAll('.handover-panel fieldset input[type="checkbox"]')
  for (const index of picks) await checkboxes[index].setValue(true)
  await wrapper.find('.handover-panel > form button[type="submit"]').trigger('submit')
  await settle()
  await wrapper.find('.handover-list button').trigger('click')
  await flushPromises()
}

describe('CirculationView 补交归档交接面板', () => {
  beforeEach(seed)
  afterEach(() => localStorage.clear())

  it('独立封存：第一件先交档，首个查验包只含第一件，重启后仍能恢复办理状态', async () => {
    const wrapper = mount(CirculationView, { attachTo: document.body, global: { stubs: { RouterLink: true } } })
    await flushPromises()

    await openHandoverForm(wrapper, 'H1', [0, 1])

    expect(loadDocket(localStorage).handovers[0].id).toBe('H1')
    const detail = wrapper.find('.handover-detail')
    expect(detail.exists()).toBe(true)
    const items = detail.findAll('.handover-item')
    expect(items).toHaveLength(2)
    expect(items[0].text()).toContain('未封存')

    // 第一件上传真实回执并独立封存
    const receiptFiles = wrapper.findAll('.handover-item input[type="file"]')
    expect(receiptFiles).toHaveLength(2)
    const firstCopy = loadDocket(localStorage).handovers[0].items[0].copy
    const hex = await copyDigest(firstCopy)
    const receipt = JSON.stringify({
      reference: 'HT-041/R1',
      copyDigest: hex,
      acknowledgedAt: '2026-12-11T05:30:00.000Z',
    })
    await uploadInto(receiptFiles[0], receipt)
    await waitForStored(docket => !!docket.handovers[0].items[0].receipt)
    expect(wrapper.text()).toContain('真实回执已核对')

    await detail.find('button.primary').trigger('click')
    await waitForStored(docket => !!docket.handovers[0].items[0].sealedAt)
    const docket = loadDocket(localStorage)
    expect(docket.handovers[0].items[0].sealedAt).toBeTruthy()
    expect(docket.handovers[0].packages[0].copies.map(copy => copy.reference)).toEqual(['HT-041/R1'])
    expect(wrapper.text()).toContain('1/2 已封存')

    // 重启工作台：重新挂载后从原批恢复，整批选择不被当作已封存
    wrapper.unmount()
    const reopened = mount(CirculationView, { attachTo: document.body, global: { stubs: { RouterLink: true } } })
    await flushPromises()
    await reopened.find('.handover-list button').trigger('click')
    const reItems = reopened.find('.handover-detail').findAll('.handover-item')
    expect(reItems[0].text()).toContain('已封存')
    expect(reItems[1].text()).toContain('未封存')
    expect(loadDocket(localStorage).dispatches[0].references).toHaveLength(2)
    reopened.unmount()
  })

  it('错误回执在界面上记为失败结果，不能封存', async () => {
    const wrapper = mount(CirculationView, { attachTo: document.body, global: { stubs: { RouterLink: true } } })
    await flushPromises()
    await openHandoverForm(wrapper, 'H2', [0])

    const receiptInput = wrapper.find('.handover-item input[type="file"]')
    const wrong = JSON.stringify({
      reference: 'HT-041/R1',
      copyDigest: 'deadbeef',
      acknowledgedAt: '2026-12-11T05:30:00.000Z',
    })
    await uploadInto(receiptInput, wrong, 'wrong.json')
    await waitForStored(docket => docket.handovers[0].items[0].receiptFailures.length === 1)

    const docket = loadDocket(localStorage)
    expect(docket.handovers[0].items[0].receiptFailures).toHaveLength(1)
    expect(docket.handovers[0].items[0].receipt).toBeUndefined()
    expect(wrapper.find('.handover-detail button.primary').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})
