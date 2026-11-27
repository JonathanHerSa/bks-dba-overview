export interface GroupBucket<T> {
  key: string
  items: T[]
}

export function groupByKey<T>(items: T[], getKey: (item: T) => string): GroupBucket<T>[] {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const key = getKey(item) || '(default)'
    const list = map.get(key)
    if (list) {
      list.push(item)
    } else {
      map.set(key, [item])
    }
  }
  return Array.from(map.entries()).map(([key, groupedItems]) => ({
    key,
    items: groupedItems,
  }))
}
