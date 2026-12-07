const CELESTRAK_ENDPOINTS = [
  'https://celestrak.org/NORAD/elements/gp.php?GROUP=visual&FORMAT=json',
  'https://celestrak.com/NORAD/elements/gp.php?GROUP=visual&FORMAT=json',
]

let warmCache = { body: null, ts: 0 }
const WARM_TTL_MS = 300_000

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }

  if (warmCache.body && Date.now() - warmCache.ts < WARM_TTL_MS) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600')
    res.setHeader('Access-Control-Allow-Origin', '*')
    return res.status(200).send(warmCache.body)
  }

  let lastStatus = 502
  let lastError = 'Failed to reach CelesTrak'

  for (const url of CELESTRAK_ENDPOINTS) {
    try {
      const upstream = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'UGLOBE-Telemetry/2.4',
        },
        signal: AbortSignal.timeout(10_000),
      })

      if (!upstream.ok) {
        lastStatus = upstream.status
        lastError = `CelesTrak upstream ${upstream.status}`
        continue
      }

      const body = await upstream.text()
      warmCache = { body, ts: Date.now() }
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600')
      res.setHeader('Access-Control-Allow-Origin', '*')
      return res.status(200).send(body)
    } catch (err) {
      lastError = err?.message || lastError
    }
  }

  return res.status(lastStatus).json({ error: lastError })
}
