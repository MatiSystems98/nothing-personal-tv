'use strict';
var ticket = null, timer = null, busy = false, delivered = false;
var statusText = document.getElementById('status');
var retry = document.getElementById('retry');
async function post(path, body) {
  var controller = new AbortController();
  var timeout = setTimeout(function () { controller.abort(); }, 10000);
  try {
    var response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal: controller.signal });
    var value = await response.json();
    if (!response.ok) { var error = new Error(value.error || 'Usługa jest niedostępna.'); error.status = response.status; throw error; }
    return value;
  } finally { clearTimeout(timeout); }
}
async function create() {
  if (busy) return;
  clearTimeout(timer); ticket = null; delivered = false; busy = true; retry.disabled = true;
  document.getElementById('open').hidden = true;
  document.getElementById('qr').hidden = true;
  document.getElementById('code').textContent = '··· ···';
  document.getElementById('time').textContent = '';
  statusText.textContent = 'Przygotowuję kod…';
  try {
    ticket = await post('/api/create', {});
    document.getElementById('code').textContent = ticket.code;
    document.getElementById('qr').src = ticket.qr;
    document.getElementById('qr').hidden = false;
    statusText.textContent = 'Czekam na telefon hosta.';
    timer = setTimeout(poll, 1500);
  } catch (error) { statusText.textContent = 'Nie udało się pobrać kodu. Sprawdź internet i wybierz „Nowy kod”.'; }
  finally { busy = false; retry.disabled = false; }
}
async function poll() {
  if (!ticket || delivered || busy) return;
  if (Date.now() >= ticket.expiresAt) { statusText.textContent = 'Kod wygasł. Wybierz „Nowy kod”.'; return; }
  busy = true; retry.disabled = true;
  try {
    var result = await post('/api/status', { id: ticket.id, viewerToken: ticket.viewerToken });
    if (result.state === 'paired') {
      // The service only returns a validated private HTTP public-display URL.
      delivered = true;
      var link = document.getElementById('open');
      link.href = result.target; link.hidden = false;
      statusText.textContent = 'Otwieram lobby w sieci lokalnej… Jeśli TV zapyta o dostęp do sieci, zezwól.';
      window.location.assign(result.target);
    } else { statusText.textContent = 'Czekam na telefon hosta.'; }
  } catch (error) {
    if (error.status === 410) { ticket = null; statusText.textContent = error.message; }
    else statusText.textContent = 'Czekam na internet. Ponawiam połączenie…';
  } finally {
    busy = false; retry.disabled = false;
    if (ticket && !delivered) timer = setTimeout(poll, 2000);
  }
}
retry.addEventListener('click', create);
setInterval(function () { if (ticket && !delivered) document.getElementById('time').textContent = 'Kod ważny jeszcze ' + Math.max(0, Math.ceil((ticket.expiresAt - Date.now()) / 1000)) + ' s'; }, 1000);
if (window.location.pathname === '/pair') {
  // QR is intended for the in-app scanner. A normal camera must not create another TV ticket.
  document.getElementById('pairing').hidden = true; retry.hidden = true;
  statusText.textContent = 'Otwórz aplikację hosta → Zaproś / Podłącz TV → Podłącz TV. Zeskanuj kod QR z telewizora w aplikacji albo wpisz kod widoczny na TV.';
  history.replaceState(null, '', '/pair');
} else create();
