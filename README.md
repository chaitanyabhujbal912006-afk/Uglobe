# Live Globe — Real-Time Flight Tracker

**UGLOBE** is a next-generation 3D aerospace and planetary telemetry visualizer tracking real-time global flights, low-earth orbit satellites, and seismic earthquakes.

🌐 **[Live Demo](https://uglobe.vercel.app)**

![UGLOBE Screenshot](./public/og-image.png)

---

## ✨ Features

### 🛰️ Multi-Layer Real-Time Tracking
- **✈️ Commercial Flights** — Live ADS-B data from OpenSky Network via `/api/opensky` proxy
- **🛰️ LEO Satellites** — Live CelesTrak OMM/GP orbital elements propagated in real time with `satellite.js` SGP4 & predicted orbit ground tracks
- **🌋 Seismic Events** — Live USGS earthquake telemetry (M2.5+ past 7 days)
- **🗺️ Sovereign Geography** — 1:50m Natural Earth vector borders, 241 interactive countries/territories, sovereign hover readout, and in-country airspace/seismic analytics

### 🎮 Interactive 3D Globe
- **Three.js powered** — Hardware-accelerated WebGL rendering
- **Instanced rendering** — Supports 15,000+ targets at 60 FPS
- **Click to select** — View detailed telemetry for any target
- **Cinematic mode** — Auto-rotating orbit camera
- **Measurement tool** — Great-circle distance calculator

### 🎨 Visual Modes
- **Cyber Grid** — Futuristic wireframe aesthetic
- **Solar Day/Night** — Real-time Earth illumination
- **High Contrast** — Enhanced visibility mode
- **Atmosphere Themes** — Cyan, Amber, Matrix, Violet corona effects

### 🎵 Web Audio Synthesizer
- **Procedural sound effects** — No audio files, pure Web Audio API
- **Contextual audio** — Different tones for flights, satellites, earthquakes
- **Ambient drone** — Deep space atmosphere (toggleable)

### ⌨️ Power User Features
- **Keyboard shortcuts** — `/` search, `Space` cinematic, `M` measure, `T` tour, `B` borders, `L` labels, `G` atmosphere
- **Nations & Target Drawer** — Searchable Radar drawer across Flights, Satellites, Quakes, and all 241 Nations
- **Multi-parameter filters** — Altitude, magnitude, and callsign/country search with persisted `localStorage` preferences
- **Regional quick-jump** — NA, EU, APAC, SA, MEA, OCE presets
- **Responsive HUD** — Mobile-optimized collapsible controls & PWA manifest support

---

## 🚀 Quick Start

### Development
```bash
git clone https://github.com/yourusername/live-globe.git
cd live-globe
npm install
npm run dev
```

Open http://localhost:5173

### Production Build
```bash
npm run build
npm run preview
```

---

## 📦 Tech Stack

- **React 18** — UI framework
- **Three.js** — 3D rendering engine
- **Vite** — Build tool and dev server
- **world-atlas & topojson-client** — 1:50m Natural Earth country polygons and borders
- **satellite.js** — Real-time SGP4 orbital propagation
- **Vercel Serverless Functions** — `/api/opensky`, `/api/celestrak`, and `/api/health` proxies
- **Web Audio API** — Procedural sound synthesis
- **OpenSky Network, CelesTrak & USGS** — Live telemetry feeds

---

## 🎯 Deployment

Deploy to Vercel in 60 seconds:

```bash
npm run build
npx vercel --prod
```

See [DEPLOYMENT.md](./DEPLOYMENT.md) for comprehensive deployment guide including:
- Vercel, Netlify, Cloudflare Pages, GitHub Pages
- Environment configuration
- Performance optimization
- Security headers
- Monitoring setup

---

## 🌐 Browser Support

| Browser | Version | Status |
|---------|---------|--------|
| Chrome  | 90+     | ✅ Fully supported |
| Firefox | 88+     | ✅ Fully supported |
| Safari  | 14+     | ✅ Fully supported |
| Edge    | 90+     | ✅ Fully supported |
| Mobile  | iOS 14+, Android 90+ | ✅ Optimized |

**Requirements:** WebGL support (97% of browsers)

---

## 🎮 Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `/` or `F` | Focus search |
| `Space` | Toggle cinematic mode |
| `M` | Toggle measurement ruler |
| `T` | Toggle auto-tour |
| `R` | Reset camera |
| `H` or `?` | Help modal |
| `1-4` | Layer filters (All / Flights / Satellites / Quakes) |
| `Esc` | Close modals / Clear selection |

---

## 📊 Performance

- **60 FPS** on modern desktops
- **45-60 FPS** on mobile flagships
- **15,000+ targets** rendered via instancing
- **198 KB gzipped** JavaScript bundle
- **<2s initial load** on 4G

---

## 🔧 Project Structure

```
live-globe/
├── src/
│   ├── components/
│   │   ├── Globe.jsx              # Three.js scene, instancing, raycasting
│   │   ├── InfoPanel.jsx          # Target detail card
│   │   ├── TargetFeedDrawer.jsx   # Radar list view
│   │   ├── IntelModal.jsx         # Shortcuts & help
│   │   ├── ErrorBoundary.jsx      # Error handling
│   │   └── LoadingScreen.jsx      # Initial loader
│   ├── hooks/
│   │   ├── useFlights.js          # OpenSky API with fallback
│   │   ├── useSatellites.js       # CelesTrak API with fallback
│   │   └── useEarthquakes.js      # USGS API with fallback
│   ├── utils/
│   │   ├── coords.js              # Lat/lon → 3D sphere math
│   │   └── soundEngine.js         # Web Audio synthesizer
│   ├── App.jsx                    # Main orchestrator
│   ├── main.jsx                   # React entry point
│   └── index.css                  # Global styles (2457 lines)
├── public/
│   ├── continents.geojson         # Landmass vector data
│   └── robots.txt                 # SEO
├── index.html                     # Entry HTML with meta tags
├── vite.config.js                 # Build configuration
├── .env.example                   # Environment template
├── DEPLOYMENT.md                  # Comprehensive deploy guide
└── package.json
```

---

## 🚨 Known Limitations

1. **OpenSky Network API**
   - Free tier is rate-limited
   - Occasional downtime (app uses mock fallback)
   - Status indicator shows "Reconnecting..." when degraded

2. **CORS Proxy**
   - Currently uses third-party `api.allorigins.win`
   - Recommended: Create backend proxy for production (see DEPLOYMENT.md)

3. **Satellite Positioning**
   - Uses simplified orbital approximation
   - Real SGP4 TLE propagation not implemented (future enhancement)

---

## 🛠️ Future Enhancements

- [ ] Backend proxy to eliminate CORS dependency
- [ ] Service worker for PWA offline support
- [ ] User preferences persistence (localStorage)
- [ ] Volume control slider for sound engine
- [ ] SGP4 satellite propagation for accurate orbits
- [ ] Historical earthquake playback (time-travel)
- [ ] WebSocket real-time updates (eliminate polling)
- [ ] Delta updates for instanced meshes (performance)
- [ ] Three.js memory leak fixes in Globe cleanup
- [ ] Comprehensive test coverage (Jest, Playwright)

---

## 📄 License

MIT License — feel free to use this project for learning, portfolios, or commercial applications.

---

## 🙏 Acknowledgments

**Data Sources:**
- [OpenSky Network](https://opensky-network.org) — Crowdsourced flight tracking
- [CelesTrak](https://celestrak.org) — Satellite orbital elements
- [USGS](https://earthquake.usgs.gov) — Earthquake data

**Libraries:**
- [Three.js](https://threejs.org) — 3D rendering
- [React](https://react.dev) — UI framework
- [Vite](https://vitejs.dev) — Build tooling

---

## 📞 Support

Found a bug? Have a feature request?

- 🐛 [Open an issue](https://github.com/yourusername/live-globe/issues)
- 💬 [Start a discussion](https://github.com/yourusername/live-globe/discussions)
- ⭐ Star the repo if you find it useful!

---

**Built with ❤️ using React, Three.js, and Vite**

*Deploy your own real-time aerospace tracker in 60 seconds* → [DEPLOYMENT.md](./DEPLOYMENT.md)
