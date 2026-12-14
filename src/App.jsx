import { useState, useRef, useEffect, useMemo } from 'react'
import Globe from './components/Globe.jsx'
import InfoPanel from './components/InfoPanel.jsx'
import TargetFeedDrawer from './components/TargetFeedDrawer.jsx'
import IntelModal from './components/IntelModal.jsx'
import LoadingScreen from './components/LoadingScreen.jsx'
import { useFlights } from './hooks/useFlights.js'
import { useEarthquakes } from './hooks/useEarthquakes.js'
import { useSatellites } from './hooks/useSatellites.js'
import { calculateGreatCircleDistance } from './utils/coords.js'
import { getCountryDataset, formatLatLon } from './utils/geography.js'
import {
  setAudioEnabled,
  isAudioEnabled,
  playClickSound,
  playFilterSound,
  playMeasureSound,
  playIntelChime,
  toggleAmbientDrone,
  isDroneActive,
  playTransponderBlip,
  playSeismicRumble,
  playSatelliteTelemetry,
} from './utils/soundEngine.js'

const PREFS_STORAGE_KEY = 'uglobe_prefs_v1'

function loadSavedPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY)
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

export default function App() {
  const savedPrefs = useMemo(() => loadSavedPrefs(), [])
  const { flights, status: flightStatus, lastUpdated, isMockData: flightsMock } = useFlights()
  const { earthquakes, isMockData: earthquakesMock } = useEarthquakes()
  const { satellites, isMockData: satellitesMock } = useSatellites()

  const [isInitialLoading, setIsInitialLoading] = useState(true)

  const [selectedTarget, setSelectedTarget] = useState(null)
  const [filterQuery, setFilterQuery] = useState('')
  const [activeLayer, setActiveLayer] = useState('all') // 'all' | 'flights' | 'satellites' | 'earthquakes'

  // Control States (initialized from saved user preferences)
  const [minAltitude, setMinAltitude] = useState(0)
  const [maxAltitude, setMaxAltitude] = useState(15000)
  const [minMagnitude, setMinMagnitude] = useState(0)
  const [renderMode, setRenderMode] = useState(() => savedPrefs.renderMode || 'grid') // 'grid' | 'solar' | 'night'
  const [cinematicMode, setCinematicMode] = useState(false)
  const [atmosphereTheme, setAtmosphereTheme] = useState(() => savedPrefs.atmosphereTheme || 'cyan') // 'cyan' | 'amber' | 'matrix' | 'violet'
  const [showCountryBorders, setShowCountryBorders] = useState(() => savedPrefs.showCountryBorders ?? true)
  const [showCountryLabels, setShowCountryLabels] = useState(() => savedPrefs.showCountryLabels ?? true)
  const [showGeoGrid, setShowGeoGrid] = useState(() => savedPrefs.showGeoGrid ?? true)
  const [hoverGeo, setHoverGeo] = useState(null)
  const [audioOn, setAudioOn] = useState(() => savedPrefs.audioOn ?? true)
  const [droneOn, setDroneOn] = useState(false)
  const [measureMode, setMeasureMode] = useState(false)
  const [measurePoints, setMeasurePoints] = useState([])
  const [isHudCollapsed, setIsHudCollapsed] = useState(() => {
    return typeof window !== 'undefined' && window.innerWidth <= 768
  })
  const [isFeedOpen, setIsFeedOpen] = useState(false)
  const [isIntelOpen, setIsIntelOpen] = useState(false)
  const [utcTime, setUtcTime] = useState(() => new Date().toISOString().substring(11, 19) + ' UTC')
  const [autoTourActive, setAutoTourActive] = useState(false)
  const [tourIndex, setTourIndex] = useState(0)
  const [fps, setFps] = useState(60)

  const searchInputRef = useRef(null)
  const resetCameraRef = useRef(null)
  const flyToTargetRef = useRef(null)
  const flyToLocationRef = useRef(null)
  const flyToPresetRef = useRef(null)
  const tourIndexRef = useRef(0)

  useEffect(() => {
    setAudioEnabled(audioOn)
  }, [audioOn])

  useEffect(() => {
    try {
      localStorage.setItem(
        PREFS_STORAGE_KEY,
        JSON.stringify({
          renderMode,
          atmosphereTheme,
          showCountryBorders,
          showCountryLabels,
          showGeoGrid,
          audioOn,
        })
      )
    } catch {
      // Ignore storage quota errors
    }
  }, [renderMode, atmosphereTheme, showCountryBorders, showCountryLabels, showGeoGrid, audioOn])

  useEffect(() => {
    const timer = setInterval(() => {
      setUtcTime(new Date().toISOString().substring(11, 19) + ' UTC')
    }, 1000)
    return () => clearInterval(timer)
  }, [])

  // Initial loading screen - clear once flight feed responds or after 3.5s max
  useEffect(() => {
    if (flightStatus !== 'loading') {
      const timer = setTimeout(() => setIsInitialLoading(false), 600)
      return () => clearTimeout(timer)
    }
  }, [flightStatus])

  useEffect(() => {
    const maxTimer = setTimeout(() => setIsInitialLoading(false), 3500)
    return () => clearTimeout(maxTimer)
  }, [])

  // WebGL Real-time FPS Monitor
  useEffect(() => {
    let frameCount = 0
    let lastTime = performance.now()
    let animId

    const loop = (now) => {
      frameCount++
      if (now - lastTime >= 1000) {
        setFps(Math.round((frameCount * 1000) / (now - lastTime)))
        frameCount = 0
        lastTime = now
      }
      animId = requestAnimationFrame(loop)
    }
    animId = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(animId)
  }, [])

  // Keyboard Shortcuts Listener
  useEffect(() => {
    const handleKeyDown = (e) => {
      const activeTag = document.activeElement?.tagName?.toLowerCase()
      const isInput = activeTag === 'input' || activeTag === 'textarea'

      if (e.key === 'Escape') {
        if (autoTourActive) { setAutoTourActive(false); return }
        if (isIntelOpen) { setIsIntelOpen(false); return }
        if (isFeedOpen) { setIsFeedOpen(false); return }
        if (selectedTarget) { setSelectedTarget(null); return }
        if (measureMode) { setMeasureMode(false); setMeasurePoints([]); return }
        if (isInput) { document.activeElement?.blur(); return }
      }

      if (isInput) return

      if (e.code === 'Space') {
        e.preventDefault()
        playClickSound()
        setCinematicMode(prev => !prev)
      } else if (e.key === 'r' || e.key === 'R') {
        playClickSound()
        resetCameraRef.current?.()
      } else if (e.key === 't' || e.key === 'T') {
        playClickSound()
        setAutoTourActive(prev => !prev)
      } else if (e.key === 'm' || e.key === 'M') {
        playClickSound()
        setMeasureMode(prev => !prev)
        setMeasurePoints([])
      } else if (e.key === '/' || e.key === 'f' || e.key === 'F') {
        e.preventDefault()
        searchInputRef.current?.focus()
      } else if (e.key === '1') {
        playFilterSound()
        setActiveLayer('all')
      } else if (e.key === '2') {
        playFilterSound()
        setActiveLayer('flights')
      } else if (e.key === '3') {
        playFilterSound()
        setActiveLayer('satellites')
      } else if (e.key === '4') {
        playFilterSound()
        setActiveLayer('earthquakes')
      } else if (e.key === 'b' || e.key === 'B') {
        playFilterSound()
        setShowCountryBorders(prev => !prev)
      } else if (e.key === 'l' || e.key === 'L') {
        playFilterSound()
        setShowCountryLabels(prev => !prev)
      } else if (e.key === 'g' || e.key === 'G') {
        playFilterSound()
        setShowGeoGrid(prev => !prev)
      } else if (e.key === 'h' || e.key === 'H' || e.key === '?') {
        playIntelChime()
        setIsIntelOpen(prev => !prev)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isIntelOpen, isFeedOpen, selectedTarget, measureMode, autoTourActive])

  const handleAudioToggle = () => {
    const next = !audioOn
    setAudioOn(next)
    setAudioEnabled(next)
    if (next) {
      playClickSound()
    } else if (droneOn) {
      toggleAmbientDrone()
      setDroneOn(false)
    }
  }

  const handleDroneToggle = () => {
    const next = toggleAmbientDrone()
    setDroneOn(next)
    if (!audioOn && next) {
      setAudioOn(true)
      setAudioEnabled(true)
    }
  }

  const handleToggleAutoTour = () => {
    playClickSound()
    setAutoTourActive(prev => !prev)
  }

  // Autonomous Planetary Auto-Tour Controller
  useEffect(() => {
    if (!autoTourActive) return

    const triggerNextTourStep = () => {
      const candidates = []
      if (satellites && satellites.length > 0) {
        candidates.push(satellites[tourIndexRef.current % Math.min(satellites.length, 12)])
      }
      if (flights && flights.length > 0) {
        candidates.push(flights[(tourIndexRef.current * 3) % Math.min(flights.length, 30)])
      }
      if (earthquakes && earthquakes.length > 0) {
        const significantEqs = earthquakes.filter(e => e.magnitude >= 3.5)
        if (significantEqs.length > 0) {
          candidates.push(significantEqs[tourIndexRef.current % significantEqs.length])
        }
      }

      const iconicWaypoints = [
        { lat: 35.6762, lon: 139.6503, title: 'Tokyo Metropolis', type: 'location' },
        { lat: 51.5074, lon: -0.1278, title: 'London Air Corridor', type: 'location' },
        { lat: 21.3069, lon: -157.8583, title: 'Hawaiian Pacific Trench', type: 'location' },
        { lat: -13.1631, lon: -72.5450, title: 'Andes Cordillera', type: 'location' },
        { lat: 25.2048, lon: 55.2708, title: 'Dubai Global Hub', type: 'location' },
      ]
      candidates.push(iconicWaypoints[tourIndexRef.current % iconicWaypoints.length])

      if (candidates.length === 0) return

      const chosen = candidates[tourIndexRef.current % candidates.length]
      tourIndexRef.current += 1
      setTourIndex(tourIndexRef.current)

      if (chosen.type === 'location') {
        setSelectedTarget(null)
        flyToLocationRef.current?.(chosen.lat, chosen.lon, 4.0)
      } else {
        handleSelectTarget(chosen)
        flyToTargetRef.current?.(chosen)
      }
    }

    triggerNextTourStep()
    const timer = setInterval(triggerNextTourStep, 7500)
    return () => clearInterval(timer)
  }, [autoTourActive, flights, satellites, earthquakes])

  const handleSelectTarget = (target) => {
    setSelectedTarget(target)
    if (target) {
      if (target.type === 'country') {
        playClickSound()
      } else if (target.type === 'satellite' || target.line1) {
        playSatelliteTelemetry()
      } else if (target.mag !== undefined || target.type === 'earthquake') {
        playSeismicRumble()
      } else {
        playTransponderBlip()
      }
    }
  }

  // Keep selected satellite or flight synced with live telemetry updates
  useEffect(() => {
    if (!selectedTarget || selectedTarget.type === 'country' || selectedTarget.type === 'earthquake') return
    if (selectedTarget.type === 'satellite' || selectedTarget.noradId) {
      const updated = satellites.find((s) => s.id === selectedTarget.id || s.noradId === selectedTarget.noradId)
      if (updated && (updated.latitude !== selectedTarget.latitude || updated.longitude !== selectedTarget.longitude)) {
        setSelectedTarget((prev) => (prev ? { ...prev, ...updated, type: 'satellite' } : prev))
      }
    } else if (selectedTarget.type === 'flight') {
      const updated = flights.find((f) => f.id === selectedTarget.id)
      if (updated && (updated.latitude !== selectedTarget.latitude || updated.longitude !== selectedTarget.longitude)) {
        setSelectedTarget((prev) => (prev ? { ...prev, ...updated, type: 'flight' } : prev))
      }
    }
  }, [satellites, flights, selectedTarget])

  const matchingCountries = useMemo(() => {
    const q = filterQuery.trim().toLowerCase()
    if (q.length < 2) return []
    const { countries } = getCountryDataset()
    return countries
      .filter((c) => c.name.toLowerCase().includes(q))
      .slice(0, 5)
  }, [filterQuery])

  const handleSelectCountry = (country) => {
    if (!country) return
    const countryTarget = {
      type: 'country',
      id: country.id,
      name: country.name,
      latitude: country.centroid.lat,
      longitude: country.centroid.lon,
      bbox: country.bbox,
      mainlandBbox: country.mainlandBbox,
      totalArea: country.totalArea,
    }
    handleSelectTarget(countryTarget)
    flyToTargetRef.current?.(countryTarget)
  }

  const handleFlyToTarget = (target) => {
    playClickSound()
    if (flyToTargetRef.current) {
      flyToTargetRef.current(target)
    }
  }

  const handleToggleMeasureMode = () => {
    playClickSound()
    setMeasureMode(!measureMode)
    if (measureMode) {
      setMeasurePoints([])
    }
  }

  const handleAddMeasurePoint = (point) => {
    playMeasureSound()
    if (measurePoints.length >= 2) {
      setMeasurePoints([point])
    } else {
      setMeasurePoints([...measurePoints, point])
    }
  }

  const handleClearMeasure = () => {
    playClickSound()
    setMeasurePoints([])
  }

  const handleRegionJump = (lat, lon) => {
    playClickSound()
    if (flyToLocationRef.current) {
      flyToLocationRef.current(lat, lon, 4.2)
    }
  }

  const statusLabel = {
    loading: 'Connecting…',
    live: 'Live',
    error: 'Reconnecting…',
  }[flightStatus]

  const filteredFlightCount = flights.filter(f => {
    const alt = f.altitude ?? 8000
    if (alt < minAltitude || alt > maxAltitude) return false
    if (!filterQuery.trim()) return true
    return (
      (f.callsign || '').toLowerCase().includes(filterQuery.toLowerCase()) ||
      (f.originCountry || '').toLowerCase().includes(filterQuery.toLowerCase())
    )
  }).length

  const measuredDistance = measurePoints.length === 2
    ? calculateGreatCircleDistance(
        measurePoints[0].lat, measurePoints[0].lon,
        measurePoints[1].lat, measurePoints[1].lon
      )
    : null

  const anyMockData = flightsMock || satellitesMock || earthquakesMock

  if (isInitialLoading) {
    return <LoadingScreen message="Initializing Telemetry..." subtext="Connecting to OpenSky Network, CelesTrak, and USGS..." />
  }

  return (
    <div className="app-shell">
      {anyMockData && (
        <div className="mock-data-badge" role="alert" aria-live="polite">
          FALLBACK DATA MODE
        </div>
      )}
      <Globe
        flights={flights}
        earthquakes={earthquakes}
        satellites={satellites}
        activeLayer={activeLayer}
        filterQuery={filterQuery}
        minAltitude={minAltitude}
        maxAltitude={maxAltitude}
        minMagnitude={minMagnitude}
        renderMode={renderMode}
        cinematicMode={cinematicMode}
        selectedTarget={selectedTarget}
        measureMode={measureMode}
        measurePoints={measurePoints}
        onAddMeasurePoint={handleAddMeasurePoint}
        onSelectTarget={handleSelectTarget}
        onHoverGeoChange={setHoverGeo}
        atmosphereTheme={atmosphereTheme}
        showCountryBorders={showCountryBorders}
        showCountryLabels={showCountryLabels}
        showGeoGrid={showGeoGrid}
        onResetReady={(fn) => { resetCameraRef.current = fn }}
        onFlyToTargetReady={(fn) => { flyToTargetRef.current = fn }}
        onFlyToLocationReady={(fn) => { flyToLocationRef.current = fn }}
        onFlyToPresetReady={(fn) => { flyToPresetRef.current = fn }}
      />

      {isHudCollapsed ? (
        <button
          className="hud-minimized-pill"
          onClick={() => { playClickSound(); setIsHudCollapsed(false) }}
          title="Expand Mission Control HUD"
        >
          <span className="pill-dot" />
          <span>🌍 UGLOBE HUD</span>
          <span className="pill-clock">{utcTime}</span>
          <span className="pill-chevron">⤢</span>
        </button>
      ) : (
        <>
          <div
            className="hud-backdrop"
            onClick={() => { playClickSound(); setIsHudCollapsed(true) }}
            aria-label="Close HUD"
          />
          <div className="hud">
          <div className="hud-header-row">
            <div>
              <div className="hud-title">
                <span className="hud-title-icon">🌍</span>
                <span>UGLOBE</span>
                <span className="hud-utc-badge">{utcTime}</span>
              </div>
              <div className="hud-subtitle">Planetary Telemetry & Aerospace Intelligence</div>
            </div>
            <div className="hud-header-actions">
              <button
                className={`audio-toggle-btn ${audioOn ? 'active' : ''}`}
                onClick={handleAudioToggle}
                title="Toggle Web Audio Synthesizer"
              >
                {audioOn ? '🔊 SFX' : '🔇 MUTE'}
              </button>
              <button
                className={`drone-toggle-btn ${droneOn ? 'active' : ''}`}
                onClick={handleDroneToggle}
                title="Toggle Deep Space Ambient Drone Synthesizer"
              >
                {droneOn ? '🛰️ DRONE' : '🛰️ OFF'}
              </button>
              <button
                className="hud-collapse-btn"
                onClick={() => { playClickSound(); setIsHudCollapsed(true) }}
                title="Minimize HUD to corner"
              >
                —
              </button>
            </div>
          </div>

          {/* Quick Telemetry Summary Bar */}
          <div className="hud-quick-stats">
            <div className="stat-pill">
              <span className="stat-lbl">AIR</span>
              <span className="stat-val">{flights.length.toLocaleString()}</span>
            </div>
            <div className="stat-pill">
              <span className="stat-lbl">LEO</span>
              <span className="stat-val">{satellites.length.toLocaleString()}</span>
            </div>
            <div className="stat-pill">
              <span className="stat-lbl">SEISMIC</span>
              <span className="stat-val">{earthquakes.length.toLocaleString()}</span>
            </div>
            <div className="stat-pill">
              <span className="stat-lbl">&gt;10KM</span>
              <span className="stat-val">{flights.filter(f => (f.altitude || 0) >= 10000).length.toLocaleString()}</span>
            </div>
            <div className="stat-pill" title="Real-time WebGL Frame Rate">
              <span className="stat-lbl">FPS</span>
              <span className="stat-val" style={{ color: fps >= 50 ? '#00f3ff' : fps >= 30 ? '#ffb703' : '#ff4757' }}>
                {fps}
              </span>
            </div>
          </div>

        {/* Data Layer Toggles */}
        <div className="layer-selector">
          <button
            className={`layer-btn ${activeLayer === 'all' ? 'active' : ''}`}
            onClick={() => { playFilterSound(); setActiveLayer('all') }}
          >
            🌐 All
          </button>
          <button
            className={`layer-btn ${activeLayer === 'flights' ? 'active' : ''}`}
            onClick={() => { playFilterSound(); setActiveLayer('flights') }}
          >
            ✈️ Flights ({flights.length})
          </button>
          <button
            className={`layer-btn ${activeLayer === 'satellites' ? 'active' : ''}`}
            onClick={() => { playFilterSound(); setActiveLayer('satellites') }}
          >
            🛰️ Satellites ({satellites.length})
          </button>
          <button
            className={`layer-btn ${activeLayer === 'earthquakes' ? 'active' : ''}`}
            onClick={() => { playFilterSound(); setActiveLayer('earthquakes') }}
          >
            🌋 Quakes ({earthquakes.length})
          </button>
        </div>

        {/* Shading & Camera Controls */}
        <div className="mode-selector">
          <button
            className={`mode-btn ${renderMode === 'grid' ? 'active' : ''}`}
            onClick={() => { playClickSound(); setRenderMode('grid') }}
          >
            🌐 Cyber Grid
          </button>
          <button
            className={`mode-btn ${renderMode === 'solar' ? 'active' : ''}`}
            onClick={() => { playClickSound(); setRenderMode('solar') }}
          >
            ☀️ Solar Day/Night
          </button>
          <button
            className={`mode-btn ${renderMode === 'night' ? 'active' : ''}`}
            onClick={() => { playClickSound(); setRenderMode('night') }}
          >
            🌙 High Contrast
          </button>
          <button
            className={`mode-btn cinematic ${cinematicMode ? 'active' : ''}`}
            onClick={() => { playClickSound(); setCinematicMode(!cinematicMode) }}
            title="Auto-rotating Orbit Flyby"
          >
            🎬 Cinematic {cinematicMode ? 'ON' : 'OFF'}
          </button>
        </div>

        {/* Regional Quick Focus Bar */}
        <div className="region-selector">
          <span className="region-title">QUICK FOCUS:</span>
          <button className="region-btn" onClick={() => handleRegionJump(38, -97)}>🗽 NA</button>
          <button className="region-btn" onClick={() => handleRegionJump(-15, -60)}>🌎 SA</button>
          <button className="region-btn" onClick={() => handleRegionJump(48, 15)}>🇪🇺 EU</button>
          <button className="region-btn" onClick={() => handleRegionJump(25, 115)}>🌏 APAC</button>
          <button className="region-btn" onClick={() => handleRegionJump(15, 30)}>🌍 MEA</button>
          <button className="region-btn" onClick={() => handleRegionJump(-25, 135)}>🇦🇺 OCE</button>
        </div>

        {/* Camera Perspective Angle Presets */}
        <div className="preset-selector">
          <span className="preset-title">VIEW ANGLE:</span>
          <button className="preset-btn" onClick={() => { playClickSound(); flyToPresetRef.current?.('orbit') }} title="Standard 3D Orbit">🌐 3D</button>
          <button className="preset-btn" onClick={() => { playClickSound(); flyToPresetRef.current?.('northPole') }} title="Top-down North Polar">❄️ NORTH</button>
          <button className="preset-btn" onClick={() => { playClickSound(); flyToPresetRef.current?.('southPole') }} title="Bottom-up South Polar">🐧 SOUTH</button>
          <button className="preset-btn" onClick={() => { playClickSound(); flyToPresetRef.current?.('equator') }} title="Equator Horizon Glance">🌅 EQUATOR</button>
        </div>

        {/* Atmosphere Corona Palette Switcher */}
        <div className="theme-selector">
          <span className="theme-title">ATMO GLOW:</span>
          {[
            { id: 'cyan', label: 'CYAN', color: '#00f3ff' },
            { id: 'amber', label: 'AMBER', color: '#ffaa00' },
            { id: 'matrix', label: 'MATRIX', color: '#00ff88' },
            { id: 'violet', label: 'VIOLET', color: '#c084fc' },
          ].map(t => (
            <button
              key={t.id}
              className={`theme-btn ${atmosphereTheme === t.id ? 'active' : ''}`}
              onClick={() => { playClickSound(); setAtmosphereTheme(t.id) }}
              title={`Switch Atmosphere Glow to ${t.label}`}
            >
              <span className="theme-dot" style={{ backgroundColor: t.color }} />
              {t.label}
            </button>
          ))}
        </div>

        {/* Geographic Map Layer Toggles */}
        <div className="map-layers-selector">
          <span className="theme-title">GEO MAP:</span>
          <button
            className={`map-layer-btn ${showCountryBorders ? 'active' : ''}`}
            onClick={() => { playFilterSound(); setShowCountryBorders(prev => !prev) }}
            title="Toggle International Country Borders"
          >
            🗺️ BORDERS
          </button>
          <button
            className={`map-layer-btn ${showCountryLabels ? 'active' : ''}`}
            onClick={() => { playFilterSound(); setShowCountryLabels(prev => !prev) }}
            title="Toggle Country Name Labels"
          >
            🏷️ LABELS
          </button>
          <button
            className={`map-layer-btn ${showGeoGrid ? 'active' : ''}`}
            onClick={() => { playFilterSound(); setShowGeoGrid(prev => !prev) }}
            title="Toggle Equator, Tropics & Geographic Grid"
          >
            🧭 GRID
          </button>
        </div>

        {/* Search */}
        <div className="search-row">
          <input
            ref={searchInputRef}
            className="search-input"
            type="text"
            placeholder="Search country, callsign, or satellite… (/)"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && matchingCountries.length > 0) {
                handleSelectCountry(matchingCountries[0])
              }
            }}
            spellCheck={false}
          />
          {filterQuery && (
            <button
              className="search-clear"
              onClick={() => setFilterQuery('')}
              aria-label="Clear search"
            >✕</button>
          )}
        </div>

        {matchingCountries.length > 0 && (
          <div className="country-search-chips">
            {matchingCountries.map((country) => (
              <button
                key={country.id || country.name}
                className="country-chip-btn"
                onClick={() => handleSelectCountry(country)}
                title={`Fly to ${country.name}`}
              >
                📍 {country.name}
              </button>
            ))}
          </div>
        )}

        {/* Multi-Parameter Filters */}
        <div className="filter-group">
          {(activeLayer === 'all' || activeLayer === 'flights') && (
            <div className="slider-row">
              <span className="slider-label">MAX ALTITUDE: {maxAltitude.toLocaleString()} M</span>
              <input
                type="range"
                min="2000"
                max="15000"
                step="500"
                value={maxAltitude}
                onChange={(e) => { setMaxAltitude(Number(e.target.value)); playFilterSound() }}
                className="altitude-slider"
              />
            </div>
          )}

          {(activeLayer === 'all' || activeLayer === 'earthquakes') && (
            <div className="mag-filter-row">
              <span className="mag-label">MIN MAGNITUDE:</span>
              {[0, 3.5, 5.0, 6.0].map((mag) => (
                <button
                  key={mag}
                  className={`mag-btn ${minMagnitude === mag ? 'active' : ''}`}
                  onClick={() => { setMinMagnitude(mag); playFilterSound() }}
                >
                  {mag === 0 ? 'ALL' : `M${mag}+`}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Measurement Ruler Mode & Reset View */}
        <div className="tool-row">
          <button
            className={`measure-btn ${measureMode ? 'active' : ''}`}
            onClick={handleToggleMeasureMode}
          >
            📏 RULER MODE: {measureMode ? 'ON' : 'OFF'}
          </button>
          <button
            className="reset-btn"
            onClick={() => { playClickSound(); resetCameraRef.current?.() }}
          >
            ↺ Reset View
          </button>
        </div>
      </div>
    </>
    )}

      {/* Spatial Distance Measurement Results HUD Card */}
      {measureMode && (
        <div className="measurement-card">
          <div className="card-header">
            <span className="card-title">📏 SPATIAL DISTANCE RULER</span>
            <button className="card-close" onClick={handleClearMeasure}>✕ RESET</button>
          </div>
          {measurePoints.length === 0 && (
            <div className="measure-status">Click any point or target on globe to set ORIGIN (Pt A)...</div>
          )}
          {measurePoints.length === 1 && (
            <div className="measure-status">
              <div>📍 PT A: {measurePoints[0].lat.toFixed(2)}°, {measurePoints[0].lon.toFixed(2)}°</div>
              <div className="prompt">Click second point on globe to set DESTINATION (Pt B)...</div>
            </div>
          )}
          {measuredDistance && (
            <div className="measure-results">
              <div className="coords-row">
                <span>A: {measurePoints[0].lat.toFixed(2)}°, {measurePoints[0].lon.toFixed(2)}°</span>
                <span>→</span>
                <span>B: {measurePoints[1].lat.toFixed(2)}°, {measurePoints[1].lon.toFixed(2)}°</span>
              </div>
              <div className="dist-main">{measuredDistance.km.toLocaleString()} <span className="unit">KM</span></div>
              <div className="dist-sub">
                <span>{measuredDistance.nauticalMiles.toLocaleString()} NM</span>
                <span className="sep">|</span>
                <span>{measuredDistance.miles.toLocaleString()} MILES</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Altitude Spectrum Bar */}
      <div className="altitude-legend">
        <div className="legend-title">ALTITUDE SPECTRUM</div>
        <div className="legend-bar">
          <div className="legend-segment low" title="< 4,000m: Approach / Low">
            <span className="dot orange" /> &lt;4,000m
          </div>
          <div className="legend-segment mid-low" title="4,000m - 8,000m: Climb">
            <span className="dot green" /> 4-8k m
          </div>
          <div className="legend-segment mid-high" title="8,000m - 12,000m: Cruise">
            <span className="dot cyan" /> 8-12k m
          </div>
          <div className="legend-segment high" title="> 12,000m+: High Altitude">
            <span className="dot blue" /> &gt;12k m
          </div>
        </div>
      </div>

      {/* Live Geographic Cursor Readout */}
      {hoverGeo && (
        <div className="geo-cursor-pill" aria-live="polite">
          <span className="geo-cursor-country">
            {hoverGeo.country ? `🌍 ${hoverGeo.country.name.toUpperCase()}` : '🌊 OPEN OCEAN'}
          </span>
          <span className="geo-cursor-sep">·</span>
          <span className="geo-cursor-coords">{formatLatLon(hoverGeo.lat, hoverGeo.lon)}</span>
        </div>
      )}

      {/* Cybernetic Telemetry Ticker */}
      {!selectedTarget && (
        <div className="telemetry-ticker">
          <span className="ticker-label">RADAR.NET // LIVE</span>
          <span className="ticker-divider">|</span>
          <span className="ticker-text">
            ✈️ {filteredFlightCount.toLocaleString()} FLIGHTS · 🛰️ {satellites.length.toLocaleString()} SATS · 🌋 {earthquakes.length.toLocaleString()} QUAKES
          </span>
        </div>
      )}

      {/* Autonomous Auto-Tour Mode Indicator Banner */}
      {autoTourActive && (
        <div className="auto-tour-banner">
          <span className="tour-pulse-dot" />
          <span className="tour-banner-title">AUTOPILOT ACTIVE</span>
          <span className="tour-banner-sub">Waypoint #{tourIndex} · Tap to Stop</span>
        </div>
      )}

      <div className="top-right-bar">
        <button
          className={`tour-launcher-btn ${autoTourActive ? 'active' : ''}`}
          onClick={handleToggleAutoTour}
          title="Toggle Autonomous Planetary Auto-Tour (Shortcut: T)"
        >
          <span className="btn-icon">🌍</span>
          <span className="btn-text">{autoTourActive ? 'TOUR: ON' : 'TOUR'}</span>
        </button>

        <button
          className={`feed-launcher-btn ${isFeedOpen ? 'active' : ''}`}
          onClick={() => { playClickSound(); setIsFeedOpen(!isFeedOpen) }}
          title="Open Live Targets Radar Feed"
        >
          <span className="btn-icon">📡</span>
          <span className="btn-text">RADAR</span>
          <span className="btn-caret">{isFeedOpen ? '✕' : '▼'}</span>
        </button>

        <button
          className="intel-launcher-btn"
          onClick={() => { playIntelChime(); setIsIntelOpen(true) }}
          title="Mission Intel & Tactical Controls (Shortcut: H)"
        >
          <span className="btn-icon">ℹ️</span>
          <span className="btn-text">INTEL</span>
        </button>

        <div className="fps-pill" title="Real-time WebGL Frame Rate">
          <span className="fps-dot" />
          <span>{fps} FPS</span>
        </div>

        <div className="status-pill">
          <span className={`status-dot ${flightStatus}`} />
          <span className="status-text">{statusLabel}</span>
          {lastUpdated && flightStatus === 'live' && (
            <span className="status-time" style={{ color: '#556077' }}>
              · {lastUpdated.toLocaleTimeString()}
            </span>
          )}
        </div>
      </div>

      <IntelModal
        isOpen={isIntelOpen}
        onClose={() => setIsIntelOpen(false)}
      />

      <TargetFeedDrawer
        isOpen={isFeedOpen}
        onClose={() => setIsFeedOpen(false)}
        flights={flights}
        satellites={satellites}
        earthquakes={earthquakes}
        selectedTarget={selectedTarget}
        onSelectTarget={handleSelectTarget}
        onFlyToTarget={handleFlyToTarget}
      />

      <InfoPanel
        target={selectedTarget}
        flights={flights}
        earthquakes={earthquakes}
        onClearTarget={() => setSelectedTarget(null)}
        onFlyToTarget={handleFlyToTarget}
      />

      {!selectedTarget && (
        <div className="flight-count">{filteredFlightCount.toLocaleString()} targets rendering</div>
      )}
    </div>
  )
}


