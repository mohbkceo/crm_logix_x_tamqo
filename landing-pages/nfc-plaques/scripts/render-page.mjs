import { readFileSync, writeFileSync } from 'node:fs'

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const { campaign, ui } = read('../config/copy.json')
const media = read('../config/media.json')
const escape = value => value.replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c])
const alt = attribute => escape(attribute)
const breakpoint = '(min-width: 900px)'
const path = (device, id) => `landing/${device}/${id}.webp`
const sizes = '(min-width: 1440px) 1440px, 100vw'
const set = (device, id) => device === 'mobile'
  ? `landing/mobile/${id}-800.webp 800w, ${path(device, id)} 1080w`
  : `landing/desktop/${id}-1280.webp 1280w, ${path(device, id)} 1920w`

function section({ id, heading, intro, copy, alt: imageDescription }, i) {
  const hero = i === 0
  const label = `${id}-heading`
  const headingTag = hero ? 'h1' : 'h2'
  const { desktop: [dw, dh], mobile: [mw, mh] } = media[id]
  return `<section aria-labelledby="${label}" id="${id}">
  <${headingTag} id="${label}" class="sr-only">${escape(heading.join(' '))}</${headingTag}>
  <picture>
    <source media="${breakpoint}" srcset="${set('desktop', id)}" sizes="${sizes}" width="${dw}" height="${dh}">
    <img src="${path('mobile', id)}" srcset="${set('mobile', id)}" sizes="100vw" width="${mw}" height="${mh}"
      alt="${alt(imageDescription)}" loading="${hero ? 'eager' : 'lazy'}"
      ${hero ? 'fetchpriority="high"' : 'decoding="async"'}>
  </picture>
  <div class="sr-only">${[intro, ...copy].filter(Boolean).map(line => `<p>${escape(line.replace(' | ', ' — '))}</p>`).join('')}</div>
${hero ? `  <div class="hero-actions">
    <a class="cta" href="#order" data-order-link="hero">${ui.heroCta}<span aria-hidden="true">↓</span></a>
  </div>` : ''}
</section>`
}

const [hero] = campaign
const html = `<!doctype html>
<html lang="ar-DZ" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${escape(ui.title)}</title>
  <meta name="description" content="${alt(ui.description)}">
  <meta name="theme-color" content="#fff5ef">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="LogiX">
  <meta property="og:locale" content="ar_DZ">
  <meta property="og:title" content="${alt(ui.title)}">
  <meta property="og:description" content="${alt(ui.description)}">
  <meta property="og:image:alt" content="${alt(hero.alt)}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <!-- SEO_RUNTIME -->
  <link rel="icon" href="landing/brand-icon.png" type="image/png">
  <link rel="preload" as="image" imagesrcset="${set('desktop', hero.id)}" imagesizes="${sizes}" media="${breakpoint}" fetchpriority="high">
  <link rel="preload" as="image" imagesrcset="${set('mobile', hero.id)}" imagesizes="100vw" media="(width < 900px)" fetchpriority="high">
  <script type="module" src="/src/main.jsx"></script>
</head>
<body>
  <a class="skip" href="#order" data-order-link="skip">${ui.skip}</a>
  <main>
    ${campaign.map(section).join('\n')}
    <section id="order" tabindex="-1" aria-labelledby="order-title" class="order">
      <div class="mx-auto max-w-6xl">
        <div class="order-heading">
          <h2 id="order-title">${ui.orderTitle}</h2>
          <p>${ui.intro}</p>
        </div>
        <div id="checkout"><noscript>${ui.technical}</noscript></div>
      </div>
    </section>
  </main>
  <div id="sticky-order" class="sticky-order" hidden>
    <a class="cta" href="#order" data-order-link="sticky">${ui.sticky}<span aria-hidden="true">↓</span></a>
  </div>
  <!-- CHECKOUT_CONFIG -->
</body>
</html>`

writeFileSync(new URL('../index.html', import.meta.url), html)
