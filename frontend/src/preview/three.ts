// Only fixed local sources may be added to the opaque preview's import map.
export type ThreeSources = Record<string, string>

export function threeSpecifier(value: string) {
  const cdn = /^https:\/\/(?:cdn\.jsdelivr\.net\/npm\/|unpkg\.com\/|esm\.sh\/|cdn\.skypack\.dev\/)three(?:@[\w.-]+)?(?:\/([^?#]*))?(?:[?#].*)?$/i.exec(value)
  const name = cdn ? cdn[1] || '' : value === 'three' ? '' : value.startsWith('three/') ? value.slice(6) : null
  if (name === null) return
  if (!name || /^(?:build\/three\.module(?:\.min)?\.js|\+esm)$/.test(name)) return 'three'
  return 'three/' + name.replace(/^examples\/jsm\//, 'addons/')
}

export function threeImports(sources: ThreeSources, imports: Record<string, string>, warn: (text: string) => void) {
  function include(name: string) {
    if (Object.hasOwn(imports, name)) return
    if (!Object.hasOwn(sources, name)) {
      warn('Offline Preview has no bundled module for ' + name.slice(0, 150) + '. Use a supported add-on or local workspace module.')
      return
    }
    const source = sources[name].replace(/(\bfrom\s*["'])(\.{1,2}\/[^"']+)(["'])/g, (_, start, ref, end) => {
      const dependency = name === 'three' ? 'three/core' : new URL(ref, 'https://workspace.invalid/' + name).pathname.slice(1)
      include(dependency)
      return start + dependency + end
    })
    imports[name] = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(source)
  }
  return (specifier: string) => {
    const name = threeSpecifier(specifier)
    if (!name) return
    include('three')
    include(name)
    return name
  }
}
