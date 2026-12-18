const { App, sleep, ROOT } = require('./cdp');
const path = require('path');
(async () => {
  const app = new App();
  const t0 = Date.now();
  try {
    await app.launch();
    console.log('launched in', Date.now() - t0, 'ms');
    const info = await app.eval(`JSON.stringify({title:document.title, desktop:document.documentElement.classList.contains('desktop'), books: window.__yiyue.state.books.length, all:(window.__yiyue.state.all||[]).length, voices: JSON.parse(YiyueNative.ttsVoices()).length, state: YiyueNative.ttsState(), origin: location.origin})`);
    console.log('info', info);
    await sleep(600);
    await app.screenshot(path.join(ROOT, 'work', 'shot-shelf.png'));
    console.log('errors', app.pageErrors);
  } catch (e) {
    console.error('SMOKE FAILED', e);
    console.error(app.console.join('').slice(-3000));
    process.exitCode = 1;
  } finally {
    await app.close();
  }
})();
