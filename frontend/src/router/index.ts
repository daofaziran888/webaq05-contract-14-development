import { createRouter, createWebHistory } from 'vue-router'

import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'
import CirculationView from '@/views/CirculationView.vue'
import DeliveryReaderView from '@/views/DeliveryReaderView.vue'
import ArchiveCheckView from '@/views/ArchiveCheckView.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    { path: '/circulation', name: 'circulation', component: CirculationView },
    { path: '/delivery-reader', name: 'delivery-reader', component: DeliveryReaderView },
    { path: '/archive-check', name: 'archive-check', component: ArchiveCheckView },
    { path: '/:moduleKey', name: 'module', component: WorkbenchView, props: true },
  ],
})

export default router
