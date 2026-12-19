import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import { defineAsyncComponent } from 'vue';
import AutoMergeTable from './components/AutoMergeTable.vue';
import ContentMeta from './components/ContentMeta.vue';
import ElectiveCourseTable from './components/ElectiveCourseTable.vue';
import EventCenter from './components/EventCenter.vue';
import EventDetails from './components/EventDetails.vue';
import MaterialResourceList from './components/MaterialResourceList.vue';
import ProgrammingLanguageNav from './components/ProgrammingLanguageNav.vue';
import ScsLayout from './components/ScsLayout.vue';
import 'katex/dist/katex.min.css';
import './inner.css';
import './custom.css';
import './home/glass.css';

export default {
  extends: DefaultTheme,
  Layout: ScsLayout,
  enhanceApp({ app }) {
    app.component('AutoMergeTable', AutoMergeTable);
    app.component('ContentMeta', ContentMeta);
    app.component('ElectiveCourseTable', ElectiveCourseTable);
    app.component(
      'HomePage',
      defineAsyncComponent(() => import('./components/HomePage.vue')),
    );
    app.component('EventCenter', EventCenter);
    app.component('EventDetails', EventDetails);
    app.component('MaterialResourceList', MaterialResourceList);
    app.component(
      'MaterialIndex',
      defineAsyncComponent(() => import('./home/MaterialIndex.vue')),
    );
    app.component('ProgrammingLanguageNav', ProgrammingLanguageNav);
    app.component(
      'PdfReader',
      defineAsyncComponent(() => import('./components/PdfReader.vue')),
    );
    app.component(
      'XingshuCampusMap',
      defineAsyncComponent(() => import('./components/XingshuCampusMap.vue')),
    );
  },
} satisfies Theme;
