import type { Component } from 'vue';

export type AppView =
  | 'hub'
  | 'form-material'
  | 'form-event'
  | 'form-revise'
  | 'form-faq'
  | 'form-fix'
  | 'account'
  | 'login'
  | 'oauth-return'
  | 'identities'
  | 'qq-binding'
  | 'device-auth'
  | 'contributions'
  | 'contribution'
  | 'leaderboard'
  | 'profile'
  | 'review-queue'
  | 'review-item'
  | 'go';

export const appViewLoaders: Record<AppView, () => Promise<{ default: Component }>> = {
  hub: () => import('./views/HubView.vue'),
  'form-material': () => import('./views/MaterialFormView.vue'),
  'form-event': () => import('./views/EventFormView.vue'),
  'form-revise': () => import('./views/ReviseFormView.vue'),
  'form-faq': () => import('./views/FaqFormView.vue'),
  'form-fix': () => import('./views/FixFormView.vue'),
  account: () => import('./views/AccountView.vue'),
  login: () => import('./views/LoginView.vue'),
  'oauth-return': () => import('./views/OauthReturnView.vue'),
  identities: () => import('./views/IdentitiesView.vue'),
  'qq-binding': () => import('./views/QqBindingView.vue'),
  'device-auth': () => import('./views/DeviceAuthView.vue'),
  contributions: () => import('./views/ContributionsView.vue'),
  contribution: () => import('./views/ContributionView.vue'),
  leaderboard: () => import('./views/LeaderboardView.vue'),
  profile: () => import('./views/ProfileView.vue'),
  'review-queue': () => import('./views/ReviewQueueView.vue'),
  'review-item': () => import('./views/ReviewItemView.vue'),
  go: () => import('./views/GoView.vue'),
};
