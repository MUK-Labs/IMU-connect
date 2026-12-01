// This small classic script can report a failed module load or an older browser.
(function () {
  var started = false;
  var failed = false;
  var timer = null;
  function element(id) { return document.getElementById(id); }
  function hasStarted() {
    return started || document.documentElement.getAttribute('data-phone-ready') === 'true';
  }
  function ready() {
    started = true;
    clearTimeout(timer);
    if (element('phone-app-state')) element('phone-app-state').textContent = 'Loaded';
    if (element('reload-phone')) element('reload-phone').hidden = true;
  }
  function fail(message) {
    if (hasStarted() || failed || !element('sender-title')) return;
    failed = true;
    clearTimeout(timer);
    element('phone-app-state').textContent = 'Could not load';
    element('pairing-detail').textContent = 'Phone app did not start; no connection was attempted.';
    element('connection-badge').textContent = 'App not loaded';
    element('connection-badge').setAttribute('data-state', 'error');
    element('sender-title').textContent = 'The phone controls could not load';
    element('status-message').textContent = message;
    element('permission-note').textContent = 'Sensor access has not been requested. Reload, or reopen the complete pairing link in Chrome on Android or Safari on iPhone.';
    element('reload-phone').hidden = false;
  }
  window.imuPhoneStartup = { ready: ready };
  function init() {
    element('reload-phone').addEventListener('click', function () { location.reload(); });
    if (hasStarted()) { ready(); return; }
    timer = setTimeout(function () {
      fail('Loading took too long. Check internet access and try Reload page. If it still fails, open the complete pairing link in your phone’s full browser.');
    }, 10000);
  }
  window.addEventListener('error', function (event) {
    var source = event.target && event.target.src || event.filename || '';
    if (/\/phone\.js(?:\?|$)/.test(source)) {
      fail('This browser could not load or run the phone controls. Try Reload page, or open the complete pairing link in Chrome on Android or Safari on iPhone.');
    }
  }, true);
  window.addEventListener('unhandledrejection', function () {
    fail('The phone controls could not start. Try Reload page, or scan a fresh pairing code in your phone’s full browser.');
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}());
