export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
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
      return res.status(upstream.status).json({ error: `OpenSky upstream ${upstream.status}` })
    }

    const body = await upstream.text()
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60')
    res.setHeader('Access-Control-Allow-Origin', '*')
    return res.status(200).send(body)
  } catch (err) {
    return res.status(502).json({ error: err?.message || 'Failed to reach OpenSky Network' })
  }
}
