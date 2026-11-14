export default function LoadingScreen({ message = 'Initializing Telemetry...', subtext = null }) {
  return (
    <div className="loading-overlay">
      <div className="loading-spinner" />
      <div className="loading-text">{message}</div>
      {subtext && <div className="loading-subtext">{subtext}</div>}
    </div>
  )
}
