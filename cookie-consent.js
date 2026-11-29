// Cookie consent banner for pages that don't carry their own (index, privacy,
// contact and about have inline copies). Consent Mode defaults ("denied") are
// set in each page's <head>; this only shows the banner and sends the update.
// Same localStorage key and values as the inline copies: cookie_consent = accepted|declined.
(function () {
  var KEY = 'cookie_consent';
  var GRANTED = { ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'granted' };
  function grant() { if (window.gtag) window.gtag('consent', 'update', GRANTED); }

  var choice = null;
  try { choice = localStorage.getItem(KEY); } catch (e) {}
  if (choice === 'accepted') { grant(); return; }
  if (choice) return;

  var css = document.createElement('style');
  css.textContent =
    '.cc-banner{position:fixed;bottom:0;left:0;right:0;background:#1e293b;border-top:1px solid rgba(255,255,255,.1);padding:16px 24px;display:flex;align-items:center;justify-content:space-between;gap:16px;z-index:9999;flex-wrap:wrap;font-family:\'Plus Jakarta Sans\',system-ui,sans-serif;}' +
    '.cc-text{font-size:13px;color:rgba(255,255,255,.75);line-height:1.6;flex:1;margin:0;}' +
    '.cc-text a{color:#60a5fa;}' +
    '.cc-btns{display:flex;gap:10px;flex-shrink:0;}' +
    '.cc-btns button{font-family:inherit;font-size:13px;cursor:pointer;padding:9px 18px;border-radius:8px;}' +
    '.cc-accept{font-weight:600;background:#2563eb;border:none;color:#fff;}' +
    '.cc-decline{font-weight:500;background:transparent;border:1px solid rgba(255,255,255,.2);color:rgba(255,255,255,.7);}';
  document.head.appendChild(css);

  var bar = document.createElement('div');
  bar.className = 'cc-banner';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Cookie consent');
  bar.innerHTML =
    '<p class="cc-text">We use cookies for advertising (Google AdSense) and analytics. <a href="/privacy">Privacy Policy</a>.</p>' +
    '<div class="cc-btns"><button type="button" class="cc-decline">Decline</button>' +
    '<button type="button" class="cc-accept">Accept Cookies</button></div>';
  document.body.appendChild(bar);

  function choose(value) {
    try { localStorage.setItem(KEY, value); } catch (e) {}
    bar.remove();
    if (value === 'accepted') grant();
  }
  bar.querySelector('.cc-accept').onclick = function () { choose('accepted'); };
  bar.querySelector('.cc-decline').onclick = function () { choose('declined'); };
})();
