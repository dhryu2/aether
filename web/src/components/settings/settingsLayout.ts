import { useStore } from '../../lib/store'

export function useNarrow(): boolean {
  return useStore().isNarrow
}

export function rowMin(narrow: boolean): number {
  return narrow ? 52 : 44
}
