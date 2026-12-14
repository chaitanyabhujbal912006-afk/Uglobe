import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { latLongToVector3 } from '../utils/coords.js'
import { playTargetLockSound } from '../utils/soundEngine.js'
import { computeSatelliteOrbitPoints } from '../hooks/useSatellites.js'
import {
  vector3ToLatLong,
  getCountryDataset,
  findCountryAt,
  buildGeographicTexture,
  buildCoastlineGeometry,
  buildCountryBordersGeometry,
  buildCountryHighlightGeometry,
  buildGeographicLinesGeometry,
  getGeographicReferenceLabels,
} from '../utils/geography.js'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const GLOBE_RADIUS = 2

const SUN_DIR        = new THREE.Vector3(5, 3, 5).normalize()
const CAMERA_DEFAULT = new THREE.Vector3(0, 0, 6)
const RESET_DURATION = 1.5
const MAX_INSTANCES  = 15000
const TRAIL_ANGLE    = 0.055 // arc radians backward along heading (~3.1° on globe surface)

// ---------------------------------------------------------------------------
// Heading quaternion helpers (module-level, no allocations in hot path)
// ---------------------------------------------------------------------------
const _Y      = new THREE.Vector3(0, 1, 0)
const _hNorth = new THREE.Vector3()
const _hEast  = new THREE.Vector3()
const _hDir   = new THREE.Vector3()
const _hPos   = new THREE.Vector3()

/**
 * Rotate a geometry-default +Y axis to lie flat on the globe surface pointing
 * in the given compass heading.
 *
 * Coordinate system (coords.js):
 *   x = cos(lat)*cos(-lon)   y = sin(lat)   z = cos(lat)*sin(-lon)
 * → North pole = +Y.  North tangent = normalize(Y - (Y·p̂)p̂).
 * → East tangent = cross(p̂, north)  [negated-lon makes this genuinely east]
 */
function computeHeadingQuat(lat, lon, headingDeg, out) {
  const { x, y, z } = latLongToVector3(lat, lon, 1)
  _hPos.set(x, y, z)

  const dot = _Y.dot(_hPos)
  _hNorth.copy(_Y).addScaledVector(_hPos, -dot)

  if (_hNorth.lengthSq() < 1e-8) {
    _hNorth.set(1, 0, 0)
  } else {
    _hNorth.normalize()
  }

  _hEast.crossVectors(_hPos, _hNorth)

  const rad = (headingDeg || 0) * (Math.PI / 180)
  _hDir
    .copy(_hNorth).multiplyScalar(Math.cos(rad))
    .addScaledVector(_hEast, Math.sin(rad))
    .normalize()

  out.setFromUnitVectors(_Y, _hDir)
}

// ---------------------------------------------------------------------------
// Altitude → Complex 4-Band Data Gradient
//   0 – 4,000 m     → Vibrant Orange (20°)  to  Neon Green (140°)
//   4,000 – 8,000 m → Neon Green (140°)     to  Electric Cyan (190°)
//   8,000 – 12,000+m→ Electric Cyan (190°)  to  Deep Sapphire Blue (225°)
// ---------------------------------------------------------------------------
const _altColor = new THREE.Color()
function altitudeToColor(altMeters) {
  const a = altMeters ?? 8000
  const t = Math.max(0, Math.min(1, a / 12000))

  let hueDeg
  if (t < 0.33) {
    // 0 to 4,000m: Vibrant Orange (20°) → Green (140°)
    const k = t / 0.33
    hueDeg = 20 + k * (140 - 20)
  } else if (t < 0.66) {
    // 4,000m to 8,000m: Green (140°) → Electric Cyan (190°)
    const k = (t - 0.33) / 0.33
    hueDeg = 140 + k * (190 - 140)
  } else {
    // 8,000m to 12,000m+: Electric Cyan (190°) → Deep Sapphire Blue (225°)
    const k = Math.min(1, (t - 0.66) / 0.34)
    hueDeg = 190 + k * (225 - 190)
  }

  _altColor.setHSL(hueDeg / 360, 1.0, 0.55)
  // Balanced HDR luminance so dense hubs (US/Europe) glow without washing out map outlines
  _altColor.multiplyScalar(1.35)
  return _altColor
}

// ---------------------------------------------------------------------------
// Reusable scratch objects (avoid per-frame allocations)
// ---------------------------------------------------------------------------
const _mat       = new THREE.Matrix4()
const _pos       = new THREE.Vector3()
const _quat      = new THREE.Quaternion()
const _scale     = new THREE.Vector3()
const _color     = new THREE.Color()
const _origin    = new THREE.Vector3()
const _trailAxis = new THREE.Vector3()
const _trailNorm = new THREE.Vector3()
const _trailQRot = new THREE.Quaternion()

/**
 * Creates a sleek low-poly paper airplane BufferGeometry.
 * +Y points toward the nose (flight heading), +Z is outward from globe surface.
 */
function createPaperAirplaneGeometry() {
  const geom = new THREE.BufferGeometry()

  const nose      = [0,      0.016,  0.0005]
  const leftWing  = [-0.008, -0.012, 0.002]
  const rightWing = [0.008,  -0.012, 0.002]
  const spine     = [0,      -0.010, 0.0005]
  const keel      = [0,      -0.006, -0.003]

  // 4 Triangles (12 vertices total)
  const positions = new Float32Array([
    // Top Left Wing
    ...nose, ...leftWing, ...spine,
    // Top Right Wing
    ...nose, ...spine, ...rightWing,
    // Bottom Left Keel
    ...nose, ...keel, ...leftWing,
    // Bottom Right Keel
    ...nose, ...rightWing, ...keel,
  ])

  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geom.computeVertexNormals()
  return geom
}

// Major global flight routes for 3D Arcs
const MAJOR_ROUTES = [
  { from: [51.5074, -0.1278],  to: [40.7128, -74.0060] },  // London ↔ NYC
  { from: [35.6762, 139.6503], to: [34.0522, -118.2437] }, // Tokyo ↔ LA
  { from: [25.2048, 55.2708],  to: [1.3521, 103.8198] },   // Dubai ↔ Singapore
  { from: [-33.8688, 151.2093],to: [1.3521, 103.8198] },   // Sydney ↔ Singapore
  { from: [48.8566, 2.3522],   to: [25.2048, 55.2708] },   // Paris ↔ Dubai
  { from: [22.3193, 114.1694], to: [37.7749, -122.4194] }, // Hong Kong ↔ SF
  { from: [-23.5505, -46.6333],to: [40.7128, -74.0060] },  // São Paulo ↔ NYC
  { from: [51.5074, -0.1278],  to: [25.2048, 55.2708] },   // London ↔ Dubai
  { from: [35.6762, 139.6503], to: [51.5074, -0.1278] },   // Tokyo ↔ London
  { from: [1.3521, 103.8198],  to: [51.5074, -0.1278] },   // Singapore ↔ London
  { from: [19.0760, 72.8777],  to: [51.5074, -0.1278] },   // Mumbai ↔ London
  { from: [37.5665, 126.9780], to: [37.7749, -122.4194] }, // Seoul ↔ SF
]

/**
 * Calculates 3D Quadratic Bézier curves over the sphere's surface.
 * Uses spherical linear interpolation (slerp) to calculate the peak height
 * of the arc based on the angular distance between the two points.
 * Returns a single THREE.LineSegments geometry built from a flat Float32Array.
 */
function create3DArcLines(radius) {
  const segmentsPerArc = 48
  const totalArcs = MAJOR_ROUTES.length
  // Each arc segment has 2 vertices, each vertex has 3 floats (x, y, z)
  const verticesArray = new Float32Array(totalArcs * segmentsPerArc * 2 * 3)
  let attrIdx = 0

  const v1 = new THREE.Vector3()
  const v2 = new THREE.Vector3()
  const u1 = new THREE.Vector3()
  const u2 = new THREE.Vector3()
  const midNorm = new THREE.Vector3()
  const control = new THREE.Vector3()
  const currPt = new THREE.Vector3()
  const prevPt = new THREE.Vector3()

  MAJOR_ROUTES.forEach((route) => {
    // 1. Convert lat/lon to 3D Cartesian points on sphere
    const p1 = latLongToVector3(route.from[0], route.from[1], radius * 1.008)
    const p2 = latLongToVector3(route.to[0], route.to[1], radius * 1.008)
    v1.copy(p1)
    v2.copy(p2)

    // 2. Compute angular distance & slerp direction vector for peak height
    u1.copy(v1).normalize()
    u2.copy(v2).normalize()
    const dot = Math.max(-1, Math.min(1, u1.dot(u2)))
    const angleRad = Math.acos(dot)

    // Spherical linear interpolation midpoint (t = 0.5) for peak control vector
    midNorm.addVectors(u1, u2).normalize()

    // Peak height scales dynamically based on slerp angular distance
    const peakAltitude = radius + Math.min(angleRad * 0.75, 1.4)
    control.copy(midNorm).multiplyScalar(peakAltitude)

    // 3. Sample 3D Quadratic Bézier curve through (v1, control, v2)
    const curve = new THREE.QuadraticBezierCurve3(v1, control, v2)

    for (let i = 0; i <= segmentsPerArc; i++) {
      const t = i / segmentsPerArc
      curve.getPoint(t, currPt)

      if (i > 0) {
        // Line segment: start vertex
        verticesArray[attrIdx++] = prevPt.x
        verticesArray[attrIdx++] = prevPt.y
        verticesArray[attrIdx++] = prevPt.z

        // Line segment: end vertex
        verticesArray[attrIdx++] = currPt.x
        verticesArray[attrIdx++] = currPt.y
        verticesArray[attrIdx++] = currPt.z
      }
      prevPt.copy(currPt)
    }
  })

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(verticesArray, 3))
  return geo
}

// Global Tectonic Fault Belts (Pacific Ring of Fire, Mid-Atlantic, Alpine-Himalayan)
const TECTONIC_BELTS = [
  // West Pacific Rim
  [-45, 168], [-38, 178], [-20, 169], [-15, 167], [-5, 150], [0, 125], [10, 126], [22, 121], [35, 140], [45, 150], [53, 160], [52, -175], [55, -160], [60, -145],
  // North America Pacific Coast -> San Andreas -> Central America -> Andean Subduction
  [50, -130], [38, -123], [32, -116], [20, -105], [10, -85], [5, -78], [-10, -78], [-25, -71], [-40, -74], [-55, -67],
  // Mid-Atlantic Ridge
  [75, 5], [65, -18], [50, -30], [35, -35], [20, -45], [0, -25], [-20, -15], [-40, -18], [-55, 0],
  // Alpine-Himalayan Belt (Mediterranean -> Iran -> Himalayas -> Sunda)
  [38, 15], [38, 25], [38, 45], [35, 55], [30, 70], [28, 85], [25, 95], [15, 98], [-5, 105], [-8, 115], [-9, 125]
]

function createTectonicLines(radius) {
  const positions = []
  for (let i = 0; i < TECTONIC_BELTS.length - 1; i++) {
    const p1 = latLongToVector3(TECTONIC_BELTS[i][0], TECTONIC_BELTS[i][1], radius * 1.003)
    const p2 = latLongToVector3(TECTONIC_BELTS[i + 1][0], TECTONIC_BELTS[i + 1][1], radius * 1.003)
    const dist = p1.distanceTo(p2)
    if (dist < 1.4) {
      positions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  return geo
}

// ---------------------------------------------------------------------------
// Real-time solar position calculator (declination & UTC hour angle)
// ---------------------------------------------------------------------------
function getSolarDirection() {
  const now = new Date()
  const startOfYear = new Date(now.getFullYear(), 0, 0)
  const diff = now - startOfYear
  const oneDay = 1000 * 60 * 60 * 24
  const dayOfYear = Math.floor(diff / oneDay)

  const declination = -23.44 * Math.cos((2 * Math.PI / 365) * (dayOfYear + 10)) * (Math.PI / 180)
  const utcHours = now.getUTCHours() + now.getUTCMinutes() / 60
  const lonRad = ((12 - utcHours) * 15) * (Math.PI / 180)

  const x = Math.cos(declination) * Math.cos(lonRad)
  const y = Math.sin(declination)
  const z = Math.cos(declination) * Math.sin(-lonRad)
  return new THREE.Vector3(x, y, z).normalize()
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------
export default function Globe({
  flights = [],
  earthquakes = [],
  satellites = [],
  activeLayer = 'all',
  filterQuery = '',
  minAltitude = 0,
  maxAltitude = 20000,
  minMagnitude = 0,
  renderMode = 'grid', // 'grid' | 'solar' | 'night'
  cinematicMode = false,
  atmosphereTheme = 'cyan', // 'cyan' | 'amber' | 'matrix' | 'violet'
  showCountryBorders = true,
  showCountryLabels = true,
  showGeoGrid = true,
  selectedTarget = null,
  measureMode = false,
  measurePoints = [],
  onAddMeasurePoint,
  onSelectTarget,
  onHoverGeoChange,
  onResetReady,
  onFlyToTargetReady,
  onFlyToLocationReady,
  onFlyToPresetReady,
}) {
  const containerRef       = useRef(null)
  const labelCanvasRef     = useRef(null)
  const atmoMatRef         = useRef(null)
  const flightsRef         = useRef(flights)
  const earthquakesRef     = useRef(earthquakes)
  const satellitesRef      = useRef(satellites)
  const activeLayerRef     = useRef(activeLayer)
  const filterQueryRef     = useRef(filterQuery)
  const minAltitudeRef     = useRef(minAltitude)
  const maxAltitudeRef     = useRef(maxAltitude)
  const minMagnitudeRef    = useRef(minMagnitude)
  const renderModeRef      = useRef(renderMode)
  const cinematicModeRef   = useRef(cinematicMode)
  const showBordersRef     = useRef(showCountryBorders)
  const showLabelsRef      = useRef(showCountryLabels)
  const showGeoGridRef     = useRef(showGeoGrid)
  const selectedTargetRef  = useRef(selectedTarget)
  const lastTrajKeyRef     = useRef(null)
  const hoveredCountryRef  = useRef(null)
  const onHoverGeoRef      = useRef(onHoverGeoChange)

  const measureModeRef        = useRef(measureMode)
  const measurePointsRef      = useRef(measurePoints)
  const onAddMeasurePointRef  = useRef(onAddMeasurePoint)

  const visibleFlightsRef    = useRef([])
  const visibleSatellitesRef = useRef([])
  const visibleEarthquakesRef= useRef([])

  const instancedMeshRef   = useRef(null)
  const satellitesMeshRef  = useRef(null)
  const earthquakesMeshRef = useRef(null)
  const arcsMeshRef        = useRef(null)
  const selectionRingRef   = useRef(null)
  const trailGeoRef        = useRef(null)
  const trailMatRef        = useRef(null)
  const globeGroupRef      = useRef(null)
  const cameraRef          = useRef(null)
  const controlsRef        = useRef(null)
  const earthMatRef        = useRef(null)
  const earthMeshRef       = useRef(null)
  const bordersLinesRef    = useRef(null)
  const geoLinesPrimaryRef = useRef(null)
  const geoLinesSecondRef  = useRef(null)
  const hoverHighlightRef  = useRef(null)
  const selectHighlightRef = useRef(null)
  const seismicWavesMeshRef= useRef(null)
  const tectonicMeshRef    = useRef(null)
  const measureGroupRef    = useRef(null)
  const trajectoryGroupRef = useRef(null)

  const flyToStateRef      = useRef(null)

  useEffect(() => {
    flightsRef.current      = flights
    earthquakesRef.current  = earthquakes
    satellitesRef.current   = satellites
    activeLayerRef.current  = activeLayer
    filterQueryRef.current  = filterQuery
    minAltitudeRef.current  = minAltitude
    maxAltitudeRef.current  = maxAltitude
    minMagnitudeRef.current = minMagnitude
    renderModeRef.current   = renderMode
    cinematicModeRef.current= cinematicMode
    updateMarkers()
  }, [flights, earthquakes, satellites, activeLayer, filterQuery, minAltitude, maxAltitude, minMagnitude, renderMode, cinematicMode])

  useEffect(() => {
    showBordersRef.current = showCountryBorders
    showLabelsRef.current  = showCountryLabels
    showGeoGridRef.current = showGeoGrid
    onHoverGeoRef.current  = onHoverGeoChange

    if (bordersLinesRef.current) bordersLinesRef.current.visible = showCountryBorders
    if (geoLinesPrimaryRef.current) geoLinesPrimaryRef.current.visible = showGeoGrid
    if (geoLinesSecondRef.current) geoLinesSecondRef.current.visible = showGeoGrid
    if (earthMatRef.current) {
      earthMatRef.current.uniforms.uShowBorders.value = showCountryBorders ? 1.0 : 0.0
      earthMatRef.current.uniforms.uShowGrid.value    = showGeoGrid ? 1.0 : 0.0
    }
  }, [showCountryBorders, showCountryLabels, showGeoGrid, onHoverGeoChange])

  useEffect(() => {
    measureModeRef.current       = measureMode
    measurePointsRef.current     = measurePoints
    onAddMeasurePointRef.current = onAddMeasurePoint
    updateMeasureVisuals()
  }, [measureMode, measurePoints, onAddMeasurePoint])

  useEffect(() => {
    selectedTargetRef.current = selectedTarget
    if (selectedTarget && selectedTarget.type !== 'country') {
      positionSelectionRingForTarget(selectedTarget)
      const trajKey = `${selectedTarget.type || 't'}:${selectedTarget.id || selectedTarget.noradId || ''}`
      if (selectedTarget.type !== 'satellite' || lastTrajKeyRef.current !== trajKey) {
        lastTrajKeyRef.current = trajKey
        updateSelectedTargetTrajectory(selectedTarget)
      }
    } else {
      if (selectionRingRef.current) selectionRingRef.current.visible = false
      lastTrajKeyRef.current = null
      updateSelectedTargetTrajectory(null)
    }

    const selectLines = selectHighlightRef.current
    if (selectLines) {
      if (selectedTarget?.type === 'country') {
        const { countries } = getCountryDataset()
        const countryObj = countries.find(
          (c) => (selectedTarget.id != null && c.id === selectedTarget.id) || c.name === selectedTarget.name
        )
        if (countryObj) {
          const nextGeo = buildCountryHighlightGeometry(countryObj, GLOBE_RADIUS * 1.0055)
          if (selectLines.geometry) selectLines.geometry.dispose()
          selectLines.geometry = nextGeo
          selectLines.visible = true
        } else {
          selectLines.visible = false
        }
      } else {
        selectLines.visible = false
      }
    }
  }, [selectedTarget])

  useEffect(() => {
    if (!atmoMatRef.current) return
    const colors = {
      cyan: new THREE.Color(0.0, 0.75, 1.0),
      amber: new THREE.Color(1.0, 0.55, 0.0),
      matrix: new THREE.Color(0.0, 1.0, 0.45),
      violet: new THREE.Color(0.7, 0.2, 1.0),
    }
    const c = colors[atmosphereTheme] || colors.cyan
    atmoMatRef.current.uniforms.uAtmoColor.value.copy(c)
  }, [atmosphereTheme])


  // -------------------------------------------------------------------------
  // updateMarkers — updates 3D meshes & populates visible target index arrays
  // -------------------------------------------------------------------------
  function updateMarkers() {
    const layer = activeLayerRef.current
    const showFlights = layer === 'all' || layer === 'flights'
    const showSats    = layer === 'all' || layer === 'satellites'
    const showEqs     = layer === 'all' || layer === 'earthquakes'

    const minAlt = minAltitudeRef.current
    const maxAlt = maxAltitudeRef.current
    const minMag = minMagnitudeRef.current
    const query  = (filterQueryRef.current || '').toLowerCase().trim()

    // --- 1. Flights & Trails ---
    const mesh = instancedMeshRef.current
    if (mesh) {
      const currentFlights = flightsRef.current
      const filtered = showFlights
        ? currentFlights.filter((f) => {
            const alt = f.altitude ?? 8000
            if (alt < minAlt || alt > maxAlt) return false
            if (!query) return true
            return (
              (f.callsign || '').toLowerCase().includes(query) ||
              (f.originCountry || '').toLowerCase().includes(query)
            )
          })
        : []

      visibleFlightsRef.current = filtered
      const n = Math.min(filtered.length, MAX_INSTANCES)
      mesh.count = n

      const trailGeo = trailGeoRef.current
      const tPos = trailGeo?.attributes?.position?.array
      const tCol = trailGeo?.attributes?.aColor?.array
      const tAlp = trailGeo?.attributes?.aAlpha?.array

      for (let i = 0; i < n; i++) {
        const f = filtered[i]
        const raw = latLongToVector3(f.latitude, f.longitude, GLOBE_RADIUS * 1.012)
        _pos.set(raw.x, raw.y, raw.z)

        computeHeadingQuat(f.latitude, f.longitude, f.heading ?? 0, _quat)
        _scale.set(1, 1, 1)
        _mat.compose(_pos, _quat, _scale)
        mesh.setMatrixAt(i, _mat)

        altitudeToColor(f.altitude)
        const tr = _altColor.r, tg = _altColor.g, tb = _altColor.b
        mesh.setColorAt(i, _altColor)

        if (tPos) {
          const v0 = i * 2
          const v1 = i * 2 + 1

          tPos[v0 * 3] = _pos.x; tPos[v0 * 3 + 1] = _pos.y; tPos[v0 * 3 + 2] = _pos.z
          tAlp[v0] = 1.0

          _trailAxis.crossVectors(_hPos, _hDir).normalize()
          _trailQRot.setFromAxisAngle(_trailAxis, -TRAIL_ANGLE)
          _trailNorm.copy(_hPos).applyQuaternion(_trailQRot)
          const R = GLOBE_RADIUS * 1.012
          tPos[v1 * 3] = _trailNorm.x * R; tPos[v1 * 3 + 1] = _trailNorm.y * R; tPos[v1 * 3 + 2] = _trailNorm.z * R
          tAlp[v1] = 0.0

          tCol[v0 * 3] = tr; tCol[v0 * 3 + 1] = tg; tCol[v0 * 3 + 2] = tb
          tCol[v1 * 3] = tr; tCol[v1 * 3 + 1] = tg; tCol[v1 * 3 + 2] = tb
        }
      }

      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true

      if (trailGeo && tPos) {
        trailGeo.attributes.position.needsUpdate = true
        trailGeo.attributes.aColor.needsUpdate   = true
        trailGeo.attributes.aAlpha.needsUpdate   = true
        trailGeo.setDrawRange(0, n * 2)
      }
    }

    // --- 2. 3D Great-Circle Arcs ---
    if (arcsMeshRef.current) {
      arcsMeshRef.current.visible = showFlights
    }

    // --- 3. Satellites (Orbital Altitude) ---
    const satMesh = satellitesMeshRef.current
    if (satMesh) {
      const currentSats = satellitesRef.current
      const filtered = showSats
        ? currentSats.filter((s) => {
            if (!query) return true
            return (
              (s.name || '').toLowerCase().includes(query) ||
              String(s.noradId || '').includes(query)
            )
          })
        : []

      visibleSatellitesRef.current = filtered
      const nSat = Math.min(filtered.length, 300)
      satMesh.count = nSat

      for (let i = 0; i < nSat; i++) {
        const s = filtered[i]
        const rOrbit = GLOBE_RADIUS * (1.16 + (s.altitudeKm / 3500))
        const raw = latLongToVector3(s.latitude, s.longitude, rOrbit)
        _pos.set(raw.x, raw.y, raw.z)
        _quat.identity()
        _scale.setScalar(1.0)
        _mat.compose(_pos, _quat, _scale)
        satMesh.setMatrixAt(i, _mat)

        _color.setHSL(0.52 + (i % 4) * 0.1, 1.0, 0.7).multiplyScalar(2.5)
        satMesh.setColorAt(i, _color)
      }
      satMesh.instanceMatrix.needsUpdate = true
      if (satMesh.instanceColor) satMesh.instanceColor.needsUpdate = true
    }

    // --- 4. Earthquakes ---
    const eqMesh = earthquakesMeshRef.current
    if (eqMesh) {
      const currentEqs = earthquakesRef.current
      const filtered = showEqs
        ? currentEqs.filter((eq) => {
            if (eq.magnitude < minMag) return false
            if (!query) return true
            return (eq.title || '').toLowerCase().includes(query)
          })
        : []

      visibleEarthquakesRef.current = filtered
      const nEq = Math.min(filtered.length, 100)
      eqMesh.count = nEq

      for (let i = 0; i < nEq; i++) {
        const eq = filtered[i]
        const raw = latLongToVector3(eq.latitude, eq.longitude, GLOBE_RADIUS * 1.004)
        _pos.set(raw.x, raw.y, raw.z)
        _hPos.set(raw.x, raw.y, raw.z).normalize()
        _quat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), _hPos)

        const magScale = 0.6 + Math.min(eq.magnitude, 8) * 0.35
        _scale.set(magScale, magScale, magScale)
        _mat.compose(_pos, _quat, _scale)
        eqMesh.setMatrixAt(i, _mat)

        const tMag = Math.min(1, Math.max(0, (eq.magnitude - 2.5) / 5.0))
        _color.setHSL(0.14 - tMag * 0.14, 1.0, 0.55).multiplyScalar(2.5)
        eqMesh.setColorAt(i, _color)
      }
      eqMesh.instanceMatrix.needsUpdate = true
      if (eqMesh.instanceColor) eqMesh.instanceColor.needsUpdate = true

      const wavesMesh = seismicWavesMeshRef.current
      if (wavesMesh) {
        wavesMesh.count = nEq
        for (let i = 0; i < nEq; i++) {
          const eq = filtered[i]
          const raw = latLongToVector3(eq.latitude, eq.longitude, GLOBE_RADIUS * 1.002)
          _pos.set(raw.x, raw.y, raw.z)
          _hPos.set(raw.x, raw.y, raw.z).normalize()
          _quat.setFromUnitVectors(_Y, _hPos)
          _scale.setScalar(1.0 + Math.min(eq.magnitude, 7) * 0.25)
          _mat.compose(_pos, _quat, _scale)
          wavesMesh.setMatrixAt(i, _mat)
        }
        wavesMesh.instanceMatrix.needsUpdate = true
      }
    }

    if (tectonicMeshRef.current) {
      tectonicMeshRef.current.visible = showEqs
    }

    if (selectedTarget) {
      positionSelectionRingForTarget(selectedTarget)
    }
  }

  // -------------------------------------------------------------------------
  // positionSelectionRingForTarget — position target lock reticle ring
  // -------------------------------------------------------------------------
  function positionSelectionRingForTarget(target) {
    const ring = selectionRingRef.current
    if (!ring || !target || target.type === 'country' || target.latitude == null || target.longitude == null) {
      if (ring) ring.visible = false
      return
    }

    let r = GLOBE_RADIUS * 1.013
    if (target.type === 'satellite' || target.noradId) {
      r = GLOBE_RADIUS * (1.16 + ((target.altitudeKm || 500) / 3500))
    } else if (target.type === 'earthquake' || target.magnitude) {
      r = GLOBE_RADIUS * 1.005
    }

    const raw = latLongToVector3(target.latitude, target.longitude, r)
    _pos.set(raw.x, raw.y, raw.z)
    _hPos.set(raw.x, raw.y, raw.z).normalize()
    _quat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), _hPos)
    ring.position.copy(_pos)
    ring.quaternion.copy(_quat)
    ring.visible = true
  }

  // -------------------------------------------------------------------------
  // flyToTarget — smooth camera fly-to tween
  // -------------------------------------------------------------------------
  function flyToTarget(target) {
    if (!target || target.latitude == null || target.longitude == null) return
    const camera = cameraRef.current
    const controls = controlsRef.current
    if (!camera || !controls) return

    let r = GLOBE_RADIUS * 1.013
    if (target.type === 'satellite') r = GLOBE_RADIUS * (1.16 + ((target.altitudeKm || 500) / 3500))
    else if (target.type === 'country') r = GLOBE_RADIUS

    const targetLocal = latLongToVector3(target.latitude, target.longitude, r)
    // Convert target local point to world space if globe rotated
    const targetWorld = targetLocal.clone()
    if (globeGroupRef.current) {
      targetWorld.applyMatrix4(globeGroupRef.current.matrixWorld)
    }

    const isPortrait = window.innerWidth < window.innerHeight
    const distMult = isPortrait ? Math.max(1.35, (window.innerHeight / window.innerWidth) * 0.72) : 1
    let desiredDist = Math.max(3.6 * distMult, targetWorld.length() * 1.85 * distMult)
    if (target.type === 'country') {
      const box = target.mainlandBbox || target.bbox
      const span = Math.max(
        Math.abs((box?.maxLat ?? 10) - (box?.minLat ?? 0)),
        Math.abs((box?.maxLon ?? 10) - (box?.minLon ?? 0))
      )
      const zoomDist = span > 45 ? 4.8 : span > 20 ? 4.1 : span > 8 ? 3.5 : 3.0
      desiredDist = zoomDist * distMult
    }
    const camPos = targetWorld.clone().normalize().multiplyScalar(desiredDist)

    flyToStateRef.current = {
      fromPos: camera.position.clone(),
      toPos: camPos,
      fromTarget: controls.target.clone(),
      toTarget: _origin.clone(),
      startTime: performance.now() / 1000,
      duration: 1.25,
    }
    controls.enabled = false
  }

  // -------------------------------------------------------------------------
  // flyToLocation — smooth camera fly-to tween to geographical coordinates
  // -------------------------------------------------------------------------
  function flyToLocation(lat, lon, dist = 4.2) {
    const camera = cameraRef.current
    const controls = controlsRef.current
    if (!camera || !controls) return

    const targetLocal = latLongToVector3(lat, lon, GLOBE_RADIUS)
    const targetWorld = targetLocal.clone()
    if (globeGroupRef.current) {
      targetWorld.applyMatrix4(globeGroupRef.current.matrixWorld)
    }

    const isPortrait = window.innerWidth < window.innerHeight
    const actualDist = isPortrait ? dist * Math.max(1.35, (window.innerHeight / window.innerWidth) * 0.72) : dist
    const camPos = targetWorld.clone().normalize().multiplyScalar(actualDist)

    flyToStateRef.current = {
      fromPos: camera.position.clone(),
      toPos: camPos,
      fromTarget: controls.target.clone(),
      toTarget: _origin.clone(),
      startTime: performance.now() / 1000,
      duration: 1.25,
    }
    controls.enabled = false
  }

  // -------------------------------------------------------------------------
  // updateMeasureVisuals — renders 3D distance measurement arc & marker pins
  // -------------------------------------------------------------------------
  function updateMeasureVisuals() {
    const group = measureGroupRef.current
    if (!group) return

    while (group.children.length > 0) {
      const child = group.children[0]
      group.remove(child)
      if (child.geometry) child.geometry.dispose()
      if (child.material) child.material.dispose()
    }

    const points = measurePointsRef.current || []
    if (points.length === 0) return

    points.forEach((pt, idx) => {
      const raw = latLongToVector3(pt.lat, pt.lon, GLOBE_RADIUS * 1.015)
      const markerGeo = new THREE.CylinderGeometry(0.008, 0.024, 0.12, 16)
      markerGeo.translate(0, 0.06, 0)
      const colorHex = idx === 0 ? 0x00f3ff : 0xffa500
      const markerMat = new THREE.MeshBasicMaterial({ color: colorHex, toneMapped: false })
      const markerMesh = new THREE.Mesh(markerGeo, markerMat)

      _pos.set(raw.x, raw.y, raw.z)
      _hPos.set(raw.x, raw.y, raw.z).normalize()
      _quat.setFromUnitVectors(_Y, _hPos)
      markerMesh.position.copy(_pos)
      markerMesh.quaternion.copy(_quat)
      group.add(markerMesh)

      const ringGeo = new THREE.RingGeometry(0.02, 0.035, 32)
      const ringMat = new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide, transparent: true, opacity: 0.8, toneMapped: false })
      const ringMesh = new THREE.Mesh(ringGeo, ringMat)
      ringMesh.position.copy(_pos)
      ringMesh.quaternion.copy(_quat)
      group.add(ringMesh)
    })

    if (points.length >= 2) {
      const p1 = latLongToVector3(points[0].lat, points[0].lon, GLOBE_RADIUS * 1.015)
      const p2 = latLongToVector3(points[1].lat, points[1].lon, GLOBE_RADIUS * 1.015)

      const u1 = p1.clone().normalize()
      const u2 = p2.clone().normalize()
      const dot = Math.max(-1, Math.min(1, u1.dot(u2)))
      const angleRad = Math.acos(dot)
      const midNorm = new THREE.Vector3().addVectors(u1, u2).normalize()
      const peakAltitude = GLOBE_RADIUS + Math.min(angleRad * 0.75, 1.4)
      const control = midNorm.multiplyScalar(peakAltitude)

      const curve = new THREE.QuadraticBezierCurve3(p1, control, p2)
      const curvePoints = curve.getPoints(64)
      const arcGeo = new THREE.BufferGeometry().setFromPoints(curvePoints)
      const arcMat = new THREE.LineBasicMaterial({
        color: 0xffa500,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      })
      const arcMesh = new THREE.Line(arcGeo, arcMat)
      group.add(arcMesh)
    }
  }

  // -------------------------------------------------------------------------
  // updateSelectedTargetTrajectory — renders forward projected vector path
  // -------------------------------------------------------------------------
  function updateSelectedTargetTrajectory(target) {
    const group = trajectoryGroupRef.current
    if (!group) return

    while (group.children.length > 0) {
      const child = group.children[0]
      group.remove(child)
      if (child.geometry) child.geometry.dispose()
      if (child.material) child.material.dispose()
    }

    if (!target || target.latitude == null || target.longitude == null) return

    const lat = target.latitude
    const lon = target.longitude

    if (target.type === 'satellite' || target.noradId) {
      // Real SGP4 1-orbit ephemeris trajectory when satrec is available; fallback to inclination ring
      let orbPts = target.satrec
        ? computeSatelliteOrbitPoints(target.satrec, target.orbitPeriodMin, GLOBE_RADIUS, 128)
        : null

      if (!orbPts) {
        const rOrb = GLOBE_RADIUS * (1.16 + ((target.altitudeKm || 500) / 3500))
        const satPos = latLongToVector3(lat, lon, rOrb)
        const u = satPos.clone().normalize()

        const incRad = ((target.inclinationDeg || 51.6) * Math.PI) / 180
        const lonRad = (lon * Math.PI) / 180
        const orbNormal = new THREE.Vector3(
          Math.sin(incRad) * Math.sin(lonRad),
          Math.cos(incRad),
          Math.sin(incRad) * Math.cos(lonRad)
        ).normalize()

        const v = new THREE.Vector3().crossVectors(orbNormal, u).normalize()
        if (v.lengthSq() < 0.1) {
          v.crossVectors(new THREE.Vector3(0, 1, 0), u).normalize()
        }

        orbPts = []
        const orbitSteps = 128
        for (let i = 0; i <= orbitSteps; i++) {
          const theta = (i / orbitSteps) * Math.PI * 2
          const pt = new THREE.Vector3()
            .copy(u).multiplyScalar(Math.cos(theta))
            .addScaledVector(v, Math.sin(theta))
            .multiplyScalar(rOrb)
          orbPts.push(pt)
        }
      }

      const orbGeo = new THREE.BufferGeometry().setFromPoints(orbPts)
      const orbMat = new THREE.LineDashedMaterial({
        color: 0x00ff88,
        dashSize: 0.05,
        gapSize: 0.025,
        transparent: true,
        opacity: 0.9,
        toneMapped: false,
      })
      const orbLine = new THREE.Line(orbGeo, orbMat)
      orbLine.computeLineDistances()
      group.add(orbLine)
      return
    }

    const heading = target.heading ?? 0
    const r = GLOBE_RADIUS * 1.013

    const pts = []
    const steps = 32
    const maxArcDeg = 10
    const radHeading = (heading * Math.PI) / 180

    for (let i = 0; i <= steps; i++) {
      const frac = i / steps
      const distDeg = frac * maxArcDeg
      const lat1 = (lat * Math.PI) / 180
      const lon1 = (lon * Math.PI) / 180
      const dRad = (distDeg * Math.PI) / 180

      const lat2 = Math.asin(
        Math.sin(lat1) * Math.cos(dRad) +
        Math.cos(lat1) * Math.sin(dRad) * Math.cos(radHeading)
      )
      const lon2 = lon1 + Math.atan2(
        Math.sin(radHeading) * Math.sin(dRad) * Math.cos(lat1),
        Math.cos(dRad) - Math.sin(lat1) * Math.sin(lat2)
      )

      const p = latLongToVector3((lat2 * 180) / Math.PI, (lon2 * 180) / Math.PI, r + frac * 0.05)
      pts.push(p)
    }

    const trajGeo = new THREE.BufferGeometry().setFromPoints(pts)
    const trajMat = new THREE.LineDashedMaterial({
      color: 0x00f3ff,
      dashSize: 0.03,
      gapSize: 0.02,
      transparent: true,
      opacity: 0.9,
      toneMapped: false,
    })
    const trajLine = new THREE.Line(trajGeo, trajMat)
    trajLine.computeLineDistances()
    group.add(trajLine)
  }


  // -------------------------------------------------------------------------
  // Scene setup — runs once on mount
  // -------------------------------------------------------------------------
  useEffect(() => {
    const container = containerRef.current
    const width  = container.clientWidth
    const height = container.clientHeight

    const scene  = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 1000)
    const isPortrait = width < height
    const initialCamZ = isPortrait ? Math.max(6.5, (height / width) * 4.4) : 6
    camera.position.set(0, 0, initialCamZ)
    cameraRef.current = camera

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setSize(width, height)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.toneMapping = THREE.NoToneMapping
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace
    container.appendChild(renderer.domElement)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.05
    controls.minDistance = 2.4
    controls.maxDistance = 25
    controls.rotateSpeed = isPortrait ? 0.55 : 0.4
    controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    }
    controlsRef.current = controls

    // Lighting
    scene.add(new THREE.AmbientLight(0x445577, 1.2))
    const sunLight = new THREE.DirectionalLight(0xffffff, 1.5)
    sunLight.position.set(5, 3, 5)
    scene.add(sunLight)

    // Parent group for Earth + atmosphere + flights + trails
    const globeGroup = new THREE.Group()
    scene.add(globeGroup)
    globeGroupRef.current = globeGroup

    // Build high-resolution 50m Natural Earth geographic texture & vector overlays
    const { texture: geoTexture } = buildGeographicTexture(4096, 2048)

    // Earth — Geographic Map + Country Shader supporting Grid, Solar, and Night modes
    const earthGeometry = new THREE.SphereGeometry(GLOBE_RADIUS, 96, 96)
    const earthMaterial = new THREE.ShaderMaterial({
      uniforms: {
        sunDirection: { value: SUN_DIR.clone() },
        uRenderMode:  { value: 0.0 },
        uTime:        { value: 0.0 },
        uGeoMap:      { value: geoTexture },
        uShowBorders: { value: showBordersRef.current ? 1.0 : 0.0 },
        uShowGrid:    { value: showGeoGridRef.current ? 1.0 : 0.0 },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vViewDir;
        void main() {
          vUv = uv;
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vViewDir = normalize(cameraPosition - worldPos.xyz);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform vec3 sunDirection;
        uniform float uRenderMode;
        uniform float uTime;
        uniform sampler2D uGeoMap;
        uniform float uShowBorders;
        uniform float uShowGrid;
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vViewDir;

        void main() {
          // Geographic texture: R = land mask, G = coastline/border edge, B = per-country tone
          vec3 geo = texture2D(uGeoMap, vUv).rgb;
          float landMask   = geo.r;
          float borderEdge = geo.g;
          float countryTone = geo.b;

          // Refined dual-grid graticule (15° major / 5° minor)
          vec2 gridLines1 = abs(fract(vUv * vec2(24.0, 12.0) - 0.5) - 0.5) / fwidth(vUv * vec2(24.0, 12.0));
          vec2 gridLines2 = abs(fract(vUv * vec2(72.0, 36.0) - 0.5) - 0.5) / fwidth(vUv * vec2(72.0, 36.0));
          float grid1 = (1.0 - min(min(gridLines1.x, gridLines1.y), 1.0)) * uShowGrid;
          float grid2 = (1.0 - min(min(gridLines2.x, gridLines2.y), 1.0)) * uShowGrid;

          // Subtle animated scanline
          float scanline = sin(vUv.y * 100.0 + uTime * 1.5) * 0.5 + 0.5;
          scanline = pow(scanline, 15.0) * 0.08;

          // Fresnel atmospheric edge glow
          float dotNV = dot(vWorldNormal, vViewDir);
          float fresnel = pow(1.0 - max(0.0, dotNV), 3.0);
          vec3 rimGlow = vec3(0.32, 0.92, 0.98) * fresnel * 0.55;

          // Lighting
          float sunDot = dot(vWorldNormal, sunDirection);
          float dayFactor = smoothstep(-0.2, 0.35, sunDot);
          vec3 reflection = reflect(-sunDirection, vWorldNormal);
          float spec = pow(max(dot(reflection, vViewDir), 0.0), 40.0) * 0.35 * (1.0 - landMask);

          vec3 finalCol;
          if (uRenderMode > 1.5) {
            // High-Contrast Tactical Mode
            vec3 oceanCol = vec3(0.006, 0.012, 0.030);
            vec3 landCol  = vec3(0.065, 0.175, 0.235) + vec3(0.035, 0.085, 0.105) * countryTone;
            vec3 surfCol  = mix(oceanCol, landCol, landMask);
            vec3 edgeCol  = vec3(0.35, 1.0, 0.88) * borderEdge * mix(0.45, 0.85, uShowBorders);
            vec3 gridCol  = vec3(0.28, 0.88, 0.85) * grid1 * 0.30 + vec3(0.2, 0.7, 0.95) * grid2 * 0.12;
            finalCol = surfCol + edgeCol + gridCol + rimGlow * 1.35 + scanline;
          } else if (uRenderMode > 0.5) {
            // Solar Day/Night Mode
            vec3 dayOcean = vec3(0.028, 0.145, 0.34) + vec3(spec);
            vec3 dayLand  = mix(vec3(0.075, 0.245, 0.215), vec3(0.165, 0.345, 0.275), countryTone);
            vec3 daySurf  = mix(dayOcean, dayLand, landMask);
            vec3 dayEdge  = vec3(0.42, 0.95, 0.82) * borderEdge * mix(0.25, 0.45, uShowBorders);

            vec3 nightOcean = vec3(0.006, 0.012, 0.032);
            vec3 nightLand  = vec3(0.020, 0.044, 0.078) + vec3(0.010, 0.022, 0.034) * countryTone;
            vec3 nightSurf  = mix(nightOcean, nightLand, landMask);
            vec3 nightEdge  = vec3(0.20, 0.82, 0.85) * borderEdge * mix(0.25, 0.55, uShowBorders);

            // Subtle atmospheric twilight band along the solar terminator
            float twilight = exp(-pow(sunDot * 7.5, 2.0)) * 0.22;
            vec3 twilightGlow = vec3(0.95, 0.48, 0.22) * twilight;

            vec3 gridCol = vec3(0.3, 0.85, 0.95) * grid1 * 0.20 + vec3(0.2, 0.7, 0.9) * grid2 * 0.08;
            finalCol = mix(nightSurf + nightEdge, daySurf + dayEdge, dayFactor) + twilightGlow + gridCol + rimGlow * 0.85;
          } else {
            // Default Cyber Grid Mode — unmistakable landmasses & countries
            vec3 oceanCol = mix(
              vec3(0.010, 0.024, 0.068),
              vec3(0.018, 0.045, 0.105),
              smoothstep(0.0, 1.0, vUv.y)
            );
            vec3 landCol = mix(
              vec3(0.048, 0.135, 0.205),
              vec3(0.088, 0.205, 0.265),
              countryTone
            );
            vec3 surfCol = mix(oceanCol, landCol, landMask);
            vec3 edgeCol = vec3(0.34, 0.96, 0.86) * borderEdge * mix(0.32, 0.58, uShowBorders);
            vec3 gridCol = vec3(0.30, 0.90, 0.85) * grid1 * 0.24 + vec3(0.25, 0.75, 0.95) * grid2 * 0.10;
            finalCol = (surfCol + edgeCol + gridCol + rimGlow + scanline) * (dayFactor * 0.30 + 0.78);
          }

          gl_FragColor = vec4(finalCol, 1.0);
        }
      `,
    })
    const earthMesh = new THREE.Mesh(earthGeometry, earthMaterial)
    globeGroup.add(earthMesh)
    earthMatRef.current = earthMaterial
    earthMeshRef.current = earthMesh

    const measureGroup = new THREE.Group()
    globeGroup.add(measureGroup)
    measureGroupRef.current = measureGroup

    const trajectoryGroup = new THREE.Group()
    globeGroup.add(trajectoryGroup)
    trajectoryGroupRef.current = trajectoryGroup


    // Atmospheric Glow Shell - Balanced and polished
    const atmoGeometry = new THREE.SphereGeometry(GLOBE_RADIUS * 1.04, 64, 64)
    const atmoMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uAtmoColor: { value: new THREE.Color(0.35, 0.95, 0.86) },
        uTime: { value: 0.0 },
      },
      vertexShader: `
        varying vec3 vNormal;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uAtmoColor;
        uniform float uTime;
        varying vec3 vNormal;
        
        void main() {
          float intensity = pow(0.65 - dot(vNormal, vec3(0, 0, 1.0)), 2.5);
          
          // Gentle shimmer
          float shimmer = sin(uTime * 0.5) * 0.15 + 0.85;
          
          gl_FragColor = vec4(uAtmoColor, 1.0) * intensity * shimmer * 0.7;
        }
      `,
    })
    globeGroup.add(new THREE.Mesh(atmoGeometry, atmoMaterial))
    atmoMatRef.current = atmoMaterial

    // 1. Crisp 50m Natural Earth Coastlines
    const coastlineGeometry = buildCoastlineGeometry(GLOBE_RADIUS * 1.0032)
    const coastlineMaterial = new THREE.LineBasicMaterial({
      color: 0x58ffdb,
      transparent: true,
      opacity: 0.82,
      toneMapped: false,
    })
    const coastlineLines = new THREE.LineSegments(coastlineGeometry, coastlineMaterial)
    globeGroup.add(coastlineLines)

    // 2. 50m International Country Borders
    const bordersGeometry = buildCountryBordersGeometry(GLOBE_RADIUS * 1.0028)
    const bordersMaterial = new THREE.LineBasicMaterial({
      color: 0x70e8ff,
      transparent: true,
      opacity: 0.58,
      toneMapped: false,
    })
    const bordersLines = new THREE.LineSegments(bordersGeometry, bordersMaterial)
    bordersLines.visible = showBordersRef.current
    globeGroup.add(bordersLines)
    bordersLinesRef.current = bordersLines

    // 3. Geographic Reference Lines (Equator, Prime Meridian, Tropics, Polar Circles)
    const { primary: geoPrimaryGeo, secondary: geoSecondaryGeo } = buildGeographicLinesGeometry(GLOBE_RADIUS * 1.0022)
    const geoPrimaryMat = new THREE.LineBasicMaterial({
      color: 0x00f3ff,
      transparent: true,
      opacity: 0.30,
      toneMapped: false,
    })
    const geoPrimaryLines = new THREE.LineSegments(geoPrimaryGeo, geoPrimaryMat)
    geoPrimaryLines.visible = showGeoGridRef.current
    globeGroup.add(geoPrimaryLines)
    geoLinesPrimaryRef.current = geoPrimaryLines

    const geoSecondaryMat = new THREE.LineBasicMaterial({
      color: 0x58ffdb,
      transparent: true,
      opacity: 0.17,
      toneMapped: false,
    })
    const geoSecondaryLines = new THREE.LineSegments(geoSecondaryGeo, geoSecondaryMat)
    geoSecondaryLines.visible = showGeoGridRef.current
    globeGroup.add(geoSecondaryLines)
    geoLinesSecondRef.current = geoSecondaryLines

    // 4. Hovered & Selected Country Border Highlights
    const hoverHighlightGeo = new THREE.BufferGeometry()
    hoverHighlightGeo.setAttribute('position', new THREE.Float32BufferAttribute([], 3))
    const hoverHighlightMat = new THREE.LineBasicMaterial({
      color: 0x00f3ff,
      transparent: true,
      opacity: 0.85,
      toneMapped: false,
    })
    const hoverHighlightLines = new THREE.LineSegments(hoverHighlightGeo, hoverHighlightMat)
    hoverHighlightLines.visible = false
    globeGroup.add(hoverHighlightLines)
    hoverHighlightRef.current = hoverHighlightLines

    const selectHighlightGeo = new THREE.BufferGeometry()
    selectHighlightGeo.setAttribute('position', new THREE.Float32BufferAttribute([], 3))
    const selectHighlightMat = new THREE.LineBasicMaterial({
      color: 0xffd93d,
      transparent: true,
      opacity: 0.95,
      toneMapped: false,
    })
    const selectHighlightLines = new THREE.LineSegments(selectHighlightGeo, selectHighlightMat)
    selectHighlightLines.visible = false
    globeGroup.add(selectHighlightLines)
    selectHighlightRef.current = selectHighlightLines

    // Background Starfield
    const starCount = 3500
    const starPositions = new Float32Array(starCount * 3)
    const starColors    = new Float32Array(starCount * 3)
    for (let i = 0; i < starCount; i++) {
      const r     = 180 + Math.random() * 220
      const theta = Math.random() * Math.PI * 2
      const phi   = Math.acos(2 * Math.random() - 1)
      starPositions[i * 3]     = r * Math.sin(phi) * Math.cos(theta)
      starPositions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta)
      starPositions[i * 3 + 2] = r * Math.cos(phi)

      const h = 0.52 + (Math.random() - 0.5) * 0.2
      const c = new THREE.Color().setHSL(h, 0.8, 0.7)
      starColors[i * 3]     = c.r
      starColors[i * 3 + 1] = c.g
      starColors[i * 3 + 2] = c.b
    }

    const starGeometry = new THREE.BufferGeometry()
    starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3))
    starGeometry.setAttribute('color',    new THREE.BufferAttribute(starColors, 3))

    const starMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite:  false,
      blending:    THREE.AdditiveBlending,
      vertexShader: `
        attribute vec3 color;
        varying vec3 vColor;
        void main() {
          vColor = color;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = (1.5 + sin(position.x * 0.05)) * (250.0 / -mvPosition.z);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        void main() {
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5) discard;
          float alpha = smoothstep(0.5, 0.0, d);
          gl_FragColor = vec4(vColor * alpha * 0.8, alpha);
        }
      `,
    })
    scene.add(new THREE.Points(starGeometry, starMaterial))

    // Aircraft InstancedMesh
    const paperPlaneGeometry = createPaperAirplaneGeometry()
    const planeMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      toneMapped: false,
    })
    const instancedMesh = new THREE.InstancedMesh(paperPlaneGeometry, planeMaterial, MAX_INSTANCES)
    instancedMesh.count = 0
    instancedMesh.frustumCulled = false
    globeGroup.add(instancedMesh)
    instancedMeshRef.current = instancedMesh

    // Flight Trails
    const TRAIL_VERTS  = MAX_INSTANCES * 2
    const trailPosArr  = new Float32Array(TRAIL_VERTS * 3)
    const trailColArr  = new Float32Array(TRAIL_VERTS * 3)
    const trailAlpArr  = new Float32Array(TRAIL_VERTS)

    const trailPosAttr = new THREE.BufferAttribute(trailPosArr, 3)
    const trailColAttr = new THREE.BufferAttribute(trailColArr, 3)
    const trailAlpAttr = new THREE.BufferAttribute(trailAlpArr, 1)
    trailPosAttr.setUsage(THREE.DynamicDrawUsage)
    trailColAttr.setUsage(THREE.DynamicDrawUsage)
    trailAlpAttr.setUsage(THREE.DynamicDrawUsage)

    const trailGeometry = new THREE.BufferGeometry()
    trailGeometry.setAttribute('position', trailPosAttr)
    trailGeometry.setAttribute('aColor',   trailColAttr)
    trailGeometry.setAttribute('aAlpha',   trailAlpAttr)
    trailGeometry.setDrawRange(0, 0)

    const trailMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite:  false,
      blending:    THREE.AdditiveBlending,
      toneMapped:  false,
      uniforms: { uTime: { value: 0 } },
      vertexShader: `
        attribute vec3  aColor;
        attribute float aAlpha;
        varying   vec3  vColor;
        varying   float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec3  vColor;
        varying float vAlpha;
        void main() {
          float pulse = 0.78 + 0.22 * sin(uTime * 2.8 - vAlpha * 6.28);
          float a = vAlpha * pulse;
          if (a < 0.005) discard;
          gl_FragColor = vec4(vColor * a * 0.42, a * 0.75);
        }
      `,
    })

    const trailLines = new THREE.LineSegments(trailGeometry, trailMaterial)
    trailLines.frustumCulled = false
    trailLines.renderOrder   = 1
    globeGroup.add(trailLines)
    trailGeoRef.current = trailGeometry
    trailMatRef.current = trailMaterial

    // 3D Great-Circle Arcs
    const arcsGeometry = create3DArcLines(GLOBE_RADIUS)
    const arcsMaterial = new THREE.LineBasicMaterial({
      color: 0x00e5ff,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    })
    const arcsMesh = new THREE.LineSegments(arcsGeometry, arcsMaterial)
    globeGroup.add(arcsMesh)
    arcsMeshRef.current = arcsMesh

    // Satellites InstancedMesh
    const satGeometry = new THREE.OctahedronGeometry(0.014)
    const satMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    })
    const satellitesMesh = new THREE.InstancedMesh(satGeometry, satMaterial, 300)
    satellitesMesh.count = 0
    globeGroup.add(satellitesMesh)
    satellitesMeshRef.current = satellitesMesh

    // Earthquakes InstancedMesh
    const eqGeometry = new THREE.TetrahedronGeometry(0.018, 0)
    const eqMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      uniforms: { uTime: { value: 0 } },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vPosition;
        void main() {
          vNormal = normalize(mat3(modelMatrix * instanceMatrix) * normal);
          vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vPosition = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec3 vNormal;
        varying vec3 vPosition;
        void main() {
          vec3 neonYellow = vec3(1.0, 0.9, 0.0) * 2.8;
          float pulse = 0.85 + 0.15 * sin(uTime * 4.0 + vPosition.x * 10.0);
          gl_FragColor = vec4(neonYellow * pulse, 0.95);
        }
      `,
    })
    const earthquakesMesh = new THREE.InstancedMesh(eqGeometry, eqMaterial, 500)
    earthquakesMesh.count = 0
    globeGroup.add(earthquakesMesh)
    earthquakesMeshRef.current = earthquakesMesh

    // Tectonic Plates Boundary Network
    const tectonicGeo = createTectonicLines(GLOBE_RADIUS)
    const tectonicMat = new THREE.LineBasicMaterial({
      color: 0xff3b30,
      transparent: true,
      opacity: 0.38,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    })
    const tectonicLinesMesh = new THREE.LineSegments(tectonicGeo, tectonicMat)
    globeGroup.add(tectonicLinesMesh)
    tectonicMeshRef.current = tectonicLinesMesh

    // Dynamic Expanding Seismic Shockwave Rings
    const waveRingGeo = new THREE.RingGeometry(0.012, 0.024, 32)
    const waveMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 } },
      vertexShader: `
        uniform float uTime;
        varying float vAlpha;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          float cycle = fract(uTime * 0.45);
          float expand = 1.0 + cycle * 3.8;
          vec4 scaledPos = vec4(position.x * expand, position.y * expand, position.z, 1.0);
          vec4 worldPos = modelMatrix * instanceMatrix * scaledPos;
          vAlpha = (1.0 - cycle) * (1.0 - cycle);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        void main() {
          if (vAlpha < 0.02) discard;
          vec3 amberGlow = vec3(1.0, 0.55, 0.0) * 2.8;
          gl_FragColor = vec4(amberGlow, vAlpha * 0.85);
        }
      `,
    })
    const seismicWavesMesh = new THREE.InstancedMesh(waveRingGeo, waveMaterial, 100)
    seismicWavesMesh.count = 0
    globeGroup.add(seismicWavesMesh)
    seismicWavesMeshRef.current = seismicWavesMesh

    updateMarkers()

    // 3D Holographic Selection Ring
    const ringGeometry = new THREE.TorusGeometry(0.048, 0.007, 8, 48)
    const ringMaterial = new THREE.MeshBasicMaterial({ color: 0x00e5ff, toneMapped: false })
    const selectionRing = new THREE.Mesh(ringGeometry, ringMaterial)
    selectionRing.visible = false
    globeGroup.add(selectionRing)
    selectionRingRef.current = selectionRing

    // Bloom / post-processing - Crisp glow without blowing out dense flight corridors
    const composer = new EffectComposer(renderer)
    composer.addPass(new RenderPass(scene, camera))
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.38,  // strength
      0.42,  // radius
      0.85   // threshold
    )
    composer.addPass(bloomPass)
    composer.addPass(new OutputPass())

    // Universal Raycasting target selection for Flights, Satellites, Earthquakes, and Countries
    const raycaster = new THREE.Raycaster()
    const mouse = new THREE.Vector2()
    const _hoverInvMat = new THREE.Matrix4()
    const _hoverLocal = new THREE.Vector3()
    let lastHoverCheck = 0

    function getGlobeLatLonFromHit(hitPoint) {
      _hoverLocal.copy(hitPoint)
      if (globeGroupRef.current) {
        _hoverInvMat.copy(globeGroupRef.current.matrixWorld).invert()
        _hoverLocal.applyMatrix4(_hoverInvMat)
      }
      return vector3ToLatLong(_hoverLocal, GLOBE_RADIUS)
    }

    function updateHoverHighlight(country) {
      const hoverLines = hoverHighlightRef.current
      const prevId = hoveredCountryRef.current?.id ?? null
      const nextId = country?.id ?? null
      if (prevId === nextId) return

      hoveredCountryRef.current = country || null
      if (!hoverLines) return

      const selId = selectedTargetRef.current?.type === 'country' ? selectedTargetRef.current.id : null
      if (country && country.id !== selId) {
        const nextGeo = buildCountryHighlightGeometry(country, GLOBE_RADIUS * 1.0048)
        if (hoverLines.geometry) hoverLines.geometry.dispose()
        hoverLines.geometry = nextGeo
        hoverLines.visible = true
      } else {
        hoverLines.visible = false
      }
    }

    function handlePointerMove(event) {
      if (event.buttons !== 0) return
      const now = performance.now()
      if (now - lastHoverCheck < 32) return
      lastHoverCheck = now

      const rect = renderer.domElement.getBoundingClientRect()
      mouse.x =  ((event.clientX - rect.left) / rect.width)  * 2 - 1
      mouse.y = -((event.clientY - rect.top)  / rect.height) * 2 + 1
      raycaster.setFromCamera(mouse, camera)

      if (!earthMeshRef.current) return
      const hits = raycaster.intersectObject(earthMeshRef.current, false)
      if (hits.length > 0) {
        const { lat, lon } = getGlobeLatLonFromHit(hits[0].point)
        const country = findCountryAt(lat, lon)
        updateHoverHighlight(country)
        if (onHoverGeoRef.current) {
          onHoverGeoRef.current({
            lat,
            lon,
            country: country ? { id: country.id, name: country.name } : null,
          })
        }
      } else {
        updateHoverHighlight(null)
        if (onHoverGeoRef.current) onHoverGeoRef.current(null)
      }
    }

    function handlePointerLeave() {
      updateHoverHighlight(null)
      if (onHoverGeoRef.current) onHoverGeoRef.current(null)
    }

    function handleClick(event) {
      const rect = renderer.domElement.getBoundingClientRect()
      mouse.x =  ((event.clientX - rect.left) / rect.width)  * 2 - 1
      mouse.y = -((event.clientY - rect.top)  / rect.height) * 2 + 1
      raycaster.setFromCamera(mouse, camera)

      if (measureModeRef.current) {
        const checkObjects = []
        if (earthMeshRef.current) checkObjects.push(earthMeshRef.current)
        if (instancedMesh.count > 0) checkObjects.push(instancedMesh)
        if (satellitesMesh.count > 0) checkObjects.push(satellitesMesh)
        if (earthquakesMesh.count > 0) checkObjects.push(earthquakesMesh)

        const hits = raycaster.intersectObjects(checkObjects, false)
        if (hits.length > 0) {
          const hit = hits[0]
          let lat = null
          let lon = null

          if (hit.object === instancedMesh) {
            const f = visibleFlightsRef.current[hit.instanceId]
            if (f) { lat = f.latitude; lon = f.longitude }
          } else if (hit.object === satellitesMesh) {
            const s = visibleSatellitesRef.current[hit.instanceId]
            if (s) { lat = s.latitude; lon = s.longitude }
          } else if (hit.object === earthquakesMesh) {
            const eq = visibleEarthquakesRef.current[hit.instanceId]
            if (eq) { lat = eq.latitude; lon = eq.longitude }
          } else {
            const geoPt = getGlobeLatLonFromHit(hit.point)
            lat = geoPt.lat
            lon = geoPt.lon
          }

          if (lat != null && lon != null && onAddMeasurePointRef.current) {
            onAddMeasurePointRef.current({ lat, lon })
          }
        }
        return
      }

      const checkObjects = []
      if (instancedMesh.count > 0) checkObjects.push(instancedMesh)
      if (satellitesMesh.count > 0) checkObjects.push(satellitesMesh)
      if (earthquakesMesh.count > 0) checkObjects.push(earthquakesMesh)

      const hits = raycaster.intersectObjects(checkObjects, false)
      if (hits.length > 0) {
        const hit = hits[0]
        const obj = hit.object
        const idx = hit.instanceId

        let target = null
        if (obj === instancedMesh) {
          const f = visibleFlightsRef.current[idx]
          if (f) target = { ...f, type: 'flight' }
        } else if (obj === satellitesMesh) {
          const s = visibleSatellitesRef.current[idx]
          if (s) target = { ...s, type: 'satellite' }
        } else if (obj === earthquakesMesh) {
          const eq = visibleEarthquakesRef.current[idx]
          if (eq) target = { ...eq, type: 'earthquake' }
        }

        if (target) {
          playTargetLockSound()
          positionSelectionRingForTarget(target)
          if (onSelectTarget) onSelectTarget(target)
          return
        }
      }

      // Fallback: raycast Earth surface to select clicked Country
      if (earthMeshRef.current) {
        const earthHits = raycaster.intersectObject(earthMeshRef.current, false)
        if (earthHits.length > 0) {
          const { lat, lon } = getGlobeLatLonFromHit(earthHits[0].point)
          const country = findCountryAt(lat, lon)
          if (country) {
            playTargetLockSound()
            if (selectionRingRef.current) selectionRingRef.current.visible = false
            if (onSelectTarget) {
              onSelectTarget({
                type: 'country',
                id: country.id,
                name: country.name,
                latitude: country.centroid.lat,
                longitude: country.centroid.lon,
                clickLat: lat,
                clickLon: lon,
                bbox: country.bbox,
                mainlandBbox: country.mainlandBbox,
                totalArea: country.totalArea,
              })
            }
            return
          }
        }
      }

      if (selectionRingRef.current) selectionRingRef.current.visible = false
      if (onSelectTarget) onSelectTarget(null)
    }
    // Differentiate touch drag vs tap to prevent accidental triggers during orbit/pinch gestures
    let pointerStart = { x: 0, y: 0, time: 0 }
    function handlePointerDown(event) {
      pointerStart = { x: event.clientX, y: event.clientY, time: performance.now() }
    }
    function handlePointerUp(event) {
      const dx = event.clientX - pointerStart.x
      const dy = event.clientY - pointerStart.y
      const dist = Math.hypot(dx, dy)
      const duration = performance.now() - pointerStart.time
      // If moved more than 9px or held longer than 550ms, it was an orbit/pan drag or long-press
      if (dist > 9 || duration > 550) return
      handleClick(event)
    }

    renderer.domElement.addEventListener('pointerdown', handlePointerDown)
    renderer.domElement.addEventListener('pointerup', handlePointerUp)
    renderer.domElement.addEventListener('pointermove', handlePointerMove)
    renderer.domElement.addEventListener('pointerleave', handlePointerLeave)

    // Precompute 3D label anchors for countries and geographic reference lines
    const { countries: countryList } = getCountryDataset()
    const countryLabelAnchors = countryList.map((c, idx) => ({
      id: c.id,
      name: c.name.toUpperCase(),
      rank: idx,
      totalArea: c.totalArea,
      localPos: latLongToVector3(c.centroid.lat, c.centroid.lon, GLOBE_RADIUS * 1.006),
    }))
    const geoRefAnchors = getGeographicReferenceLabels().map((g) => ({
      text: g.text,
      localPos: latLongToVector3(g.lat, g.lon, GLOBE_RADIUS * 1.005),
    }))

    const labelCanvas = labelCanvasRef.current
    const labelCtx = labelCanvas ? labelCanvas.getContext('2d') : null
    let viewportW = width
    let viewportH = height
    const syncLabelCanvasSize = (w, h) => {
      viewportW = w
      viewportH = h
      if (!labelCanvas || !labelCtx) return
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      labelCanvas.width = Math.max(1, Math.floor(w * dpr))
      labelCanvas.height = Math.max(1, Math.floor(h * dpr))
      labelCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    syncLabelCanvasSize(width, height)

    const _lblWorldPos = new THREE.Vector3()
    const _lblNorm     = new THREE.Vector3()
    const _lblToCam    = new THREE.Vector3()
    const _lblProj     = new THREE.Vector3()
    const placedBoxes  = []

    function renderGeoLabels() {
      if (!labelCtx) return
      labelCtx.clearRect(0, 0, viewportW, viewportH)

      const showCountries = showLabelsRef.current
      const showRefLines  = showGeoGridRef.current
      if (!showCountries && !showRefLines) return

      const camDist = camera.position.length()
      const maxCountries =
        camDist > 5.4 ? 48 :
        camDist > 4.2 ? 95 :
        camDist > 3.2 ? 165 : countryLabelAnchors.length

      placedBoxes.length = 0

      const tryPlaceLabel = (text, localPos, font, color, strokeColor, minDot, padX, padY, isPriority = false) => {
        _lblWorldPos.copy(localPos).applyMatrix4(globeGroup.matrixWorld)
        _lblNorm.copy(_lblWorldPos).normalize()
        _lblToCam.subVectors(camera.position, _lblWorldPos).normalize()
        const dot = _lblNorm.dot(_lblToCam)
        if (dot < minDot) return

        _lblProj.copy(_lblWorldPos).project(camera)
        if (_lblProj.z > 1) return

        const sx = (_lblProj.x * 0.5 + 0.5) * viewportW
        const sy = (-_lblProj.y * 0.5 + 0.5) * viewportH
        if (sx < -60 || sx > viewportW + 60 || sy < -20 || sy > viewportH + 20) return

        labelCtx.font = font
        const textW = labelCtx.measureText(text).width
        const halfW = textW * 0.5 + padX
        const halfH = 6 + padY
        const x1 = sx - halfW
        const y1 = sy - halfH
        const x2 = sx + halfW
        const y2 = sy + halfH

        if (!isPriority) {
          for (let i = 0; i < placedBoxes.length; i++) {
            const b = placedBoxes[i]
            if (x1 < b.x2 && x2 > b.x1 && y1 < b.y2 && y2 > b.y1) return
          }
        }
        placedBoxes.push({ x1, y1, x2, y2 })

        const horizonAlpha = Math.min(1, Math.max(0, (dot - minDot) / 0.28))
        labelCtx.save()
        labelCtx.globalAlpha = horizonAlpha
        labelCtx.textAlign = 'center'
        labelCtx.textBaseline = 'middle'
        labelCtx.lineJoin = 'round'
        labelCtx.lineWidth = 3
        labelCtx.strokeStyle = strokeColor
        labelCtx.strokeText(text, sx, sy)
        labelCtx.fillStyle = color
        labelCtx.fillText(text, sx, sy)
        labelCtx.restore()
      }

      if (showCountries) {
        const selectedId = selectedTargetRef.current?.type === 'country' ? selectedTargetRef.current.id : null
        const hoveredId  = hoveredCountryRef.current?.id ?? null

        // Render active (selected/hovered) country label first with priority
        for (let i = 0; i < countryLabelAnchors.length; i++) {
          const item = countryLabelAnchors[i]
          if (item.id === selectedId) {
            tryPlaceLabel(
              item.name,
              item.localPos,
              '700 11px "JetBrains Mono", monospace',
              '#ffd93d',
              'rgba(4, 10, 22, 0.95)',
              0.12,
              8,
              5,
              true
            )
          } else if (item.id === hoveredId) {
            tryPlaceLabel(
              item.name,
              item.localPos,
              '700 11px "JetBrains Mono", monospace',
              '#00f3ff',
              'rgba(4, 10, 22, 0.95)',
              0.12,
              8,
              5,
              true
            )
          }
        }

        const limit = Math.min(maxCountries, countryLabelAnchors.length)
        for (let i = 0; i < limit; i++) {
          const item = countryLabelAnchors[i]
          if (item.id === selectedId || item.id === hoveredId) continue
          const isMajor = i < 24
          const font = isMajor
            ? '600 10px "DM Sans", sans-serif'
            : '500 9px "JetBrains Mono", monospace'
          const color = isMajor ? 'rgba(226, 248, 255, 0.92)' : 'rgba(165, 232, 242, 0.80)'
          tryPlaceLabel(
            item.name,
            item.localPos,
            font,
            color,
            'rgba(4, 10, 22, 0.88)',
            0.22,
            7,
            5,
            false
          )
        }
      }

      if (showRefLines) {
        for (let i = 0; i < geoRefAnchors.length; i++) {
          const g = geoRefAnchors[i]
          tryPlaceLabel(
            g.text,
            g.localPos,
            '600 8.5px "JetBrains Mono", monospace',
            'rgba(88, 255, 219, 0.62)',
            'rgba(4, 10, 22, 0.85)',
            0.36,
            10,
            4,
            false
          )
        }
      }
    }

    // Resize
    function handleResize() {
      const w = container.clientWidth
      const h = container.clientHeight
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
      composer.setSize(w, h)
      syncLabelCanvasSize(w, h)
    }
    window.addEventListener('resize', handleResize)

    // Reset-view tween
    let resetState = null
    function triggerReset() {
      const w = container.clientWidth
      const h = container.clientHeight
      const targetZ = w < h ? Math.max(6.5, (h / w) * 4.4) : 6
      resetState = {
        fromPos:    camera.position.clone(),
        toPos:      new THREE.Vector3(0, 0, targetZ),
        fromTarget: controls.target.clone(),
        startTime:  performance.now() / 1000,
      }
      controls.enabled = false
    }
    if (onResetReady) onResetReady(triggerReset)
    if (onFlyToTargetReady) onFlyToTargetReady(flyToTarget)
    if (onFlyToLocationReady) onFlyToLocationReady(flyToLocation)

    function flyToPreset(preset) {
      const w = container.clientWidth
      const h = container.clientHeight
      const dMult = w < h ? Math.max(1.3, (h / w) * 0.72) : 1
      let targetCam = new THREE.Vector3(0, 0, 6 * dMult)
      if (preset === 'orbit') targetCam = new THREE.Vector3(3.2 * dMult, 2.2 * dMult, 4.4 * dMult)
      else if (preset === 'northPole') targetCam = new THREE.Vector3(0.001, 5.8 * dMult, 0.001)
      else if (preset === 'southPole') targetCam = new THREE.Vector3(0.001, -5.8 * dMult, 0.001)
      else if (preset === 'equator') targetCam = new THREE.Vector3(5.6 * dMult, 0.2, 0.001)

      flyToStateRef.current = {
        fromPos: camera.position.clone(),
        toPos: targetCam,
        fromTarget: controls.target.clone(),
        toTarget: _origin.clone(),
        startTime: performance.now() / 1000,
        duration: 1.25,
      }
      controls.enabled = false
    }
    if (onFlyToPresetReady) onFlyToPresetReady(flyToPreset)


    // WebGL context loss / restoration resilience
    let contextLost = false
    function handleContextLost(e) {
      e.preventDefault()
      contextLost = true
      cancelAnimationFrame(animationFrameId)
    }
    function handleContextRestored() {
      contextLost = false
      geoTexture.needsUpdate = true
      animate()
    }
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost)
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored)

    // Animation loop
    let animationFrameId
    function animate() {
      if (contextLost) return
      animationFrameId = requestAnimationFrame(animate)

      // Cinematic Mode or Normal Rotation
      const rotSpeed = cinematicModeRef.current ? 0.0024 : 0.0006
      globeGroup.rotation.y += rotSpeed

      const nowSec = performance.now() / 1000
      
      // Render mode shader uniform update
      if (earthMatRef.current) {
        const modeVal = renderModeRef.current === 'night' ? 2.0 : renderModeRef.current === 'solar' ? 1.0 : 0.0
        earthMatRef.current.uniforms.uRenderMode.value = modeVal
        earthMatRef.current.uniforms.uTime.value = nowSec
        if (renderModeRef.current === 'solar') {
          earthMatRef.current.uniforms.sunDirection.value.copy(getSolarDirection())
        } else {
          earthMatRef.current.uniforms.sunDirection.value.copy(SUN_DIR)
        }
      }

      // Update atmosphere animation
      if (atmoMatRef.current && atmoMatRef.current.uniforms.uTime) {
        atmoMatRef.current.uniforms.uTime.value = nowSec
      }
      trailMaterial.uniforms.uTime.value = nowSec
      eqMaterial.uniforms.uTime.value    = nowSec
      waveMaterial.uniforms.uTime.value  = nowSec

      if (selectionRing.visible) {
        const pulse = 1 + Math.sin(performance.now() * 0.004) * 0.08
        selectionRing.scale.setScalar(pulse)
      }

      // Fly-To or Reset Camera Tweens
      if (flyToStateRef.current) {
        const st = flyToStateRef.current
        const elapsed = performance.now() / 1000 - st.startTime
        const t = Math.min(elapsed / st.duration, 1)
        const ease = t * t * (3 - 2 * t)
        camera.position.lerpVectors(st.fromPos, st.toPos, ease)
        controls.target.lerpVectors(st.fromTarget, st.toTarget, ease)
        controls.update()
        if (t >= 1) {
          controls.enabled = true
          flyToStateRef.current = null
        }
      } else if (resetState) {
        const elapsed = performance.now() / 1000 - resetState.startTime
        const t    = Math.min(elapsed / RESET_DURATION, 1)
        const ease = t * t * (3 - 2 * t)
        const targetPos = resetState.toPos || CAMERA_DEFAULT
        camera.position.lerpVectors(resetState.fromPos, targetPos, ease)
        controls.target.lerpVectors(resetState.fromTarget, _origin, ease)
        controls.update()
        if (t >= 1) { controls.enabled = true; resetState = null }
      } else {
        controls.update()
      }

      globeGroup.updateMatrixWorld()
      composer.render()
      renderGeoLabels()
    }
    animate()

    // Cleanup
    return () => {
      cancelAnimationFrame(animationFrameId)
      window.removeEventListener('resize', handleResize)
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown)
      renderer.domElement.removeEventListener('pointerup', handlePointerUp)
      renderer.domElement.removeEventListener('pointermove', handlePointerMove)
      renderer.domElement.removeEventListener('pointerleave', handlePointerLeave)
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost)
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored)
      controls.dispose()
      composer.dispose()
      renderer.dispose()
      geoTexture.dispose()
      earthGeometry.dispose()
      earthMaterial.dispose()
      atmoGeometry.dispose()
      atmoMaterial.dispose()
      coastlineGeometry.dispose()
      coastlineMaterial.dispose()
      bordersGeometry.dispose()
      bordersMaterial.dispose()
      geoPrimaryGeo.dispose()
      geoPrimaryMat.dispose()
      geoSecondaryGeo.dispose()
      geoSecondaryMat.dispose()
      hoverHighlightLines.geometry?.dispose()
      hoverHighlightMat.dispose()
      selectHighlightLines.geometry?.dispose()
      selectHighlightMat.dispose()
      starGeometry.dispose()
      starMaterial.dispose()
      paperPlaneGeometry.dispose()
      planeMaterial.dispose()
      satGeometry.dispose()
      satMaterial.dispose()
      eqGeometry.dispose()
      eqMaterial.dispose()
      tectonicGeo.dispose()
      tectonicMat.dispose()
      waveRingGeo.dispose()
      waveMaterial.dispose()
      arcsGeometry.dispose()
      arcsMaterial.dispose()
      ringGeometry.dispose()
      ringMaterial.dispose()
      trailGeometry.dispose()
      trailMaterial.dispose()
      ;[measureGroup, trajectoryGroup].forEach((grp) => {
        while (grp.children.length > 0) {
          const child = grp.children[0]
          grp.remove(child)
          child.geometry?.dispose()
          child.material?.dispose()
        }
      })
      if (container.contains(renderer.domElement)) container.removeChild(renderer.domElement)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div ref={containerRef} className="globe-canvas-container">
      <canvas ref={labelCanvasRef} className="globe-label-canvas" />
    </div>
  )
}
