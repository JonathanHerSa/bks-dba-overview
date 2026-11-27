import { onUnmounted, shallowRef, watch } from 'vue'

export type RefreshIntervalSec = 0 | 5 | 10 | 30

export function useAutoRefresh(onTick: () => void | Promise<void>) {
  const intervalSec = shallowRef<RefreshIntervalSec>(0)
  let timerId: ReturnType<typeof setInterval> | null = null

  function clearTimer() {
    if (timerId !== null) {
      clearInterval(timerId)
      timerId = null
    }
  }

  watch(
    intervalSec,
    (sec) => {
      clearTimer()
      if (sec > 0) {
        timerId = setInterval(() => {
          void onTick()
        }, sec * 1000)
      }
    },
    { immediate: false },
  )

  onUnmounted(() => {
    clearTimer()
  })

  return {
    intervalSec,
  }
}
