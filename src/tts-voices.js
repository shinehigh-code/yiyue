'use strict';

// 微软 Edge 朗读（Read Aloud）可用的中文神经语音清单。
// name 统一采用 "engine:voiceId" 形式，前端只认 name，主进程据此判断引擎与音色。
const EDGE_VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓', desc: '温暖自然女声 · 默认推荐', lang: '普通话', gender: 'female' },
  { id: 'zh-CN-XiaoyiNeural', label: '晓伊', desc: '活泼年轻女声', lang: '普通话', gender: 'female' },
  { id: 'zh-CN-YunxiNeural', label: '云希', desc: '清朗男声 · 适合小说', lang: '普通话', gender: 'male' },
  { id: 'zh-CN-YunjianNeural', label: '云健', desc: '沉稳男声 · 适合旁白', lang: '普通话', gender: 'male' },
  { id: 'zh-CN-YunyangNeural', label: '云扬', desc: '专业新闻男声', lang: '普通话', gender: 'male' },
  { id: 'zh-CN-YunxiaNeural', label: '云夏', desc: '少年音 · 轻快', lang: '普通话', gender: 'male' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北', desc: '东北方言女声', lang: '普通话 · 方言', gender: 'female' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮', desc: '陕西方言女声', lang: '普通话 · 方言', gender: 'female' },
  { id: 'zh-HK-HiuGaaiNeural', label: '曉佳', desc: '粤语女声 · 自然', lang: '粤语', gender: 'female' },
  { id: 'zh-HK-HiuMaanNeural', label: '曉曼', desc: '粤语女声 · 柔和', lang: '粤语', gender: 'female' },
  { id: 'zh-HK-WanLungNeural', label: '雲龍', desc: '粤语男声', lang: '粤语', gender: 'male' },
  { id: 'zh-TW-HsiaoChenNeural', label: '曉臻', desc: '台湾女声 · 清新', lang: '国语', gender: 'female' },
  { id: 'zh-TW-HsiaoYuNeural', label: '曉雨', desc: '台湾女声 · 温柔', lang: '国语', gender: 'female' },
  { id: 'zh-TW-YunJheNeural', label: '雲哲', desc: '台湾男声', lang: '国语', gender: 'male' }
];

const EDGE_DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';

const SAPI_LABELS = [
  [/huihui/i, '慧慧', '系统离线女声 · 中文（简体）'],
  [/kangkang/i, '康康', '系统离线男声 · 中文（简体）'],
  [/yaoyao/i, '瑶瑶', '系统离线女声 · 中文（简体）'],
  [/zira/i, 'Zira', '系统离线女声 · 英语（美国）'],
  [/david/i, 'David', '系统离线男声 · 英语（美国）'],
  [/mark/i, 'Mark', '系统离线男声 · 英语（美国）']
];

function edgeVoices() {
  return EDGE_VOICES.map(v => ({
    name: 'edge:' + v.id,
    engine: 'edge',
    voice: v.id,
    label: v.label,
    desc: v.desc,
    lang: v.lang,
    gender: v.gender,
    net: true,
    quality: 'neural'
  }));
}

function sapiVoiceMeta(raw) {
  const name = String((raw && raw.name) || '').trim();
  if (!name) return null;
  const culture = String((raw && raw.culture) || '');
  const hit = SAPI_LABELS.find(x => x[0].test(name));
  let label = hit ? hit[1] : name.replace(/^Microsoft\s+/i, '').replace(/\s+Desktop$/i, '');
  let desc;
  if (hit) {
    desc = hit[2];
    if (culture && !/^zh/i.test(culture) && /^zh/i.test(String(raw.desc || ''))) {
      desc = '系统离线语音';
    }
  } else {
    const lang = /^zh/i.test(culture) ? '中文' : /^en/i.test(culture) ? '英语' : culture || '其他语言';
    desc = '系统离线语音 · ' + lang;
  }
  if (culture && !/^zh/i.test(culture)) desc += '（朗读中文效果有限）';
  return {
    name: 'sapi:' + name,
    engine: 'sapi',
    voice: name,
    label,
    desc,
    lang: culture || '未知',
    gender: String((raw && raw.gender) || '').toLowerCase(),
    net: false,
    quality: 'system',
    culture
  };
}

module.exports = { EDGE_VOICES, EDGE_DEFAULT_VOICE, edgeVoices, sapiVoiceMeta };
