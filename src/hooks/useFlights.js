import { useEffect, useRef, useState } from 'react'

// Primary: same-origin serverless/Vite proxy (fast, zero CORS issues on Vercel & local dev)
// Secondary: public CORS proxy fallback for static-only hosting
const OPENSKY_API_PATH = '/api/opensky'
const OPENSKY_URL = 'https://opensky-network.org/api/states/all'
const CORS_PROXY = `https://api.allorigins.win/get?url=${encodeURIComponent(OPENSKY_URL)}`

const REFRESH_INTERVAL_MS = 45_000 // respect OpenSky's anonymous rate limit

// ---------------------------------------------------------------------------
// Mock flight generator — used as a silent fallback when the API is
// unavailable so the globe always shows aircraft.
// ---------------------------------------------------------------------------
const MOCK_REGIONS = [
  // [lat, lon, spread, count, label]
  [40,  -95,  20, 60, 'N'],   // North America
  [52,   10,  15, 50, 'EU'],  // Europe
  [35,  135,  12, 35, 'JP'],  // Japan / East Asia
  [22,  114,  10, 25, 'HK'],  // South-East Asia
  [-15,  -55, 20, 20, 'SA'],  // South America
  [30,   45,  15, 20, 'ME'],  // Middle East
  [-25,  135, 18, 15, 'AU'],  // Australia
  [55,   37,  12, 20, 'RU'],  // Russia / CIS
  [20,   78,  12, 25, 'IN'],  // India
  [5,    20,  20, 10, 'AF'],  // Africa
]

const CALLSIGN_PREFIXES = [
  'AAL', 'UAL', 'DAL', 'SWA', 'BAW', 'DLH', 'AFR', 'KLM',
  'UAE', 'SIA', 'QFA', 'ANA', 'JAL', 'CES', 'CSN', 'THY',
]

let mockSeed = 1
function seededRand() {
  // Simple xorshift — deterministic so mock data is stable between renders
  mockSeed ^= mockSeed << 13
  mockSeed ^= mockSeed >> 17
  mockSeed ^= mockSeed << 5
  return (mockSeed >>> 0) / 0xffffffff
}

function generateMockFlights() {
  mockSeed = 42 // reset seed so flights are stable
  const flights = []
  let id = 0
  for (const [baseLat, baseLon, spread, count] of MOCK_REGIONS) {
    for (let i = 0; i < count; i++) {
      const lat = baseLat + (seededRand() - 0.5) * spread
      const lon = baseLon + (seededRand() - 0.5) * spread
      const prefix = CALLSIGN_PREFIXES[Math.floor(seededRand() * CALLSIGN_PREFIXES.length)]
      const num    = 100 + Math.floor(seededRand() * 8900)
      const vRate  = Number(((seededRand() - 0.48) * 10).toFixed(1))
      flights.push({
        id:            `mock-${id++}`,
        callsign:      `${prefix}${num}`,
        originCountry: 'Unknown',
        latitude:      Math.max(-85, Math.min(85, lat)),
        longitude:     ((lon + 180) % 360) - 180,
        altitude:      6000 + seededRand() * 6000,   // 6–12 km
        geoAltitude:   6000 + seededRand() * 6000,
        verticalRate:  vRate,
        squawk:        `${1000 + (id * 17) % 6700}`,
        onGround:      false,
        velocity:      200 + seededRand() * 300,      // 200–500 knots
        heading:       seededRand() * 360,
      })
    }
  }
  return flights
}

// ---------------------------------------------------------------------------
// OpenSky state-vector parser (documented index order for /api/states/all)
// ---------------------------------------------------------------------------
function parseStateVector(state) {
  const [icao24, callsign, originCountry, , , longitude, latitude,
         baroAltitude, onGround, velocity, trueTrack,
         verticalRate, , geoAltitude, squawk] = state
  return {
    id:            icao24,
    callsign:      callsign ? callsign.trim() : 'UNKNOWN',
    originCountry,
    longitude,
    latitude,
    altitude:      baroAltitude,
    geoAltitude:   geoAltitude ?? baroAltitude,
    verticalRate:  verticalRate ?? 0,
    squawk:        squawk || '1200',
    onGround,
    velocity,
    heading:       trueTrack,
  }
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------
export function useFlights() {
  const [flights,     setFlights]     = useState([])
  const [status,      setStatus]      = useState('loading')
  const [lastUpdated, setLastUpdated] = useState(null)
  const [isMockData,  setIsMockData]  = useState(false)
  const hasLoadedOnce = useRef(false)

  useEffect(() => {
    let cancelled = false
    let timeoutId
    let retryAttempt = 0

    async function fetchFlights() {
      let succeeded = false
      if (!hasLoadedOnce.current) setStatus('loading')

      try {
        let data = null
        let hasLocalProxy = true

        // --- Attempt 1: Same-origin Vercel / Vite proxy → OpenSky ---
        try {
          const localRes = await fetch(OPENSKY_API_PATH, { signal: AbortSignal.timeout(10_000) })
          const ct = localRes.headers.get('content-type') || ''
          if (localRes.status === 404 || !ct.includes('application/json')) {
            hasLocalProxy = false
          } else if (localRes.ok) {
            data = await localRes.json()
          }
        } catch {
          // Network or timeout on local proxy
        }

        // --- Attempt 2: Public CORS proxy → OpenSky (only on static-only hosts without /api/opensky) ---
        if ((!data || !Array.isArray(data.states)) && !hasLocalProxy) {
          const proxyRes = await fetch(CORS_PROXY, { signal: AbortSignal.timeout(10_000) })
          if (!proxyRes.ok) throw new Error(`proxy ${proxyRes.status}`)
          const wrapper = await proxyRes.json()
          data = JSON.parse(wrapper.contents)
        }

        const states = data?.states || []

        if (states.length === 0) throw new Error('empty response')

        const parsed = states
          .map(parseStateVector)
          .filter(
            (f) =>
              typeof f.latitude  === 'number' &&
              typeof f.longitude === 'number' &&
              !f.onGround
          )

        if (!cancelled) {
          succeeded = true
          retryAttempt = 0
          setFlights(parsed)
          setStatus('live')
          setIsMockData(false)
          setLastUpdated(new Date())
          hasLoadedOnce.current = true
        }
      } catch (err) {
        // --- Fallback: mock flights ---
        // Any failure (CORS, 429, parse error, timeout) lands here.
        // We silently serve mock data so the globe always shows aircraft.
        console.warn('[useFlights] API unavailable, using mock flights:', err.message)
        retryAttempt += 1
        if (!cancelled) {
          // Only replace with mocks on the first load; keep real data on retry failures
          if (!hasLoadedOnce.current) {
            setFlights(generateMockFlights())
            setIsMockData(true)
            hasLoadedOnce.current = true
          }
          setStatus('error')
          setLastUpdated(new Date())
        }
      } finally {
        if (!cancelled) {
          const retryDelay = Math.min(90_000, 20_000 * Math.pow(2, Math.max(0, retryAttempt - 1)))
          timeoutId = setTimeout(fetchFlights, succeeded ? REFRESH_INTERVAL_MS : retryDelay)
        }
      }
    }

    fetchFlights()

    return () => {
      cancelled = true
      clearTimeout(timeoutId)
    }
  }, [])

  return { flights, status, lastUpdated, isMockData }
}
