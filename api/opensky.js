let warmCache = { body: null, ts: 0 }
const WARM_TTL_MS = 30_000
const STALE_MAX_MS = 180_000

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const age = Date.now() - warmCache.ts
  if (warmCache.body && age < WARM_TTL_MS) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('X-Cache', 'HIT')
    return res.status(200).send(warmCache.body)
  }

  try {
    const upstream = await fetch('https://opensky-network.org/api/states/all', {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'UGLOBE-Telemetry/2.4',
      },
      signal: AbortSignal.timeout(12_000),
    })

    if (!upstream.ok) {
      if (warmCache.body && age < STALE_MAX_MS) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=60')
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('X-Cache', 'STALE')
        return res.status(200).send(warmCache.body)
      }
      return res.status(upstream.status).json({ error: `OpenSky upstream ${upstream.status}` })
    }

    const body = await upstream.text()
    warmCache = { body, ts: Date.now() }
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('X-Cache', 'MISS')
    return res.status(200).send(body)
  } catch (err) {
    if (warmCache.body && age < STALE_MAX_MS) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=60')
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('X-Cache', 'STALE')
      return res.status(200).send(warmCache.body)
    }
    return res.status(502).json({ error: err?.message || 'Failed to reach OpenSky Network' })
  }
}
