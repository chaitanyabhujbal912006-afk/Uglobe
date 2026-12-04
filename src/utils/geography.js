import * as THREE from 'three'
import { feature, mesh } from 'topojson-client'
import countries50m from 'world-atlas/countries-50m.json'
import { latLongToVector3 } from './coords.js'

const DEG2RAD = Math.PI / 180
const RAD2DEG = 180 / Math.PI

let _cachedDataset = null

/**
 * Inverse of latLongToVector3: converts a local 3D point on the globe sphere
 * back to geographic { lat, lon } in degrees.
 */
export function vector3ToLatLong(vec, radius) {
  const r = radius || vec.length() || 1
  const lat = Math.asin(Math.max(-1, Math.min(1, vec.y / r))) * RAD2DEG
  let lon = -Math.atan2(vec.z, vec.x) * RAD2DEG
  if (lon > 180) lon -= 360
  if (lon < -180) lon += 360
  return { lat, lon }
}

/**
 * Formats geographic coordinates as human-readable N/S, E/W strings.
 */
export function formatLatLon(lat, lon) {
  if (lat == null || lon == null || Number.isNaN(lat) || Number.isNaN(lon)) return '—'
  const ns = lat >= 0 ? 'N' : 'S'
  const ew = lon >= 0 ? 'E' : 'W'
  return `${Math.abs(lat).toFixed(2)}° ${ns}, ${Math.abs(lon).toFixed(2)}° ${ew}`
}

/**
 * Normalizes a polygon ring so consecutive vertices never jump across the ±180°
 * antimeridian. Also handles the special Antarctica polar cap ring in world-atlas
 * where poly[0] is the -89.999° pole line and poly[1] is the true coastline.
 */
function normalizePolygonRings(polyCoords, featureName) {
  if (!polyCoords || polyCoords.length === 0) return []

  // Special case: Antarctica's main cap in world-atlas 50m has ring[0] along -89.999°
  // and ring[1] as the actual continental coastline wrapping -180°..+180°.
  if (
    featureName === 'Antarctica' &&
    polyCoords.length >= 2 &&
    polyCoords[0].every((p) => p[1] < -89.9)
  ) {
    const coast = polyCoords[1]
    const closedCap = []
    for (let i = 0; i < coast.length - 1; i++) {
      closedCap.push(coast[i])
    }
    const lastCoast = coast[coast.length - 2] || coast[0]
    closedCap.push([180, lastCoast[1]])
    closedCap.push([180, -90])
    closedCap.push([-180, -90])
    closedCap.push([coast[0][0], coast[0][1]])
    return [closedCap]
  }

  return polyCoords.map((ring) => {
    if (ring.length === 0) return ring
    const unwrapped = [[ring[0][0], ring[0][1]]]
    let prevLon = ring[0][0]
    for (let i = 1; i < ring.length; i++) {
      let lon = ring[i][0]
      const lat = ring[i][1]
      while (lon - prevLon > 180) lon -= 360
      while (lon - prevLon < -180) lon += 360
      unwrapped.push([lon, lat])
      prevLon = lon
    }
    return unwrapped
  })
}

function computeRingBBox(ring) {
  let minLon = Infinity
  let maxLon = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (let i = 0; i < ring.length; i++) {
    const [lon, lat] = ring[i]
    if (lon < minLon) minLon = lon
    if (lon > maxLon) maxLon = lon
    if (lat < minLat) minLat = lat
    if (lat > maxLat) maxLat = lat
  }
  return { minLon, maxLon, minLat, maxLat }
}

function computeRingAreaAndCentroid(ring) {
  let twiceArea = 0
  let cx = 0
  let cy = 0
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i]
    const [x1, y1] = ring[i + 1]
    const cross = x0 * y1 - x1 * y0
    twiceArea += cross
    cx += (x0 + x1) * cross
    cy += (y0 + y1) * cross
  }
  const signedArea = twiceArea * 0.5
  const absArea = Math.abs(signedArea)
  if (absArea < 1e-6) {
    const bbox = computeRingBBox(ring)
    return {
      area: 0,
      lon: (bbox.minLon + bbox.maxLon) * 0.5,
      lat: (bbox.minLat + bbox.maxLat) * 0.5,
    }
  }
  return {
    area: absArea,
    lon: cx / (3 * twiceArea),
    lat: cy / (3 * twiceArea),
  }
}

function pointInRing(lon, lat, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0]
    const yi = ring[i][1]
    const xj = ring[j][0]
    const yj = ring[j][1]
    const intersect =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/**
 * Ensures the label anchor sits inside the country's largest polygon
 * (handles concave shapes like Japan, Norway, Croatia, Chile, Vietnam).
 */
function computeVisualCenter(ring, bbox) {
  const { lon: cLon, lat: cLat } = computeRingAreaAndCentroid(ring)
  if (pointInRing(cLon, cLat, ring)) {
    return { lon: cLon, lat: cLat }
  }

  // Fallback: scan horizontal chord at bbox midpoint latitude to find widest interior span
  const midLat = (bbox.minLat + bbox.maxLat) * 0.5
  const xs = []
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i]
    const [x2, y2] = ring[i + 1]
    if ((y1 <= midLat && y2 > midLat) || (y2 <= midLat && y1 > midLat)) {
      const t = (midLat - y1) / (y2 - y1)
      xs.push(x1 + t * (x2 - x1))
    }
  }
  xs.sort((a, b) => a - b)
  let bestSpan = -1
  let bestLon = (bbox.minLon + bbox.maxLon) * 0.5
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const span = xs[i + 1] - xs[i]
    if (span > bestSpan) {
      bestSpan = span
      bestLon = (xs[i] + xs[i + 1]) * 0.5
    }
  }
  if (bestSpan > 0) {
    return { lon: bestLon, lat: midLat }
  }
  return {
    lon: (bbox.minLon + bbox.maxLon) * 0.5,
    lat: (bbox.minLat + bbox.maxLat) * 0.5,
  }
}

function hashCountryTone(name, id) {
  const str = String(id || name || '0')
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ((h >>> 0) % 1000) / 1000
}

/**
 * Loads and caches the Natural Earth 50m country dataset, coastlines, and borders.
 */
export function getCountryDataset() {
  if (_cachedDataset) return _cachedDataset

  const geoJson = feature(countries50m, countries50m.objects.countries)
  const coastlines = mesh(countries50m, countries50m.objects.countries, (a, b) => a === b)
  const borders = mesh(countries50m, countries50m.objects.countries, (a, b) => a !== b)

  const countries = geoJson.features.map((f) => {
    const name = f.properties?.name || 'Unknown'
    const rawPolys =
      f.geometry.type === 'Polygon'
        ? [f.geometry.coordinates]
        : f.geometry.coordinates

    let totalArea = 0
    let largestArea = -1
    let largestPoly = null
    let globalMinLon = Infinity
    let globalMaxLon = -Infinity
    let globalMinLat = Infinity
    let globalMaxLat = -Infinity

    const polygons = rawPolys.map((polyCoords) => {
      const rings = normalizePolygonRings(polyCoords, name)
      const outer = rings[0]
      const bbox = computeRingBBox(outer)
      const { area } = computeRingAreaAndCentroid(outer)
      // Weight area by cos(lat) so high-latitude countries aren't over-ranked for labels
      const midLat = (bbox.minLat + bbox.maxLat) * 0.5
      const sphericalArea = area * Math.max(0.15, Math.cos(midLat * DEG2RAD))
      totalArea += sphericalArea

      if (bbox.minLon < globalMinLon) globalMinLon = bbox.minLon
      if (bbox.maxLon > globalMaxLon) globalMaxLon = bbox.maxLon
      if (bbox.minLat < globalMinLat) globalMinLat = bbox.minLat
      if (bbox.maxLat > globalMaxLat) globalMaxLat = bbox.maxLat

      const polyObj = { rings, bbox, area: sphericalArea }
      if (sphericalArea > largestArea) {
        largestArea = sphericalArea
        largestPoly = polyObj
      }
      return polyObj
    })

    let centroid = { lat: 0, lon: 0 }
    if (largestPoly) {
      centroid = computeVisualCenter(largestPoly.rings[0], largestPoly.bbox)
      while (centroid.lon > 180) centroid.lon -= 360
      while (centroid.lon < -180) centroid.lon += 360
    }

    // Special label tuning for Antarctica so it sits near the center of the main continent
    if (name === 'Antarctica') {
      centroid = { lat: -82.0, lon: 45.0 }
    }

    const mainlandBbox = largestPoly
      ? {
          minLon: Math.max(-180, largestPoly.bbox.minLon),
          maxLon: Math.min(180, largestPoly.bbox.maxLon),
          minLat: largestPoly.bbox.minLat,
          maxLat: largestPoly.bbox.maxLat,
        }
      : {
          minLon: Math.max(-180, globalMinLon),
          maxLon: Math.min(180, globalMaxLon),
          minLat: globalMinLat,
          maxLat: globalMaxLat,
        }

    return {
      id: f.id,
      name,
      feature: f,
      polygons,
      totalArea,
      bbox: {
        minLon: globalMinLon,
        maxLon: globalMaxLon,
        minLat: globalMinLat,
        maxLat: globalMaxLat,
      },
      mainlandBbox,
      centroid,
      tone: hashCountryTone(name, f.id),
    }
  })

  // Sort descending by spherical area so label decluttering prioritizes major countries first
  countries.sort((a, b) => b.totalArea - a.totalArea)

  _cachedDataset = {
    countries,
    coastlines,
    borders,
    geoJson,
  }
  return _cachedDataset
}

/**
 * Finds the country containing the given (lat, lon) coordinates, or null if over ocean.
 * Iterates smallest-to-largest so micro-enclaves (e.g., Vatican, San Marino, Lesotho)
 * resolve before surrounding nations.
 */
export function findCountryAt(lat, lon) {
  if (lat == null || lon == null) return null
  const { countries } = getCountryDataset()
  const testLons = [lon, lon - 360, lon + 360]

  for (let c = countries.length - 1; c >= 0; c--) {
    const country = countries[c]
    for (let p = 0; p < country.polygons.length; p++) {
      const poly = country.polygons[p]
      const { minLon, maxLon, minLat, maxLat } = poly.bbox
      if (lat < minLat || lat > maxLat) continue

      for (let t = 0; t < testLons.length; t++) {
        const tl = testLons[t]
        if (tl < minLon || tl > maxLon) continue
        if (!pointInRing(tl, lat, poly.rings[0])) continue

        // Check inner holes (lakes / enclaves)
        let inHole = false
        for (let h = 1; h < poly.rings.length; h++) {
          if (pointInRing(tl, lat, poly.rings[h])) {
            inHole = true
            break
          }
        }
        if (!inHole) return country
      }
    }
  }
  return null
}

/**
 * Renders a 4096x2048 equirectangular CanvasTexture from Natural Earth 50m countries.
 * Channel encoding:
 *   R = Land mask (255 = land, 0 = ocean)
 *   G = Border & coastline edge mask (255 = crisp border/coastline)
 *   B = Per-country deterministic tone (40..240) for subtle geopolitical differentiation
 */
export function buildGeographicTexture(width = 4096, height = 2048) {
  const { countries, coastlines, borders } = getCountryDataset()

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')

  // Deep ocean background (R=0, G=0, B=0)
  ctx.fillStyle = 'rgb(0, 0, 0)'
  ctx.fillRect(0, 0, width, height)

  const lonToX = (lon) => ((lon + 180) / 360) * width
  const latToY = (lat) => ((90 - lat) / 180) * height

  const traceRing = (ring, xOffset = 0) => {
    for (let i = 0; i < ring.length; i++) {
      const x = lonToX(ring[i][0]) + xOffset
      const y = latToY(ring[i][1])
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.closePath()
  }

  // 1. Fill all country landmasses (R=255, B=country tone)
  for (let c = 0; c < countries.length; c++) {
    const country = countries[c]
    const toneByte = Math.round(45 + country.tone * 195)
    ctx.fillStyle = `rgb(255, 0, ${toneByte})`

    for (let p = 0; p < country.polygons.length; p++) {
      const poly = country.polygons[p]
      const offsets = [0]
      if (poly.bbox.minLon < -180) offsets.push(width)
      if (poly.bbox.maxLon > 180) offsets.push(-width)

      for (let o = 0; o < offsets.length; o++) {
        ctx.beginPath()
        for (let r = 0; r < poly.rings.length; r++) {
          traceRing(poly.rings[r], offsets[o])
        }
        ctx.fill('evenodd')
      }
    }
  }

  // Helper to stroke MultiLineString onto G channel without erasing R/B via lighter blend
  const strokeMultiLine = (multiLine, lineWidth, greenAlpha) => {
    ctx.save()
    ctx.globalCompositeOperation = 'lighter'
    ctx.strokeStyle = `rgba(0, ${greenAlpha}, 0, 1)`
    ctx.lineWidth = lineWidth
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.beginPath()

    for (let l = 0; l < multiLine.coordinates.length; l++) {
      const line = multiLine.coordinates[l]
      for (let i = 0; i < line.length - 1; i++) {
        const [lon1, lat1] = line[i]
        const [lon2, lat2] = line[i + 1]
        // Skip artificial South Pole seam or antimeridian wrap jumps
        if (lat1 < -89.9 && lat2 < -89.9) continue
        if (Math.abs(lon1 - lon2) > 90) continue
        ctx.moveTo(lonToX(lon1), latToY(lat1))
        ctx.lineTo(lonToX(lon2), latToY(lat2))
      }
    }
    ctx.stroke()
    ctx.restore()
  }

  // 2. Coastline coastal-glow + crisp coastline edge in G channel
  strokeMultiLine(coastlines, 3.2, 110)
  strokeMultiLine(coastlines, 1.4, 145)

  // 3. International country borders in G channel
  strokeMultiLine(borders, 1.5, 190)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.NoColorSpace
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.generateMipmaps = true
  texture.anisotropy = 8
  texture.needsUpdate = true

  return { texture, canvas }
}

/**
 * Converts a GeoJSON MultiLineString (from topojson.mesh) into a 3D LineSegments BufferGeometry,
 * filtering out South Pole closing artifacts and zero-length antimeridian wraps.
 */
function multiLineToBufferGeometry(multiLine, radius) {
  const positions = []
  for (let l = 0; l < multiLine.coordinates.length; l++) {
    const line = multiLine.coordinates[l]
    for (let i = 0; i < line.length - 1; i++) {
      const [lon1, lat1] = line[i]
      const [lon2, lat2] = line[i + 1]

      // Skip artificial -89.999° polar seam in Antarctica
      if (lat1 < -89.9 && lat2 < -89.9) continue
      // Skip degenerate antimeridian jump at exact ±180°
      if (Math.abs(lon1 - lon2) > 179.9 && Math.abs(lat1 - lat2) < 0.05) continue

      const p1 = latLongToVector3(lat1, lon1, radius)
      const p2 = latLongToVector3(lat2, lon2, radius)
      positions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  return geometry
}

export function buildCoastlineGeometry(radius) {
  const { coastlines } = getCountryDataset()
  return multiLineToBufferGeometry(coastlines, radius)
}

export function buildCountryBordersGeometry(radius) {
  const { borders } = getCountryDataset()
  return multiLineToBufferGeometry(borders, radius)
}

/**
 * Builds a 3D LineSegments geometry outlining a single country (for hover/selection highlight).
 */
export function buildCountryHighlightGeometry(country, radius) {
  const positions = []
  if (!country) {
    const empty = new THREE.BufferGeometry()
    empty.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    return empty
  }

  for (let p = 0; p < country.polygons.length; p++) {
    const poly = country.polygons[p]
    for (let r = 0; r < poly.rings.length; r++) {
      const ring = poly.rings[r]
      for (let i = 0; i < ring.length - 1; i++) {
        const [lon1, lat1] = ring[i]
        const [lon2, lat2] = ring[i + 1]
        if (lat1 <= -89.9 || lat2 <= -89.9) continue
        if (Math.abs(lon1) === 180 && Math.abs(lon2) === 180 && Math.abs(lat1 - lat2) > 1) continue
        const p1 = latLongToVector3(lat1, lon1, radius)
        const p2 = latLongToVector3(lat2, lon2, radius)
        positions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z)
      }
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  return geometry
}

/**
 * Builds geographic reference lines on the sphere:
 * - primary: Equator (0°) & Prime Meridian (0°) / Antimeridian (180°)
 * - secondary: Tropics of Cancer/Capricorn (±23.436°) & Arctic/Antarctic Circles (±66.564°)
 */
export function buildGeographicLinesGeometry(radius) {
  const primaryPos = []
  const secondaryPos = []

  const pushParallel = (target, latDeg, segments = 180) => {
    for (let i = 0; i < segments; i++) {
      const lon1 = -180 + (i / segments) * 360
      const lon2 = -180 + ((i + 1) / segments) * 360
      const p1 = latLongToVector3(latDeg, lon1, radius)
      const p2 = latLongToVector3(latDeg, lon2, radius)
      target.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z)
    }
  }

  const pushMeridian = (target, lonDeg, segments = 120) => {
    for (let i = 0; i < segments; i++) {
      const lat1 = -88 + (i / segments) * 176
      const lat2 = -88 + ((i + 1) / segments) * 176
      const p1 = latLongToVector3(lat1, lonDeg, radius)
      const p2 = latLongToVector3(lat2, lonDeg, radius)
      target.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z)
    }
  }

  // Primary: Equator & Prime Meridian + 180°
  pushParallel(primaryPos, 0, 200)
  pushMeridian(primaryPos, 0, 120)
  pushMeridian(primaryPos, 180, 120)

  // Secondary: Tropics & Polar Circles + 30° / 60° parallels
  pushParallel(secondaryPos, 23.436, 180)
  pushParallel(secondaryPos, -23.436, 180)
  pushParallel(secondaryPos, 66.564, 140)
  pushParallel(secondaryPos, -66.564, 140)

  const primary = new THREE.BufferGeometry()
  primary.setAttribute('position', new THREE.Float32BufferAttribute(primaryPos, 3))

  const secondary = new THREE.BufferGeometry()
  secondary.setAttribute('position', new THREE.Float32BufferAttribute(secondaryPos, 3))

  return { primary, secondary }
}

export function getGeographicReferenceLabels() {
  return [
    { text: 'EQUATOR 0°', lat: 0, lon: -30 },
    { text: 'EQUATOR 0°', lat: 0, lon: 140 },
    { text: 'TROPIC OF CANCER 23.4°N', lat: 23.436, lon: -42 },
    { text: 'TROPIC OF CAPRICORN 23.4°S', lat: -23.436, lon: -10 },
    { text: 'ARCTIC CIRCLE 66.6°N', lat: 66.564, lon: -35 },
    { text: 'ANTARCTIC CIRCLE 66.6°S', lat: -66.564, lon: 10 },
    { text: 'PRIME MERIDIAN 0°', lat: 18, lon: 0 },
  ]
}
