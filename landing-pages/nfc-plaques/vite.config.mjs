import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'

// Served by the ERP under /lp/nfc-plaques/. Relative URLs keep the page
// portable to any mount point (or a dedicated domain later).
export default defineConfig({
  base: './',
  plugins: [tailwindcss()],
  server: {
    // Development: the ERP API (npm run dev) serves the checkout adapter.
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.PORT || 4000}`,
        rewrite: path => '/lp/nfc-plaques' + path,
      },
    },
  },
})
