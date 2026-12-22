// Кнопка «Завантажити для офлайну» та оновлення збереженої копії.
(() => {
  if (!('serviceWorker' in navigator) || !window.caches) return;

  const CACHE = 'gta6-offline';
  const abs = (path) => new URL(path, document.baseURI).href;
  const STATE = abs('__offline-state__');
  const mb = (bytes) => Math.round(bytes / 1048576);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  let box, text, button, check, checkRow;

  function buildUi() {
    box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));' +
      'max-width:380px;margin:0 auto;z-index:100000;background:#211829;color:#f3edf7;border:1px solid #5b4a6b;' +
      'border-radius:14px;padding:14px;font:14px/1.4 system-ui,sans-serif;box-shadow:0 8px 30px #0008';
    const close = document.createElement('button');
    close.textContent = '✕';
    close.setAttribute('aria-label', 'Закрити');
    close.style.cssText = 'float:right;background:none;border:0;color:inherit;font-size:16px;padding:0 0 8px 12px';
    close.onclick = () => box.remove();
    text = document.createElement('div');
    checkRow = document.createElement('label');
    checkRow.style.cssText = 'display:block;margin-top:8px';
    check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = true;
    button = document.createElement('button');
    button.style.cssText = 'margin-top:10px;width:100%;padding:10px;border:0;border-radius:9px;' +
      'background:#e8609a;color:#fff;font:600 15px system-ui,sans-serif';
    box.append(close, text, checkRow, button);
    document.body.append(box);
  }

  async function readState(cache) {
    const hit = await cache.match(STATE);
    return hit ? hit.json() : { files: {} };
  }

  const writeState = (cache, state) => cache.put(STATE, new Response(JSON.stringify(state)));

  async function download(manifest, withMedia) {
    button.disabled = true;
    check.disabled = true;
    let lock;
    try {
      lock = await navigator.wakeLock?.request('screen');
    } catch {}
    await navigator.storage?.persist?.();

    const cache = await caches.open(CACHE);
    const state = await readState(cache);
    const wanted = manifest.files.filter((f) => withMedia || !f.media);
    // index.html зберігаємо останнім: лише коли все інше вже на місці.
    const last = wanted.filter((f) => f.path === 'index.html');
    const total = wanted.reduce((sum, f) => sum + f.size, 0);
    let done = 0;
    let count = 0;

    async function save(file) {
      const url = abs(file.path);
      if (state.files[file.path] !== file.hash || !(await cache.match(url))) {
        const resp = await fetch(url, { cache: 'no-cache' });
        if (!resp.ok) throw new Error(`${resp.status} ${file.path}`);
        await cache.put(url, resp);
        state.files[file.path] = file.hash;
        if (++count % 25 === 0) await writeState(cache, state);
      }
      done += file.size;
      text.textContent = `Завантажую: ${mb(done)} з ${mb(total)} МБ. Не закривай застосунок.`;
    }

    try {
      const queue = wanted.filter((f) => f.path !== 'index.html');
      let failed = null;
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (queue.length && !failed) {
          try {
            await save(queue.shift());
          } catch (error) {
            failed = error;
          }
        }
      }));
      if (failed) throw failed;
      for (const file of last) await save(file);

      const keep = new Set([STATE, ...wanted.map((f) => abs(f.path))]);
      for (const req of await cache.keys()) {
        if (!keep.has(req.url)) await cache.delete(req);
      }
      state.files = Object.fromEntries(wanted.map((f) => [f.path, f.hash]));
      state.version = manifest.version;
      state.media = withMedia;
      await writeState(cache, state);
      text.textContent = 'Готово. Тепер карта працює без інтернету.';
      checkRow.remove();
      button.textContent = 'Відкрити';
      button.disabled = false;
      button.onclick = () => location.reload();
    } catch (error) {
      await writeState(cache, state).catch(() => {});
      text.textContent = error.name === 'QuotaExceededError'
        ? 'Не вистачає місця на телефоні. Звільни пам’ять або прибери галочку зі скриншотами.'
        : `Не вдалося завантажити (${error.message}). Натисни ще раз, продовжиться з того ж місця.`;
      button.textContent = 'Продовжити';
      button.disabled = false;
      check.disabled = false;
    } finally {
      lock?.release().catch(() => {});
    }
  }

  async function start() {
    await navigator.serviceWorker.register(abs('sw.js'));
    await navigator.serviceWorker.ready;

    const resp = await fetch(abs('offline-manifest.json'), { cache: 'no-store' });
    if (!resp.ok) return;
    const manifest = await resp.json();
    const state = await readState(await caches.open(CACHE));
    if (state.version === manifest.version) return;

    buildUi();
    const size = (media) => manifest.files.filter((f) => !!f.media === media).reduce((s, f) => s + f.size, 0);

    // На iPhone іконка з екрана має окреме сховище, тому качати треба вже з неї.
    if (ios && !standalone) {
      text.textContent = 'Спочатку додай карту на екран: кнопка «Поділитися» → «На Початковий екран». ' +
        'Потім відкрий її з іконки й там завантаж для офлайну.';
      button.remove();
      return;
    }

    const update = !!state.version;
    text.textContent = update
      ? 'Є оновлення карти. Завантажаться тільки змінені файли.'
      : `Щоб працювало без інтернету, завантаж карту (${mb(size(false))} МБ). Краще через Wi-Fi.`;
    check.checked = update ? state.media : true;
    checkRow.append(check, ` разом зі скриншотами місць (+${mb(size(true))} МБ)`);
    button.textContent = update ? 'Оновити' : 'Завантажити для офлайну';
    button.onclick = () => download(manifest, check.checked);
  }

  addEventListener('load', () => start().catch(() => {}));
})();
