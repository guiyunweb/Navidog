import type { NavidogApi } from '../shared/api'

declare global {
  interface Window {
    navidog: NavidogApi
  }
}
