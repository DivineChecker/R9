// A single deadline per task covers the main request and its subagents.
// Progress moves the deadline without allocating a timer for every token.
export function inactivityTimer(ms: number, expire: () => void) {
  let deadline = Date.now() + ms
  let timer: ReturnType<typeof setTimeout> | undefined
  function check() {
    const left = deadline - Date.now()
    if (left > 0) timer = setTimeout(check, left)
    else { timer = undefined; expire() }
  }
  timer = setTimeout(check, ms)
  return {
    touch() { if (timer !== undefined) deadline = Date.now() + ms },
    stop() { clearTimeout(timer); timer = undefined },
  }
}
