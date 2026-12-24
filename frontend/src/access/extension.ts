import { strToU8, zipSync } from 'fflate'
import worker from './worker.js?raw'
import bridge from './bridge.js?raw'

// Package the bridge for this installation, never for all sites.
export const firefox = () => /Firefox\//.test(navigator.userAgent)

export function downloadExtension() {
  const origin = location.origin
  if (location.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(location.hostname))
    throw new Error('Install the extension from an HTTPS Studio deployment.')
  const manifest = {
    manifest_version: 3, name: 'Rev9 · Share one tab', version: '1.0.0',
    description: 'Click to share or disconnect the current website with ' + origin,
    permissions: ['activeTab', 'scripting', 'storage'],
    action: { default_title: 'Share this tab with Rev9 or stop sharing' },
    ...(firefox() ? {
      background: { scripts: ['worker.js'] },
      browser_specific_settings: { gecko: { id: 'rev9-bridge@rev9.top', strict_min_version: '140.0',
        data_collection_permissions: { required: ['websiteActivity', 'websiteContent'] } } },
    } : { minimum_chrome_version: '106', background: { service_worker: 'worker.js' } }),
    content_scripts: [{ matches: [location.protocol + '//' + location.hostname + '/*'], js: ['bridge.js'] }],
  }
  const pack = (code: string) => strToU8('const studio = ' + JSON.stringify(origin) + '\n' + code)
  const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest, null, 2)), 'worker.js': pack(worker), 'bridge.js': pack(bridge) })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([new Uint8Array(zip)], { type: 'application/zip' }))
  link.download = 'Rev9-Tab-Bridge.zip'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
