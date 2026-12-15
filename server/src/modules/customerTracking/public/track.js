// Motion, quiet refresh and anonymous advertisement counters of the tracking
// page. The page is complete without this file.
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const still = matchMedia("(prefers-reduced-motion: reduce)");
const base = location.pathname.replace(/\/$/, "");
const live = base.startsWith("/t/");
const preview = document.body.hasAttribute("data-preview");

// ---------------------------------------------------------------------------
// The road is paved up to the order's stage, and the truck drives in from the
// previous one. One short run; then only the current scene keeps working.

function point(path, share) {
  const total = path.getTotalLength();
  const at = path.getPointAtLength(total * share);
  const ahead = path.getPointAtLength(Math.min(total, total * share + 2));
  const behind = path.getPointAtLength(Math.max(0, total * share - 2));
  // The path is drawn on the ground plane: half height on screen.
  return { x: at.x, y: at.y / 2, dx: ahead.x - behind.x, dy: ahead.y - behind.y };
}

function drive(world) {
  const name = getComputedStyle($(".road-wide", world)).display === "none" ? "tall" : "wide";
  const road = $(`.road-${name}`, world);
  const path = $("path.paved", road);
  if (!path?.getTotalLength) return;
  const { width, height } = road.viewBox.baseVal;
  const truck = $(`.truck-${name}`, world);
  const to = Number(path.dataset.paved);
  const from = truck ? Number(truck.dataset.from) : Math.max(0, to - 260);
  const home = truck && { left: truck.style.left, top: truck.style.top, z: truck.style.zIndex, dir: $("g[data-dir]:not([hidden])", truck).dataset.dir };
  const place = (share) => {
    path.setAttribute("stroke-dasharray", `${share} 2000`);
    if (!truck) return;
    const p = point(path, share / 1000);
    truck.style.left = `${(p.x / width) * 100}%`;
    truck.style.top = `${(p.y / height) * 100}%`;
    const dir = (p.dy >= 0 ? "S" : "N") + (p.dx >= 0 ? "E" : "W");
    for (const g of $$("g[data-dir]", truck)) g.toggleAttribute("hidden", g.dataset.dir !== dir);
    // Phones: the road passes behind one scene and in front of the next.
    if (name === "tall") {
      const passed = $$(".scene", world).filter((s) => parseFloat(getComputedStyle(s).top) <= (p.y / height) * world.clientHeight + 1).length;
      truck.style.zIndex = Math.max(0, passed - 1) * 10 + 5;
    }
  };
  const settle = () => {
    path.setAttribute("stroke-dasharray", `${to} 2000`);
    if (!truck) return;
    truck.classList.remove("is-driving");
    truck.style.left = home.left;
    truck.style.top = home.top;
    truck.style.zIndex = home.z;
    for (const g of $$("g[data-dir]", truck)) g.toggleAttribute("hidden", g.dataset.dir !== home.dir);
  };
  truck?.classList.add("is-driving");
  const duration = truck ? 3400 : 1800;
  let start;
  const layoutQuery = matchMedia("(min-width: 720px)");
  const layout = layoutQuery.matches;
  const frame = (now) => {
    start ??= now;
    const t = Math.min(1, (now - start) / duration);
    if (t === 1 || layoutQuery.matches !== layout) return settle();
    const eased = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
    place(from + (to - from) * eased);
    requestAnimationFrame(frame);
  };
  place(from);
  requestAnimationFrame(frame);
}

function animate() {
  const world = $(".world");
  if (!world) return;
  // Moving parts run only while they are on screen.
  const watch = new IntersectionObserver((entries) => {
    for (const entry of entries) entry.target.classList.toggle("is-live", entry.isIntersecting);
  });
  for (const element of $$(".scene.is-current, .truck", world)) watch.observe(element);
  if (still.matches) return;
  const current = $(".scene.is-current", world);
  const once = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    once.disconnect();
    drive(world);
  }, { threshold: 0.35 });
  once.observe(current);
}

// ---------------------------------------------------------------------------
// Showing the full details without leaving the page.

function details() {
  document.addEventListener("submit", async (event) => {
    const form = event.target.closest(".unlock");
    if (!form || form.dataset.native) return;
    event.preventDefault();
    const button = $("button", form);
    button.disabled = true;
    try {
      const response = await fetch(form.action, { method: "POST", body: new URLSearchParams(new FormData(form)), credentials: "same-origin" });
      const next = $("#details", new DOMParser().parseFromString(await response.text(), "text/html"));
      if (!next) throw new Error("unexpected page");
      $("#details").replaceWith(next);
      ($(".unlock input") || $("#details h2")).focus?.();
    } catch {
      // Let the browser submit the form normally.
      form.dataset.native = "1";
      button.disabled = false;
      form.requestSubmit();
    }
  });
}

// ---------------------------------------------------------------------------
// An open page checks for news only when the customer comes back to it, at
// most once a minute. Advertisements already on screen stay as they are.

function refresh() {
  if (!live) return;
  let checked = Date.now();
  const check = async () => {
    if (document.hidden || Date.now() - checked < 60000) return;
    checked = Date.now();
    try {
      const response = await fetch(`${base}/version`, { credentials: "same-origin" });
      if (response.status === 404) return location.reload();
      const { version } = await response.json();
      if (!version || version === document.body.dataset.version) return;
      const page = new DOMParser().parseFromString(await (await fetch(location.href, { credentials: "same-origin" })).text(), "text/html");
      if (!$(".journey", page)) return;
      for (const selector of [".journey", "#details", "#order"]) $(selector)?.replaceWith($(selector, page));
      // Assistance first: promotions leave when a problem appears.
      if (!$("#ads", page)) $("#ads")?.remove();
      document.body.dataset.version = page.body.dataset.version;
      animate();
    } catch {
      // Offline: the page keeps what it last showed.
    }
  };
  document.addEventListener("visibilitychange", check);
  addEventListener("online", check);
}

// ---------------------------------------------------------------------------
// Anonymous counters: the advertisement and the kind of interaction only.

function advertisements() {
  const ads = $$(".ad");
  const sent = new Set();
  const count = (ad, kind) => {
    const key = `${ad.dataset.ad}:${kind}`;
    if (!live || preview || sent.has(key)) return;
    sent.add(key);
    navigator.sendBeacon?.(`${base}/events`, new Blob([JSON.stringify({ ad: ad.dataset.ad, kind })], { type: "application/json" }));
  };
  // Seen: half of the image on screen for one second.
  const timers = new Map();
  const seen = new IntersectionObserver((entries) => {
    for (const { target, intersectionRatio, isIntersecting } of entries) {
      clearTimeout(timers.get(target));
      if (isIntersecting && intersectionRatio >= 0.5) timers.set(target, setTimeout(() => (count(target.closest(".ad"), "impression"), seen.unobserve(target)), 1000));
    }
  }, { threshold: [0, 0.5] });
  for (const ad of ads) {
    const image = $("img", ad);
    seen.observe(image);
    // A creative that was replaced since the page opened is simply left out.
    image.addEventListener("error", () => ad.remove());
    ad.addEventListener("click", (event) => {
      const target = event.target.closest("[data-ad-event]");
      if (target) count(ad, target.dataset.adEvent);
    });
  }
}

animate();
details();
refresh();
advertisements();
