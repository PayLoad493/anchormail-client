import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'

// Content-Security-Policy for the app's own page (desktop and Android load it
// from local files). It limits what a compromised or buggy page could do:
// scripts only from the app bundle, network only to anchormail.top, no plugins,
// no <base>, no form posts. Applied to production builds only so the dev
// server's hot reload keeps working.
const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  // Images may only come from AnchorMail itself (avatars, and remote images that
  // the server fetches for the reader). Even a flaw in the mail sanitizer
  // therefore cannot make the app contact a sender's server.
  "img-src 'self' data: blob: https://anchormail.top https://www.anchormail.top",
  "font-src 'self' data:",
  "connect-src 'self' https://anchormail.top https://www.anchormail.top",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

function contentSecurityPolicy() {
  return {
    name: 'anchormail-content-security-policy',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${APP_CSP}" />`)
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), contentSecurityPolicy()],
  base: './',
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
})
