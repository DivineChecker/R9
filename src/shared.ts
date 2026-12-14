export const own = (object: object, key: string) => Object.hasOwn(object, key)
export const uid = () => crypto.randomUUID()
export const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
