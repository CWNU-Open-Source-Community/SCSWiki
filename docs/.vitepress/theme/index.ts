import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import { defineAsyncComponent } from 'vue';
import AutoMergeTable from './components/AutoMergeTable.vue';
import ContentMeta from './components/ContentMeta.vue';
import ElectiveCourseTable from './components/ElectiveCourseTable.vue';
import EventCenter from './components/EventCenter.vue';
import EventDetails from './components/EventDetails.vue';
import MaterialResourceList from './components/MaterialResourceList.vue';
import PackingList from './components/PackingList.vue';
import ScsLayout from './components/ScsLayout.vue';
import 'katex/dist/katex.min.css';
import './inner.css';
import './custom.css';
import './home/glass.css';
import './article.css';
import './reader.css';
import './app/app.css';

export default {
  extends: DefaultTheme,
  Layout: ScsLayout,
  enhanceApp({ app }) {
    app.component('AutoMergeTable', AutoMergeTable);
    app.component('ContentMeta', ContentMeta);
    app.component('ElectiveCourseTable', ElectiveCourseTable);
    app.component('EventCenter', EventCenter);
    app.component('EventDetails', EventDetails);
    app.component('MaterialResourceList', MaterialResourceList);
    app.component('PackingList', PackingList);
    app.component(
      'MaterialIndex',
      defineAsyncComponent(() => import('./home/MaterialIndex.vue')),
    );
    app.component(
      'PdfReader',
      defineAsyncComponent(() => import('./components/PdfReader.vue')),
    );
    app.component(
      'XingshuCampusMap',
      defineAsyncComponent(() => import('./components/XingshuCampusMap.vue')),
    );
    app.component(
      'ScsApp',
      defineAsyncComponent(() => import('./app/ScsApp.vue')),
    );
  },
} satisfies Theme;
