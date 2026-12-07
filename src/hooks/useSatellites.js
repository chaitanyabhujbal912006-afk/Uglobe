import { useState, useEffect, useRef } from 'react'
import {
  json2satrec,
  propagate,
  gstime,
  eciToGeodetic,
  degreesLat,
  degreesLong,
} from 'satellite.js'
import { latLongToVector3 } from '../utils/coords.js'

const CELESTRAK_API_PATH = '/api/celestrak'
const CELESTRAK_URL = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=visual&FORMAT=json'
const CELESTRAK_CORS_PROXY = `https://api.allorigins.win/get?url=${encodeURIComponent(CELESTRAK_URL)}`

const GP_REFRESH_MS = 300_000 // refetch orbital elements every 5 min
const GP_RETRY_BASE_MS = 30_000 // exponential backoff base on error
const GP_CACHE_KEY = 'uglobe_celestrak_gp_v1'
const GP_CACHE_TTL_MS = 6 * 60 * 60 * 1000 // 6h valid SGP4 ephemeris window
const PROPAGATE_INTERVAL_MS = 2_000 // real-time SGP4 position step every 2s

function buildRecordsFromOMM(data) {
  const records = []
  const capped = (data || []).slice(0, 200)
  for (let i = 0; i < capped.length; i++) {
    const omm = capped[i]
    try {
      const satrec = json2satrec(omm)
      if (!satrec || satrec.error) continue
      records.push({
        id: `sat_${omm.NORAD_CAT_ID || i}`,
        name: omm.OBJECT_NAME || `SAT-${omm.NORAD_CAT_ID}`,
        noradId: omm.NORAD_CAT_ID,
        objectId: omm.OBJECT_ID || null,
        eccentricity: omm.ECCENTRICITY != null ? Number(omm.ECCENTRICITY).toFixed(5) : null,
        satrec,
        orbitPeriodMin: Math.round(omm.MEAN_MOTION ? 1440 / omm.MEAN_MOTION : 92),
        inclinationDeg: Number((omm.INCLINATION ?? 51.6).toFixed(1)),
      })
    } catch {
      // Skip invalid OMM entries
    }
  }
  return records
}

function readCachedGP() {
  try {
    const raw = localStorage.getItem(GP_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || !Array.isArray(parsed.data)) return null
    if (Date.now() - (parsed.ts || 0) > GP_CACHE_TTL_MS) return null
    return parsed.data
  } catch {
    return null
  }
}

function writeCachedGP(data) {
  try {
    localStorage.setItem(GP_CACHE_KEY, JSON.stringify({ ts: Date.now(), data: data.slice(0, 200) }))
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Computes a full 1-orbit 3D trajectory around the globe from a real SGP4 satrec.
 */
export function computeSatelliteOrbitPoints(satrec, orbitPeriodMin = 92, globeRadius = 2, steps = 96) {
  if (!satrec) return null
  const pts = []
  const nowMs = Date.now()
  const periodMs = Math.max(60, orbitPeriodMin) * 60_000

  for (let i = 0; i <= steps; i++) {
    const t = new Date(nowMs + (i / steps) * periodMs)
    try {
      const pv = propagate(satrec, t)
      if (!pv || !pv.position) continue
      const gmst = gstime(t)
      const gd = eciToGeodetic(pv.position, gmst)
      const lat = degreesLat(gd.latitude)
      const lon = degreesLong(gd.longitude)
      const altKm = gd.height
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(altKm)) continue
      const rOrbit = globeRadius * (1.16 + altKm / 3500)
      pts.push(latLongToVector3(lat, lon, rOrbit))
    } catch {
      // skip invalid step
    }
  }
  return pts.length >= 8 ? pts : null
}

function propagateSatellites(records, date = new Date()) {
  const gmst = gstime(date)
  const list = []

  for (let i = 0; i < records.length; i++) {
    const rec = records[i]
    try {
      const pv = propagate(rec.satrec, date)
      if (!pv || !pv.position || !pv.velocity) continue

      const geodetic = eciToGeodetic(pv.position, gmst)
      const lat = degreesLat(geodetic.latitude)
      const lon = degreesLong(geodetic.longitude)
      const altKm = geodetic.height

      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        !Number.isFinite(altKm) ||
        altKm < 80
      ) {
        continue
      }

      const speedKmS = Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z)

      list.push({
        id: rec.id,
        name: rec.name,
        noradId: rec.noradId,
        objectId: rec.objectId,
        eccentricity: rec.eccentricity,
        satrec: rec.satrec,
        latitude: lat,
        longitude: lon,
        altitudeKm: Math.round(altKm),
        velocityKmS: Number(speedKmS.toFixed(2)),
        orbitPeriodMin: rec.orbitPeriodMin,
        inclinationDeg: rec.inclinationDeg,
      })
    } catch {
      // Skip decayed or malformed orbital element records
    }
  }

  return list
}

function generateMockSatellites() {
  const famousNames = [
    'ISS (ZARYA)', 'HUBBLE SPACE TELESCOPE', 'TIANGONG', 'STARLINK-30142',
    'STARLINK-30188', 'STARLINK-30211', 'NOAA 19', 'GOES 16', 'TERRA',
    'AQUA', 'ENVISAT', 'LANDSAT 8', 'SENTINEL-2A', 'RADARSAT-2',
    'COSMOS 2543', 'GPS BIIR-2', 'GALILEO 22', 'BEIDOU 3M', 'IRIDIUM 142',
  ]

  return Array.from({ length: 120 }, (_, i) => {
    const name = i < famousNames.length ? famousNames[i] : `SAT-${1000 + i}`
    const lat = (Math.random() - 0.5) * 160
    const lon = (Math.random() - 0.5) * 360
    const alt = 400 + Math.random() * 800
    const velocity = 7.5 + Math.random() * 0.3

    return {
      id: `sat_${i}`,
      name,
      noradId: 25544 + i,
      latitude: lat,
      longitude: lon,
      altitudeKm: Math.round(alt),
      velocityKmS: Number(velocity.toFixed(2)),
      orbitPeriodMin: Math.round(90 + (alt / 500) * 10),
      inclinationDeg: Number((30 + Math.random() * 68).toFixed(1)),
    }
  })
}

export function useSatellites() {
  const [satellites, setSatellites] = useState([])
  const [status, setStatus] = useState('loading')
  const [isMockData, setIsMockData] = useState(false)
  const satRecordsRef = useRef([])
  const hasLiveRef = useRef(false)

  useEffect(() => {
    let isMounted = true
    let fetchTimeoutId
    let retryAttempt = 0

    // Seed immediately from cached GP ephemeris if valid so SGP4 starts instantly
    const cachedData = readCachedGP()
    if (cachedData) {
      const cachedRecords = buildRecordsFromOMM(cachedData)
      const cachedProp = propagateSatellites(cachedRecords, new Date())
      if (cachedProp.length > 0) {
        satRecordsRef.current = cachedRecords
        hasLiveRef.current = true
        setSatellites(cachedProp)
        setStatus('live')
        setIsMockData(false)
      }
    }

    async function fetchSatellites() {
      let succeeded = false
      try {
        let data = null
        let hasLocalProxy = true

        // Attempt 1: Same-origin Vercel / Vite proxy → CelesTrak
        try {
          const localRes = await fetch(CELESTRAK_API_PATH, { signal: AbortSignal.timeout(10_000) })
          const ct = localRes.headers.get('content-type') || ''
          if (localRes.status === 404 || !ct.includes('application/json')) {
            hasLocalProxy = false
          } else if (localRes.ok) {
            data = await localRes.json()
          }
        } catch {
          // Network or timeout on local proxy
        }

        // Attempt 2: Public CORS proxy → CelesTrak (only for static-only hosts without /api/celestrak)
        if (!Array.isArray(data) && !hasLocalProxy) {
          const proxyRes = await fetch(CELESTRAK_CORS_PROXY, { signal: AbortSignal.timeout(10_000) })
          if (!proxyRes.ok) throw new Error(`HTTP ${proxyRes.status}`)
          const wrapper = await proxyRes.json()
          data = JSON.parse(wrapper.contents)
        }

        if (!Array.isArray(data) || data.length === 0) {
          throw new Error('empty CelesTrak dataset')
        }

        const records = buildRecordsFromOMM(data)
        const propagated = propagateSatellites(records, new Date())
        if (propagated.length === 0) throw new Error('SGP4 propagation yielded 0 satellites')

        writeCachedGP(data)

        if (isMounted) {
          satRecordsRef.current = records
          hasLiveRef.current = true
          succeeded = true
          retryAttempt = 0
          setSatellites(propagated)
          setStatus('live')
          setIsMockData(false)
        }
      } catch (err) {
        console.warn('[useSatellites] CelesTrak fetch failed:', err.message)
        retryAttempt += 1
        if (isMounted) {
          if (!hasLiveRef.current) {
            satRecordsRef.current = []
            setSatellites(generateMockSatellites())
            setIsMockData(true)
          }
          setStatus('error')
        }
      } finally {
        if (isMounted) {
          const retryDelay = Math.min(180_000, GP_RETRY_BASE_MS * Math.pow(2, Math.max(0, retryAttempt - 1)))
          fetchTimeoutId = setTimeout(fetchSatellites, succeeded ? GP_REFRESH_MS : retryDelay)
        }
      }
    }

    fetchSatellites()
    const propagateInterval = setInterval(() => {
      if (!isMounted || satRecordsRef.current.length === 0) return
      const next = propagateSatellites(satRecordsRef.current, new Date())
      if (next.length > 0) setSatellites(next)
    }, PROPAGATE_INTERVAL_MS)

    return () => {
      isMounted = false
      clearTimeout(fetchTimeoutId)
      clearInterval(propagateInterval)
    }
  }, [])

  return { satellites, status, isMockData }
}
