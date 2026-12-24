import { createHash } from 'node:crypto'

// Only use this on a loopback listener behind a private Weeny route. The
// platform must replace incoming identity headers on HTTP and WS requests.
export function email(value) {
  const address = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return address.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_{}`|~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(address) ? address : ''
}

export function weenyIdentity(ownerEmail, cloudUsers = '') {
  const owner = email(ownerEmail)
  const cloud = new Set(cloudUsers.split(',').map(email).filter(Boolean))
  return req => {
    if (!owner || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return null
    const address = email(req.headers['x-weeny-user'])
    if (!address || req.headersDistinct?.['x-weeny-user']?.length !== 1) return null
    const isOwner = address === owner
    const id = isOwner ? 'owner' : createHash('sha256').update('rev9-user:' + address).digest('hex')
    return { id, isOwner, cloud: isOwner || cloud.has(address) }
  }
}
