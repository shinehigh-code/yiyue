const { App, sleep, ROOT } = require('./cdp');
const path = require('path');
(async () => {
  const app = new App();
  try {
    await app.launch();
    await app.eval(`(async()=>{ const y=window.__yiyue; await y.openBook(y.state.all.find(b=>/使用说明/.test(b.title)).id); y.setUI(true); })()`);
    await sleep(700);
    await app.screenshot(path.join(ROOT, 'work', 'shot-reader.png'));
    console.log('reader title:', await app.eval(`document.querySelector('#tbTitle').textContent + ' / paras=' + document.querySelectorAll('#content p').length`));

    await app.eval(`window.__yiyue.ttsStart(1, 0)`);
    await app.waitFor(`(()=>{ const a=window.__yiyue.TTSAudio; return !!(a && a.curId && a.el && !a.el.paused); })()`, 20000);
    await sleep(900);
    console.log('playing:', await app.eval(`JSON.stringify({cur:window.__yiyue.TTS.cur, curSent:window.__yiyue.TTS.curSent, curId:window.__yiyue.TTSAudio.curId, t:window.__yiyue.TTSAudio.el.currentTime, paused:window.__yiyue.TTSAudio.el.paused, bar:document.querySelector('#ttsSpd').textContent, title:document.querySelector('#ttsCh').textContent})`));
    await app.screenshot(path.join(ROOT, 'work', 'shot-reading.png'));

    await app.eval(`document.querySelector('#ttsVoice').click()`);
    await app.waitFor(`document.querySelector('#sheet').classList.contains('on') && !!document.querySelector('#ttsVList')`);
    await sleep(300);
    await app.screenshot(path.join(ROOT, 'work', 'shot-voice-panel.png'));
    console.log('panel:', await app.eval(`JSON.stringify({title:document.querySelector('#sheetTitle').textContent, rows:document.querySelectorAll('#ttsVList .tts-v').length, rate:document.querySelector('#ttsRateV').textContent, tabs:[...document.querySelectorAll('#ttsTabs button')].map(b=>b.textContent+(b.classList.contains('on')?'*':''))})`));

    // 关闭面板，暂停
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(150);
    const before = await app.eval(`window.__yiyue.TTSAudio.el.currentTime`);
    await app.eval(`document.querySelector('#ttsToggle').click()`);
    await sleep(600);
    console.log('paused:', await app.eval(`JSON.stringify({paused:window.__yiyue.TTS.paused, audioPaused:window.__yiyue.TTSAudio.el.paused, t:window.__yiyue.TTSAudio.el.currentTime})`), 'before', before);
    await app.eval(`document.querySelector('#ttsToggle').click()`);
    await sleep(700);
    console.log('resumed:', await app.eval(`JSON.stringify({paused:window.__yiyue.TTS.paused, audioPaused:window.__yiyue.TTSAudio.el.paused, t:window.__yiyue.TTSAudio.el.currentTime, curId:window.__yiyue.TTSAudio.curId})`));
    await app.eval(`document.querySelector('#ttsExit').click()`);
    await sleep(300);
    console.log('stopped:', await app.eval(`JSON.stringify({on:window.__yiyue.TTS.on, cur:window.__yiyue.TTS.cur, bar:document.querySelector('#ttsbar').classList.contains('on'), audioId:window.__yiyue.TTSAudio.curId})`));
    console.log('pageErrors', app.pageErrors);
  } catch (e) {
    console.error('PROBE FAILED', e);
    console.error(app.console.join('').slice(-1500));
    process.exitCode = 1;
  } finally {
    await app.close();
  }
})();
