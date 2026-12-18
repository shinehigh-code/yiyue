// 听书选位界面（文章全文 → 点选从哪读）端到端探针
const { App, sleep, ROOT } = require('./cdp');
const path = require('path');

const txt = [
  '第一章 起点',
  '这是第一章的第一段。它有两句话。',
  '这是第一章的第二段，用来测试点击段落定位。第三句在这里。',
  '第二章 继续',
  '这是第二章的第一段。同样有两句。',
  '这是第二章的第二段，结尾。',
  '第三章 尾声',
  '这是第三章唯一的一段。全书结束。'
].join('\n');

(async () => {
  const app = new App();
  let failed = 0;
  const check = (name, cond, extra) => {
    console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : ''));
    if (!cond) failed++;
  };
  try {
    await app.launch();
    await app.eval(`(async()=>{ const y=window.__yiyue; await y.handleFiles([new File([${JSON.stringify(txt)}], '选位测试.txt')]); })()`);
    await sleep(500);
    await app.eval(`(async()=>{ const y=window.__yiyue; const b=y.state.all.find(x=>x.title==='选位测试'); await y.openBook(b.id); y.setUI(true); })()`);
    await sleep(400);
    await app.eval(`window.__yiyue.ttsSetRate(2.0, false)`);

    // 1) 点底部「朗读」：先弹文章选位界面，不直接开念
    await app.eval(`document.querySelector('[data-act="tts"]').click()`);
    await app.waitFor(`document.querySelector('#sheet').classList.contains('on') && !!document.querySelector('#ttsPickList')`, 4000);
    await sleep(350);
    console.log('picker open:', await app.eval(`JSON.stringify({
      title: document.querySelector('#sheetTitle').textContent,
      on: window.__yiyue.TTS.on,
      ch: document.querySelector('.tts-pk-title').textContent,
      pg: document.querySelector('.tts-pk-pg').textContent,
      n: document.querySelectorAll('#ttsPickList .tts-pk-item').length,
      cur: (document.querySelector('.tts-pk-item.cur')||{dataset:{}}).dataset.i,
      badge: (document.querySelector('.tts-pk-badge')||{}).textContent,
      prevDis: document.querySelector('#ttsPickPrev').disabled,
      nextDis: document.querySelector('#ttsPickNext').disabled,
      foot: document.querySelector('#ttsPickView').textContent,
      nSent: [...document.querySelectorAll('.tts-pk-sbtn')].map(b=>b.textContent)
    })`) );
    check('点朗读先弹出选位界面且未开念', await app.eval(`document.querySelector('#sheet').classList.contains('on') && !window.__yiyue.TTS.on`));
    check('选位界面列出 3 章中的第 1 章 3 段（含章标题）', await app.eval(`document.querySelectorAll('#ttsPickList .tts-pk-item').length === 3 && document.querySelector('#ttsPickList .tts-pk-item .tts-pk-tx').textContent === '第一章 起点'`));
    check('首章「上一章」禁用、「下一章」可用', await app.eval(`document.querySelector('#ttsPickPrev').disabled && !document.querySelector('#ttsPickNext').disabled`));
    check('第一段被标为当前位置（未开念）', await app.eval(`(document.querySelector('.tts-pk-item.cur')||{dataset:{}}).dataset.i === '0' && document.querySelector('.tts-pk-badge').textContent === '当前位置'`));
    await app.screenshot(path.join(ROOT, 'work', 'shot-pick.png'));

    // 2) 展开「选句」并只截 UI 看效果
    await app.eval(`document.querySelector('#ttsPickList .tts-pk-item[data-i="1"] .tts-pk-sbtn').click()`);
    await sleep(200);
    console.log('sent expanded:', await app.eval(`JSON.stringify({
      visible: !document.querySelector('#ttsPickList .tts-pk-item[data-i="1"] .tts-pk-sents').hidden,
      sents: [...document.querySelectorAll('#ttsPickList .tts-pk-item[data-i="1"] .tts-pk-sent')].map(x=>x.textContent.slice(0,6)),
      btn: document.querySelector('#ttsPickList .tts-pk-item[data-i="1"] .tts-pk-sbtn').textContent
    })`));
    check('「选句」可展开具体句子', await app.eval(`!document.querySelector('#ttsPickList .tts-pk-item[data-i="1"] .tts-pk-sents').hidden && document.querySelectorAll('#ttsPickList .tts-pk-item[data-i="1"] .tts-pk-sent').length === 2`));
    await app.screenshot(path.join(ROOT, 'work', 'shot-pick-sents.png'));

    // 3) 点第 1 章第 2 段的第 2 句 → 从那句开始读
    await app.eval(`document.querySelector('#ttsPickList .tts-pk-item[data-i="1"] .tts-pk-sent[data-k="1"]').click()`);
    await app.waitFor(`window.__yiyue.TTS.on && window.__yiyue.TTSAudio.curId && !window.__yiyue.TTSAudio.el.paused`, 25000);
    await sleep(300);
    const pos1 = await app.eval(`JSON.stringify({cur:window.__yiyue.TTS.cur, sent:window.__yiyue.TTS.curSent, ch:window.__yiyue.TTS.chIdx, sheetOn:document.querySelector('#sheet').classList.contains('on'), bar:document.querySelector('#ttsbar').classList.contains('on')})`);
    console.log('started from picked sentence:', pos1);
    check('点选句子后从该段该句开始朗读', await app.eval(`window.__yiyue.TTS.cur === 1 && window.__yiyue.TTS.curSent === 1 && window.__yiyue.TTS.chIdx === 0 && !document.querySelector('#sheet').classList.contains('on')`));
    await app.screenshot(path.join(ROOT, 'work', 'shot-pick-reading.png'));

    // 4) 控制条上的「选段」按钮：再次打开选位界面，当前朗读段被标出
    await app.eval(`document.querySelector('#ttsPick').click()`);
    await app.waitFor(`document.querySelector('#sheet').classList.contains('on') && !!document.querySelector('#ttsPickList')`, 3000);
    await sleep(300);
    console.log('reopen while on:', await app.eval(`JSON.stringify({cur:document.querySelector('.tts-pk-item.cur').dataset.i, badge:document.querySelector('.tts-pk-badge').textContent, curId:window.__yiyue.TTSAudio.curId})`));
    check('听书中点「选段」重开面板并标出正在朗读的段', await app.eval(`document.querySelector('.tts-pk-item.cur').dataset.i === '1' && document.querySelector('.tts-pk-badge').textContent === '正在朗读'`));
    await app.screenshot(path.join(ROOT, 'work', 'shot-pick-onair.png'));

    // 暂停后再做查找 / 翻章测试，避免朗读自动跨章让断言不稳定
    await app.eval(`document.querySelector('#ttsToggle').click()`);
    await app.waitFor(`window.__yiyue.TTS.paused === true`, 3000);

    // 5) 章内查找
    await app.eval(`(()=>{ const q=document.querySelector('#ttsPickQ'); q.value='第二段'; q.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await sleep(150);
    console.log('search:', await app.eval(`JSON.stringify({cnt:document.querySelector('#ttsPickCnt').textContent, vis:[...document.querySelectorAll('#ttsPickList .tts-pk-item')].filter(x=>!x.hidden).map(x=>x.dataset.i)})`));
    check('选位界面支持本章正文查找', await app.eval(`document.querySelector('#ttsPickCnt').textContent === '找到 1 段' && [...document.querySelectorAll('#ttsPickList .tts-pk-item')].filter(x=>!x.hidden).length === 1`));
    await app.eval(`(()=>{ const q=document.querySelector('#ttsPickQ'); q.value='不存在的字眼'; q.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await sleep(120);
    check('查不到时给出空态提示', await app.eval(`!document.querySelector('#ttsPickEmpty').hidden`));
    await app.eval(`(()=>{ const q=document.querySelector('#ttsPickQ'); q.value=''; q.dispatchEvent(new Event('input',{bubbles:true})); })()`);

    // 6) 翻到下一章，选第 2 章第 1 段 → 跳章续读
    await app.eval(`document.querySelector('#ttsPickNext').click()`);
    await app.waitFor(`document.querySelector('.tts-pk-title') && document.querySelector('.tts-pk-title').textContent.indexOf('第二章') >= 0`, 3000);
    await sleep(250);
    console.log('next chapter:', await app.eval(`JSON.stringify({title:document.querySelector('.tts-pk-title').textContent, pg:document.querySelector('.tts-pk-pg').textContent, n:document.querySelectorAll('#ttsPickList .tts-pk-item').length, prev:document.querySelector('#ttsPickPrev').disabled, next:document.querySelector('#ttsPickNext').disabled, cur:document.querySelectorAll('.tts-pk-item.cur').length})`));
    check('选位界面可翻到下一章，且当前章不再有朗读高亮', await app.eval(`document.querySelector('.tts-pk-title').textContent === '第二章 继续' && document.querySelectorAll('#ttsPickList .tts-pk-item').length === 3 && document.querySelector('#ttsPickList .tts-pk-item .tts-pk-tx').textContent === '第二章 继续' && !document.querySelector('#ttsPickPrev').disabled && !document.querySelector('#ttsPickNext').disabled && document.querySelectorAll('.tts-pk-item.cur').length === 0`));
    await app.screenshot(path.join(ROOT, 'work', 'shot-pick-ch2.png'));
    const para2 = await app.eval(`JSON.stringify(window.__yiyue.ttsCollect().map(p=>p.ch+'|'+p.text))`);
    console.log('collected:', para2);
    await app.eval(`document.querySelectorAll('#ttsPickList .tts-pk-item')[1].click()`);
    await sleep(900);
    console.log('jump to ch2:', await app.eval(`JSON.stringify({cur:window.__yiyue.TTS.cur, ch:window.__yiyue.TTS.chIdx, text:window.__yiyue.TTS.paras[window.__yiyue.TTS.cur].text, bar:document.querySelector('#ttsCh').textContent, audioId:window.__yiyue.TTSAudio.curId, paused:window.__yiyue.TTS.paused})`));
    check('点选第二章段落：朗读跳到第二章第一段', await app.eval(`window.__yiyue.TTS.chIdx === 1 && window.__yiyue.TTS.paras[window.__yiyue.TTS.cur].text.indexOf('这是第二章的第一段') === 0 && document.querySelector('#ttsCh').textContent === '第二章 继续' && window.__yiyue.TTS.paused === false`));
    await app.waitFor(`window.__yiyue.TTSAudio.curId && !window.__yiyue.TTSAudio.el.paused`, 12000);
    check('跳章后新队列正常出声', await app.eval(`window.__yiyue.TTS.on && !window.__yiyue.TTS.paused && window.__yiyue.TTSAudio.curId.length > 0`));

    // 7) 连续朗读自动跨章：等第二章读完 → 自动进第三章
    await app.waitFor(`window.__yiyue.TTS.chIdx === 2 && window.__yiyue.TTS.paras[window.__yiyue.TTS.cur] && window.__yiyue.TTS.paras[window.__yiyue.TTS.cur].text.indexOf('这是第三章唯一的一段') === 0`, 30000);
    await sleep(300);
    console.log('auto next chapter:', await app.eval(`JSON.stringify({ch:window.__yiyue.TTS.chIdx, cur:window.__yiyue.TTS.cur, text:window.__yiyue.TTS.paras[window.__yiyue.TTS.cur].text, ch3:window.__yiyue.ttsCollect().filter(p=>p.ch===2).map(p=>p.text), bar:document.querySelector('#ttsCh').textContent, on:window.__yiyue.TTS.on})`));
    check('本地多章书读完本章自动接下一章（新章从章标题开始读）', await app.eval(`window.__yiyue.TTS.chIdx === 2 && window.__yiyue.TTS.paras[window.__yiyue.TTS.cur].text.indexOf('这是第三章唯一的一段') === 0 && window.__yiyue.TTS.on && (()=>{ const ps=window.__yiyue.ttsCollect().filter(p=>p.ch===2); return ps.length === 2 && ps[0].head === true && ps[0].text === '第三章 尾声'; })()`));

    // 8) 第三章（最后一章）：下一章按钮应禁用；读完全书提示并停止
    await app.eval(`document.querySelector('#ttsPick').click()`);
    await app.waitFor(`!!document.querySelector('#ttsPickList')`, 3000);
    await sleep(250);
    console.log('last chapter picker:', await app.eval(`JSON.stringify({title:document.querySelector('.tts-pk-title').textContent, prev:document.querySelector('#ttsPickPrev').disabled, next:document.querySelector('#ttsPickNext').disabled, cur:document.querySelector('.tts-pk-item.cur').dataset.i})`));
    check('最后一章：下一章禁用、上一章可用、正在朗读段高亮', await app.eval(`document.querySelector('.tts-pk-title').textContent === '第三章 尾声' && document.querySelector('#ttsPickNext').disabled && !document.querySelector('#ttsPickPrev').disabled && document.querySelector('.tts-pk-badge').textContent === '正在朗读'`));
    await app.eval(`window.__yiyue.closeSheet()`);
    await app.waitFor(`!window.__yiyue.TTS.on`, 30000);
    console.log('end of book:', await app.eval(`JSON.stringify({on:window.__yiyue.TTS.on, bar:document.querySelector('#ttsbar').classList.contains('on'), toast:document.querySelector('#toast').textContent})`));
    check('全书读完后自动停止并提示', await app.eval(`!window.__yiyue.TTS.on && document.querySelector('#toast').textContent.indexOf('全书读完') >= 0`));

    console.log('pageErrors:', JSON.stringify(app.pageErrors));
    console.log(failed ? ('FAILED ' + failed) : 'ALL PASS');
    if (failed || app.pageErrors.length) process.exitCode = 1;
  } catch (e) {
    console.error('PICK PROBE FAILED', e);
    console.error(app.console.join('').slice(-1500));
    process.exitCode = 1;
  } finally {
    await app.close();
  }
})();
