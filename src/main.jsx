import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import { initMobileBridge } from './utils/mobileBridge.js'

initMobileBridge();

// The rounded, drop-shadowed floating window treatment (see .app in
// index.css) only makes sense inside an actual desktop OS window. On mobile
// the WebView fills the whole screen edge-to-edge, so it must stay opaque
// and full-bleed - otherwise the margin exposes the native white background.
document.documentElement.classList.toggle('is-desktop', Boolean(window.anchorMail && !window.anchorMail.isMobile));

const root = createRoot(document.getElementById('root'))
const renderApp = (Screen) => root.render(
  <StrictMode>
    <ErrorBoundary>
      <Screen />
    </ErrorBoundary>
  </StrictMode>,
)

// Dev-only: ?preview shows the signed-in screens with fake data. The condition
// is a compile-time constant, so none of this exists in a production build.
if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('preview')) {
  const previewParams = new URLSearchParams(window.location.search)
  const preview = previewParams.has('suspended')
    ? import('./dev/SuspendedPreview.jsx')
    : import('./dev/DesignPreview.jsx')
  preview.then((module) => renderApp(module.default))
} else {
  renderApp(App)
}
