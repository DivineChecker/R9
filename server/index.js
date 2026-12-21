import { priceResponse } from './prices.mjs'
import { relayRev9, isProviderPath } from './rev9.mjs'
import { relayWeb, tunnelReader, webRoute } from './web/relay.mjs'

export default {
  fetch(request, environment) {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/api/usage/prices') return priceResponse(environment.COSTPERTOKEN_API_KEY)
    if (webRoute(url.pathname)) return relayWeb(request, {
      client: request.headers.get('oai-authenticated-user-id'),
      readPage: tunnelReader(environment.CUSTOMER_HTTP_WEB_READER, environment.REV9_WEB_RELAY_TOKEN),
    })
    if (isProviderPath(url.pathname)) return relayRev9(request)
    return environment.ASSETS.fetch(request)
  },
}
