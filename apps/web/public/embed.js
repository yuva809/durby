/* global document, window, navigator, console, URL */
/*
 * Durby booking button for a restaurant's own website (docs/modules/reservations.md → R2.6b).
 *
 *   <script src="https://<durby domain>/embed.js" data-slug="<page>" async></script>
 *
 * Optional: data-label="…" (button text), data-target="#css-selector" (button goes there instead of floating).
 * A tap opens the booking page (/b/<slug>?embed=1) from the Durby domain in an overlay frame. No cookies, no storage,
 * nothing sent until the guest opens it. Plain script, no build step.
 */
(function () {
  'use strict';
  var SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  var TEXT = {
    en: { book: 'Book a table', close: 'Close', title: 'Book a table' },
    de: { book: 'Tisch reservieren', close: 'Schließen', title: 'Tisch reservieren' },
  };

  var script =
    document.currentScript || document.querySelector('script[data-slug][src*="/embed.js"]');
  if (!script) return;
  var slug = script.getAttribute('data-slug') || '';
  if (slug.length < 3 || slug.length > 60 || !SLUG.test(slug)) {
    console.warn('Durby booking: data-slug is missing or invalid.');
    return;
  }
  var origin;
  try {
    origin = new URL(script.src, document.baseURI).origin;
  } catch {
    return;
  }
  // Loaded twice: one button.
  var marker = 'durbyBooking:' + slug;
  if (window[marker]) return;
  window[marker] = true;

  var lang = (document.documentElement.lang || navigator.language || 'en')
    .slice(0, 2)
    .toLowerCase();
  var t = TEXT[lang] || TEXT.en;
  var label = script.getAttribute('data-label') || t.book;

  var host = document.createElement('div');
  host.setAttribute('data-durby-booking', slug);
  var root = host.attachShadow({ mode: 'open' });
  var target = script.getAttribute('data-target');
  var inline = target ? document.querySelector(target) : null;
  root.innerHTML =
    '<style>' +
    ':host{all:initial}' +
    '.open{font:600 16px/1.2 system-ui,sans-serif;color:#fff;background:#ff5a1f;border:0;border-radius:999px;' +
    'padding:14px 22px;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.25)}' +
    '.open:focus-visible,.close:focus-visible{outline:3px solid #1d4ed8;outline-offset:2px}' +
    '.float{position:fixed;right:20px;bottom:20px;z-index:2147483646}' +
    '.backdrop{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.55);display:flex;' +
    'align-items:center;justify-content:center}' +
    '.backdrop[hidden]{display:none}' +
    '.box{position:relative;width:min(440px,100vw);height:min(760px,100dvh);background:#fff;border-radius:12px;' +
    'overflow:hidden;box-shadow:0 10px 40px rgba(0,0,0,.35)}' +
    '@media (max-width:480px){.box{width:100vw;height:100dvh;border-radius:0}}' +
    'iframe{border:0;width:100%;height:100%;display:block}' +
    '.close{position:absolute;top:8px;right:8px;width:36px;height:36px;border-radius:50%;border:0;cursor:pointer;' +
    'background:rgba(0,0,0,.6);color:#fff;font:20px/1 system-ui,sans-serif}' +
    '</style>' +
    '<button type="button" class="open' +
    (inline ? '' : ' float') +
    '"></button>' +
    '<div class="backdrop" hidden><div class="box" role="dialog" aria-modal="true">' +
    '<button type="button" class="close">×</button></div></div>';

  var open = root.querySelector('.open');
  var backdrop = root.querySelector('.backdrop');
  var box = root.querySelector('.box');
  var close = root.querySelector('.close');
  open.textContent = label;
  box.setAttribute('aria-label', t.title);
  close.setAttribute('aria-label', t.close);

  var frame = null;
  var overflow = '';

  function show() {
    if (!frame) {
      frame = document.createElement('iframe');
      frame.title = t.title;
      frame.src = origin + '/b/' + slug + '?embed=1';
      box.insertBefore(frame, close);
    }
    overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    backdrop.hidden = false;
    frame.focus();
  }
  function hide() {
    if (backdrop.hidden) return;
    backdrop.hidden = true;
    document.body.style.overflow = overflow;
    open.focus();
  }

  open.addEventListener('click', show);
  close.addEventListener('click', hide);
  backdrop.addEventListener('click', function (e) {
    if (e.target === backdrop) hide();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') hide();
  });
  // Only the booking page itself may close the overlay.
  window.addEventListener('message', function (e) {
    if (e.origin !== origin) return;
    if (e.data && e.data.type === 'durby:close') hide();
  });

  function mount() {
    (inline || document.body).appendChild(host);
  }
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
