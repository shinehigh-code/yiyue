const { App, sleep, ROOT } = require('./cdp');
const path = require('path');
(async () => {
  const app = new App();
  try {
    await app.launch();
    // 导入一本短篇 TXT：两章，每章两句
    const txt = '第一章 起点\n这是第一章的第一句话。这是第一章的第二句话。\n第二章 继续\n这是第二章的第一句话。这是第二章的第二句话。\n';
    await app.eval(`(async()=>{ const y=window.__yiyue; await y.handleFiles([new File([${JSON.stringify(txt)}], '听书测试.txt')]); })()`);
    await sleep(600);
    console.log('books:', await app.eval(`window.__yiyue.state.all.map(b=>b.title+':'+b.toc.length).join(', ')`));
    await app.eval(`(async()=>{ const y=window.__yiyue; const b=y.state.all.find(x=>x.title==='听书测试'); await y.openBook(b.id); y.setUI(true); })()`);
    await sleep(500);
    await app.eval(`window.__yiyue.ttsSetRate(2.0, false)`);

    // 打开面板 → 切到本地语音
    await app.eval(`document.querySelector('[data-act="tts"]').click()`);
    await app.waitFor(`window.__yiyue.TTS.ready || window.__yiyue.TTS.on`, 10000);
    // 先停止朗读，只保留面板测试
    await sleep(300);
    await app.eval(`document.querySelector('#ttsVoice').click()`);
    await app.waitFor(`document.querySelector('#sheet').classList.contains('on') && !!document.querySelector('#ttsTabs')`);
    await app.eval(`document.querySelector('#ttsTabs button[data-e="sapi"]').click()`);
    await app.waitFor(`document.querySelector('#sheet').classList.contains('on') && !!document.querySelector('#ttsVList') && document.querySelectorAll('#ttsVList .tts-v').length > 0`, 12000);
    await sleep(400);
    console.log('sapi panel:', await app.eval(`JSON.stringify({rows:[...document.querySelectorAll('#ttsVList .tts-v')].map(x=>x.dataset.n), tabs:[...document.querySelectorAll('#ttsTabs button')].map(b=>b.textContent+(b.classList.contains('on')?'*':'')), cfg:window.__yiyue.TTSBridge.config(), bar:document.querySelector('#ttsSpd').textContent, chip:document.querySelector('#ttsVoice').textContent})`));
    await app.screenshot(path.join(ROOT, 'work', 'shot-panel-sapi.png'));

    // 试听
    await app.eval(`document.querySelector('#ttsVList .pv').click()`);
    await app.waitFor(`window.__yiyue.TTSAudio.previewing && window.__yiyue.TTSAudio.previewEl.src.startsWith('data:audio/wav')`, 10000);
    await sleep(500);
    console.log('preview:', await app.eval(`JSON.stringify({previewing:window.__yiyue.TTSAudio.previewing, mime:window.__yiyue.TTSAudio.previewEl.src.slice(0,22), t:window.__yiyue.TTSAudio.previewEl.currentTime})`));
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(150);

    // 从头用本地语音播放
    if (await app.eval(`window.__yiyue.TTS.on`)) await app.eval(`window.__yiyue.ttsStop(true)`);
    await app.eval(`window.__yiyue.ttsStart(0, 0)`);
    await app.waitFor(`(()=>{ const a=window.__yiyue.TTSAudio; return a.curId && !a.el.paused; })()`, 12000);
    await sleep(300);
    console.log('sapi playing:', await app.eval(`JSON.stringify({cur:window.__yiyue.TTS.cur, curSent:window.__yiyue.TTS.curSent, curId:window.__yiyue.TTSAudio.curId, src:window.__yiyue.TTSAudio.el.src.slice(0,22), t:window.__yiyue.TTSAudio.el.currentTime})`));
    await app.screenshot(path.join(ROOT, 'work', 'shot-sapi-reading.png'));

    // 下一句跳转
    const pos0 = await app.eval(`JSON.stringify([window.__yiyue.TTS.cur, window.__yiyue.TTS.curSent])`);
    await app.eval(`document.querySelector('#ttsNext').click()`);
    await app.waitFor(`window.__yiyue.TTSAudio.curId && window.__yiyue.TTSAudio.curId !== ${JSON.stringify(await app.eval(`window.__yiyue.TTSAudio.curId`))}`, 10000);
    await sleep(300);
    console.log('next sentence:', pos0, '->', await app.eval(`JSON.stringify([window.__yiyue.TTS.cur, window.__yiyue.TTS.curSent, window.__yiyue.TTSAudio.curId])`));

    // 上一句
    await app.eval(`document.querySelector('#ttsPrev').click()`);
    await sleep(800);
    console.log('prev sentence:', await app.eval(`JSON.stringify([window.__yiyue.TTS.cur, window.__yiyue.TTS.curSent, window.__yiyue.TTSAudio.curId])`));

    // 定时 1 分钟后暂停（把截止时间改到 1.2 秒后触发）
    await app.eval(`document.querySelector('#ttsVoice').click()`);
    await app.waitFor(`!!document.querySelector('#ttsTimers')`);
    await app.eval(`document.querySelector('#ttsTimers button[data-sleep="15"]').click()`);
    await sleep(200);
    console.log('sleep set:', await app.eval(`JSON.stringify({mode:window.__yiyue.TTS.sleepMode, min:window.__yiyue.TTS.sleepSetMin, txt:document.querySelector('#ttsSleepNow').textContent, bar:document.querySelector('#ttsSpd').textContent, active:document.querySelector('#ttsTimers button.on') && document.querySelector('#ttsTimers button.on').textContent})`));
    await app.eval(`window.__yiyue.TTS.sleepAt = Date.now() + 1200`);
    await app.waitFor(`window.__yiyue.TTS.sleepMode === 'off' && window.__yiyue.TTS.paused === true`, 4000);
    console.log('sleep fired:', await app.eval(`JSON.stringify({paused:window.__yiyue.TTS.paused, audioPaused:window.__yiyue.TTSAudio.el.paused, bar:document.querySelector('#ttsSpd').textContent})`));
    await app.eval(`window.__yiyue.ttsStop(true)`);
    console.log('pageErrors', app.pageErrors);
  } catch (e) {
    console.error('SAPI PROBE FAILED', e);
    console.error(app.console.join('').slice(-1200));
    process.exitCode = 1;
  } finally {
    await app.close();
  }
})();
