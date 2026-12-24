export const devices = {
  Desktop: [1440, 900],
  Tablet: [768, 1024],
  Mobile: [390, 844],
} as const
export type Device = 'Fit' | keyof typeof devices | 'Custom'

export function dimension(value: number) {
  return Number.isFinite(value) ? Math.min(4096, Math.max(160, Math.round(value))) : 160
}

export function viewportSize(device: Device, width: number, height: number, available: number, space: number) {
  if (device === 'Fit') return
  const [w, h] = device === 'Custom' ? [dimension(width), dimension(height)] : devices[device]
  return { width: w, height: h, scale: Math.min(1, Math.max(1, available) / w, Math.max(1, space) / h) }
}

export function panelWidths(total: number, wanted?: number) {
  const min = 360
  const max = Math.max(min, total - 390)
  const initial = Math.min(900, Math.max(410, total * 0.45))
  return { min, max, width: Math.round(Math.max(min, Math.min(max, wanted ?? initial))) }
}
