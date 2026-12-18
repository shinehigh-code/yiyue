package com.yiyue.reader;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.view.HapticFeedbackConstants;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 亿阅 —— WebView 外壳。
 * 页面通过自定义 https 源加载（而非 file://），这样 IndexedDB / localStorage
 * 才能拿到正常 origin 并持久化。
 */
public class MainActivity extends Activity {

    private static final String ORIGIN = "https://appassets.localhost";
    private static final int REQ_FILE = 0x51;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private Uri pendingImport;
    private boolean pageReady;
    private final Map<String, StringBuilder> writers = new HashMap<>();
    private final Map<String, String> writerNames = new HashMap<>();

    /* ---- 朗读引擎状态 ---- */
    private TextToSpeech tts;
    private volatile boolean ttsOk = false;      // 引擎可用
    private volatile boolean ttsTried = false;   // 已尝试初始化（避免重复建实例）
    private volatile String ttsErr = "";
    private volatile String ttsEngineName = "";  // 用户选定的引擎包名，空=系统默认（仅表示当前实际生效的引擎）
    private float ttsRate = 1.0f;
    private float ttsPitch = 1.0f;
    private String ttsVoiceName = "";            // 选定的音色，空=引擎默认
    private volatile TextToSpeech ttsPending = null; // 正在初始化的候选实例
    private volatile boolean ttsBusy = false;         // 正在初始化 / 切换引擎
    private volatile int ttsGen = 0;                  // 每次创建递增，用来丢弃旧回调
    private final Handler ttsHandler = new Handler(Looper.getMainLooper());
    private Bridge bridge;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);

        web = new WebView(this);
        setContentView(web);

        Window w = getWindow();
        w.setStatusBarColor(Color.parseColor("#F4F5F6"));
        w.setNavigationBarColor(Color.parseColor("#F4F5F6"));
        applyBarIcons(false);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);   // 文件选择器返回 content:// 需要它
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);              // 不跟随系统字号，避免版式被放大撑破
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setJavaScriptCanOpenWindowsAutomatically(false);

        web.setBackgroundColor(Color.parseColor("#F4F5F6"));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);

        // 关掉 WebView 自带的长按选中与上下文菜单，选择交给页面自己处理
        web.setLongClickable(false);
        web.setHapticFeedbackEnabled(false);   // 长按不再震动
        web.setOnLongClickListener(new View.OnLongClickListener() {
            @Override
            public boolean onLongClick(View v) {
                return true;   // 吞掉原生长按，避免弹出系统复制菜单
            }
        });

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (u == null || !ORIGIN.equals(u.getScheme() + "://" + u.getHost())) return null;
                String path = u.getPath();
                if (path == null || path.isEmpty() || "/".equals(path)) path = "/index.html";
                if (path.startsWith("/__import/")) {
                    File f = new File(new File(getCacheDir(), "import"), path.substring("/__import/".length()));
                    if (f.exists()) {
                        try {
                            return new WebResourceResponse(mimeOf(f.getName()), null, new FileInputStream(f));
                        } catch (Exception ignored) { }
                    }
                    return null;
                }
                try {
                    InputStream in = getAssets().open(path.substring(1));
                    WebResourceResponse r = new WebResourceResponse(mimeOf(path), "utf-8", in);
                    Map<String, String> h = new HashMap<String, String>();
                    h.put("Cache-Control", "no-store");
                    r.setResponseHeaders(h);
                    return r;
                } catch (IOException e) {
                    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                            new HashMap<String, String>(), new ByteArrayInputStream(new byte[0]));
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (u != null && ORIGIN.equals(u.getScheme() + "://" + u.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) { }
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb,
                                             FileChooserParams params) {
                if (fileCallback != null) {
                    fileCallback.onReceiveValue(null);
                    fileCallback = null;
                }
                fileCallback = cb;
                try {
                    Intent i = params.createIntent();
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    startActivityForResult(i, REQ_FILE);
                    return true;
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
            }
        });

        bridge = new Bridge();
        web.addJavascriptInterface(bridge, "YiyueNative");
        web.loadUrl(ORIGIN + "/index.html");
        handleIntent(getIntent());
    }

    private static String mimeOf(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".woff2")) return "font/woff2";
        return "text/plain";
    }

    private void applyBarIcons(boolean dark) {
        View dv = getWindow().getDecorView();
        int flags = dv.getSystemUiVisibility();
        if (Build.VERSION.SDK_INT >= 23) {
            if (dark) flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            else flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        }
        if (Build.VERSION.SDK_INT >= 26) {
            if (dark) flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            else flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        dv.setSystemUiVisibility(flags);
    }

    /** 页面切换主题时同步状态栏 / 导航栏 */
    public class Bridge {
        /* ---- 分块写文件：页面把文本分成若干段送过来，最后一次性落盘 ---- */
        @JavascriptInterface
        public String writeStart(String name) {
            String id = "w" + System.currentTimeMillis() + "_" + writers.size();
            writers.put(id, new StringBuilder());
            writerNames.put(id, sanitizeName(name));
            return id;
        }

        @JavascriptInterface
        public void writeChunk(String id, String text) {
            StringBuilder sb = writers.get(id);
            if (sb != null && text != null) sb.append(text);
        }

        @JavascriptInterface
        public String writeEnd(String id) {
            StringBuilder sb = writers.remove(id);
            String name = writerNames.remove(id);
            if (sb == null) return "err|没有内容";
            try {
                return "ok|" + saveText(name == null ? "亿阅导出.txt" : name, sb.toString());
            } catch (Exception e) {
                String msg = e.getMessage() == null ? "写入失败" : e.getMessage();
                return "err|" + msg;
            }
        }


        /** 抓取网页：异步执行，完成后回调页面 */
        @JavascriptInterface
        public void fetchPage(final String reqId, final String url) {
            new Thread(new Runnable() {
                public void run() {
                    String payload;
                    try {
                        payload = fetchJson(url);
                    } catch (Exception e) {
                        String msg = e.getMessage() == null ? "抓取失败" : e.getMessage();
                        payload = "{\"ok\":false,\"error\":" + JSONObject.quote(msg) + "}";
                    }
                    final String out = payload;
                    web.post(new Runnable() {
                        public void run() {
                            try {
                                web.evaluateJavascript("window.__net&&window.__net("
                                        + JSONObject.quote(reqId) + "," + JSONObject.quote(out) + ")", null);
                            } catch (Exception ignored) { }
                        }
                    });
                }
            }).start();
        }

        /** 抓取封面图：返回 base64，供页面显示网页书原封面 */
        @JavascriptInterface
        public void fetchImage(final String reqId, final String url, final String referer) {
            new Thread(new Runnable() {
                public void run() {
                    String payload;
                    try {
                        payload = fetchImageJson(url, referer);
                    } catch (Exception e) {
                        String msg = e.getMessage() == null ? "图片抓取失败" : e.getMessage();
                        payload = "{\"ok\":false,\"error\":" + JSONObject.quote(msg) + "}";
                    }
                    final String out = payload;
                    web.post(new Runnable() {
                        public void run() {
                            try {
                                web.evaluateJavascript("window.__netImage&&window.__netImage("
                                        + JSONObject.quote(reqId) + "," + JSONObject.quote(out) + ")", null);
                            } catch (Exception ignored) { }
                        }
                    });
                }
            }).start();
        }

        /* ============================================================
           朗读（TTS）：原生排队 + 回调驱动
           队列放在原生侧，切后台/锁屏时 JS 线程被挂起也不会断读；
           每句一个 utteranceId（"段落号:句号"），onStart 回传前端做高亮。
           ============================================================ */

        private void ttsEmit(final String ev, final String payload) {
            if (web == null) return;
            web.post(new Runnable() {
                public void run() {
                    try {
                        web.evaluateJavascript("window.__tts&&window.__tts("
                                + JSONObject.quote(ev) + "," + JSONObject.quote(payload) + ")", null);
                    } catch (Exception ignored) { }
                }
            });
        }

        /** 首次建引擎（可重复调用；正在初始化或已有实例时直接返回） */
        private void ttsBuild() {
            if (ttsTried || ttsBusy || tts != null) return;
            ttsTried = true;
            ttsErr = "";
            ttsStartCreate(ttsEngineName == null ? "" : ttsEngineName, 0);
        }

        /**
         * 创建新引擎实例：新实例初始化成功后才替换当前实例；失败按次数重试，
         * 并保留旧实例继续可用（不会出现切换一半把正在用的引擎关掉的情况）。
         * 每次创建递增 ttsGen，旧实例 / 过期 onInit 回调一律丢弃。
         */
        private void ttsStartCreate(final String engineName, final int attempt) {
            final int gen = ++ttsGen;
            ttsBusy = true;
            ttsErr = "";
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        TextToSpeech stale = ttsPending;
                        ttsPending = null;
                        if (stale != null) stale.shutdown();
                    } catch (Exception ignored) { }
                    if (gen != ttsGen) return;
                    final TextToSpeech[] box = new TextToSpeech[1];
                    TextToSpeech.OnInitListener listener = new TextToSpeech.OnInitListener() {
                        public void onInit(int status) {
                            if (gen != ttsGen) {
                                try { if (box[0] != null) box[0].shutdown(); } catch (Exception ignored) { }
                                return;
                            }
                            if (ttsPending == box[0]) ttsPending = null;
                            ttsOnInitDone(gen, engineName, attempt, box[0], status);
                        }
                    };
                    try {
                        TextToSpeech neu = engineName.length() > 0
                                ? new TextToSpeech(getApplicationContext(), listener, engineName)
                                : new TextToSpeech(getApplicationContext(), listener);
                        box[0] = neu;
                        if (gen != ttsGen) {
                            try { neu.shutdown(); } catch (Exception ignored) { }
                            return;
                        }
                        ttsPending = neu;
                        /* 看门狗：个别引擎既不回调也不报错，4 秒后按失败重试 */
                        ttsHandler.postDelayed(new Runnable() {
                            public void run() {
                                if (gen == ttsGen && ttsBusy && ttsPending == box[0]) {
                                    ttsOnInitDone(gen, engineName, attempt, box[0], TextToSpeech.ERROR);
                                }
                            }
                        }, 4000);
                    } catch (Exception e) {
                        ttsOnInitDone(gen, engineName, attempt, null, TextToSpeech.ERROR);
                    }
                }
            });
        }

        /** 新引擎初始化完成：成功替换；失败重试，若没有旧引擎可退回系统默认引擎 */
        private void ttsOnInitDone(final int gen, final String engineName, final int attempt,
                                   final TextToSpeech neu, final int status) {
            if (gen != ttsGen) {
                try { if (neu != null) neu.shutdown(); } catch (Exception ignored) { }
                return;
            }
            if (status != TextToSpeech.SUCCESS || neu == null) {
                try { if (neu != null) neu.shutdown(); } catch (Exception ignored) { }
                if (ttsPending == neu) ttsPending = null;
                if (attempt < 1) {
                    ttsHandler.postDelayed(new Runnable() {
                        public void run() {
                            if (gen == ttsGen) ttsStartCreate(engineName, attempt + 1);
                        }
                    }, 350);
                    return;
                }
                /* 指定引擎失败但当前没有可用旧引擎：退回系统默认引擎再试，避免听书彻底不可用 */
                if (tts == null && engineName != null && engineName.length() > 0) {
                    ttsStartCreate("", 0);
                    return;
                }
                ttsBusy = false;
                ttsErr = "引擎初始化失败（" + status + "）";
                if (tts == null) ttsOk = false;
                ttsEmit("fail", ttsErr);
                return;
            }
            String warn = "";
            try {
                int r = neu.setLanguage(Locale.CHINA);
                if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                    warn = "系统缺少中文语音包，请在系统设置里下载";
                }
            } catch (Exception ignored) { }
            try {
                neu.setSpeechRate(ttsRate);
                neu.setPitch(ttsPitch);
            } catch (Exception ignored) { }
            if (ttsVoiceName != null && ttsVoiceName.length() > 0) {
                try {
                    Set<Voice> vs = neu.getVoices();
                    if (vs != null) {
                        for (Voice v : vs) {
                            if (ttsVoiceName.equals(v.getName())) { neu.setVoice(v); break; }
                        }
                    }
                } catch (Exception ignored) { }
            }
            neu.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { if (gen == ttsGen) ttsEmit("start", id); }
                @Override public void onDone(String id) { if (gen == ttsGen) ttsEmit("done", id); }
                @Override public void onError(String id) { if (gen == ttsGen) ttsEmit("error", id); }
                @Override public void onStop(String id, boolean interrupted) {
                    if (gen == ttsGen) ttsEmit("stop", id == null ? "" : id);
                }
                @Override public void onRangeStart(String id, int start, int end, int frame) {
                    if (gen == ttsGen) ttsEmit("range", id + "|" + start + "|" + end);
                }
            });
            TextToSpeech old = tts;
            tts = neu;
            ttsPending = null;
            ttsBusy = false;
            ttsOk = true;
            ttsErr = "";
            ttsTried = true;
            ttsEngineName = engineName == null ? "" : engineName;
            if (old != null && old != neu) {
                try { old.shutdown(); } catch (Exception ignored) { }
            }
            ttsEmit("ready", warn);
        }

        private void ttsApplyVoice(String name) {
            if (tts == null || name == null || name.length() == 0) return;
            try {
                Set<Voice> vs = tts.getVoices();
                if (vs == null) return;
                for (Voice v : vs) {
                    if (name.equals(v.getName())) { tts.setVoice(v); return; }
                }
            } catch (Exception ignored) { }
        }

        /** 初始化/查询状态：ready | init | fail|原因 */
        @JavascriptInterface
        public String ttsState() {
            if (ttsBusy) return "init";
            if (ttsErr != null && ttsErr.length() > 0) {
                String e = ttsErr;
                if (ttsOk) ttsErr = "";   // 切换失败但旧引擎仍在：报一次失败，之后恢复可用
                return "fail|" + e;
            }
            if (ttsOk) return "ready";
            if (!ttsTried) { ttsBuild(); return "init"; }
            return "init";
        }

        /** 可用音色（只列中文）。返回 JSON 数组 */
        @JavascriptInterface
        public String ttsVoices() {
            ttsBuild();
            JSONArray out = new JSONArray();
            if (tts == null) return out.toString();
            try {
                Set<Voice> vs = tts.getVoices();
                if (vs == null) return out.toString();
                List<String> seen = new ArrayList<String>();
                for (Voice v : vs) {
                    Locale l = v.getLocale();
                    if (l == null || !"zh".equals(l.getLanguage())) continue;
                    String nm = v.getName();
                    if (nm == null || seen.contains(nm)) continue;
                    seen.add(nm);
                    JSONObject o = new JSONObject();
                    o.put("name", nm);
                    o.put("label", ttsVoiceLabel(nm, l));
                    o.put("net", v.isNetworkConnectionRequired());
                    o.put("quality", v.getQuality());
                    o.put("desc", v.isNetworkConnectionRequired() ? "在线语音" : "本地语音");
                    out.put(o);
                }
            } catch (Exception ignored) { }
            return out.toString();
        }

        /** 把 zh-cn-x-ccc-local 这类内部名翻成人话（Google TTS 的本地/在线与音色代号也一并显示） */
        private String ttsVoiceLabel(String name, Locale l) {
            String base = l.getDisplayName();
            String low = name.toLowerCase(Locale.ROOT);
            String tag = "";
            if (low.contains("female")) tag = "女声";
            else if (low.contains("male")) tag = "男声";
            else if (low.contains("#female")) tag = "女声";
            else if (low.contains("#male")) tag = "男声";
            boolean hq = low.contains("-x-") || low.contains("network");
            String via = "";
            if (low.contains("-network") || low.contains("network")) via = "在线";
            else if (low.contains("-local")) via = "本地";
            String variant = "";
            Matcher vm = Pattern.compile("-x-([a-z0-9]+)").matcher(low);
            if (vm.find()) variant = vm.group(1).toUpperCase(Locale.ROOT);
            String q = tag;
            if (q.length() == 0 && hq) q = "增强";
            StringBuilder sb = new StringBuilder();
            if (q.length() > 0) sb.append(q).append(" · ");
            sb.append(base);
            if (variant.length() > 0) sb.append(" · ").append(variant);
            if (via.length() > 0) sb.append(" · ").append(via);
            return sb.toString();
        }

        /** 系统里所有 TTS 引擎 */
        @JavascriptInterface
        public String ttsEngines() {
            ttsBuild();
            JSONArray out = new JSONArray();
            if (tts == null) return out.toString();
            try {
                for (TextToSpeech.EngineInfo e : tts.getEngines()) {
                    JSONObject o = new JSONObject();
                    o.put("name", e.name);
                    o.put("label", e.label);
                    out.put(o);
                }
            } catch (Exception ignored) { }
            return out.toString();
        }

        /** 当前实际使用的引擎包名（未显式选择时返回系统默认） */
        @JavascriptInterface
        public String ttsEngine() {
            if (ttsEngineName != null && ttsEngineName.length() > 0) return ttsEngineName;
            try {
                String d = android.provider.Settings.Secure.getString(
                        getContentResolver(), android.provider.Settings.Secure.TTS_DEFAULT_SYNTH);
                if (d != null) return d;
            } catch (Exception ignored) { }
            return "";
        }

        /** 切换引擎：先异步建新实例，成功才启用并关掉旧的，失败时旧引擎原样保留 */
        @JavascriptInterface
        public void ttsSetEngine(final String name) {
            final String target = name == null ? "" : name;
            try { if (tts != null) tts.stop(); } catch (Exception ignored) { }
            ttsErr = "";
            ttsTried = true;
            ttsStartCreate(target, 0);
        }

        /** 语速 / 音调 */
        @JavascriptInterface
        public void ttsTune(float rate, float pitch) {
            ttsRate = Math.max(0.4f, Math.min(2.5f, rate));
            ttsPitch = Math.max(0.5f, Math.min(1.8f, pitch));
            if (tts != null && ttsOk) {
                try { tts.setSpeechRate(ttsRate); tts.setPitch(ttsPitch); } catch (Exception ignored) { }
            }
        }

        @JavascriptInterface
        public void ttsSetVoice(String name) {
            ttsVoiceName = name == null ? "" : name;
            ttsApplyVoice(ttsVoiceName);
        }

        /**
         * 排队朗读。itemsJson = [["段:句","文本"], ...]
         * 用 QUEUE_FLUSH 清掉旧队列再整批入队，避免暂停后重复播。
         */
        @JavascriptInterface
        public void ttsPlay(String itemsJson) {
            ttsBuild();
            if (!ttsOk || tts == null) { ttsEmit("fail", ttsErr.length() > 0 ? ttsErr : "引擎未就绪"); return; }
            try {
                JSONArray arr = new JSONArray(itemsJson);
                tts.stop();
                try { tts.setSpeechRate(ttsRate); tts.setPitch(ttsPitch); } catch (Exception ignored) { }
                for (int i = 0; i < arr.length(); i++) {
                    JSONArray one = arr.getJSONArray(i);
                    String id = one.getString(0);
                    String text = one.getString(1);
                    if (text == null || text.trim().length() == 0) continue;
                    /* QUEUE_ADD 顺序入队；第一句用 ADD 而不是 FLUSH，因为上面已 stop 过 */
                    tts.speak(text, TextToSpeech.QUEUE_ADD, null, id);
                }
            } catch (Exception e) {
                ttsEmit("error", "队列解析失败");
            }
        }

        /** 立即停止（暂停也用这个：记住位置由前端负责） */
        @JavascriptInterface
        public void ttsStop() {
            try { if (tts != null) tts.stop(); } catch (Exception ignored) { }
        }

        /** 试听一句 */
        @JavascriptInterface
        public void ttsPreview(String text) {
            ttsBuild();
            if (!ttsOk || tts == null) return;
            try {
                tts.stop();
                tts.setSpeechRate(ttsRate);
                tts.setPitch(ttsPitch);
                tts.speak(text, TextToSpeech.QUEUE_ADD, null, "preview");
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public boolean ttsSpeaking() {
            try { return tts != null && tts.isSpeaking(); } catch (Exception e) { return false; }
        }

        /** 用系统浏览器/下载器打开外链（用于取离线语音包） */
        @JavascriptInterface
        public void openUrl(final String url) {
            if (url == null || url.length() == 0) return;
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                    } catch (Exception ignored) { }
                }
            });
        }

        /** 装完新引擎后重建实例，让 getVoices 能枚举到新音色 */
        @JavascriptInterface
        public void ttsRefresh() {
            ttsSetEngine(ttsEngineName);
        }

        /** 跳系统 TTS 设置（装语音包 / 换引擎） */
        @JavascriptInterface
        public void ttsSettings() {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        Intent i = new Intent("com.android.settings.TTS_SETTINGS");
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                    } catch (Exception e) {
                        try {
                            Intent i2 = new Intent(android.provider.Settings.ACTION_SETTINGS);
                            i2.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(i2);
                        } catch (Exception ignored) { }
                    }
                }
            });
        }

        /** 页面销毁时释放引擎与所有挂起的初始化回调 */
        private void ttsRelease() {
            ttsGen++;
            try { ttsHandler.removeCallbacksAndMessages(null); } catch (Exception ignored) { }
            try { if (ttsPending != null) ttsPending.shutdown(); } catch (Exception ignored) { }
            try { if (tts != null) { tts.stop(); tts.shutdown(); } } catch (Exception ignored) { }
            ttsPending = null;
            tts = null;
            ttsOk = false;
            ttsTried = false;
            ttsBusy = false;
            ttsErr = "";
        }

        /**
         * 触感反馈。参数是"强度档位"而不是硬时长：
         *   1~9   → 极轻（CLOCK_TICK）  用于全局按下、勾选
         *   10~15 → 轻击（VIRTUAL_KEY） 用于按钮、切换
         *   >=16  → 长按（LONG_PRESS）  用于长按菜单、进入私密空间
         *
         * 优先走 View.performHapticFeedback：这是系统/厂商调校过的马达波形，
         * 手感和系统原生一致，也比自己拼 createOneShot 更跟手；只有它返回 false
         * （个别 WebView 未启用触感）才退回到低幅短脉冲。
         * 全程不用满幅 255——那是"嗡一下"的硬震，手机上很难受。
         */
        @JavascriptInterface
        public void buzz(final int ms) {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        int kind;
                        if (ms >= 16) kind = HapticFeedbackConstants.LONG_PRESS;
                        else if (ms >= 10) kind = HapticFeedbackConstants.VIRTUAL_KEY;
                        else kind = HapticFeedbackConstants.CLOCK_TICK;

                        try {
                            if (web != null && web.performHapticFeedback(kind)) return;
                        } catch (Exception ignored) { }

                        Vibrator vb = getVib();
                        if (vb == null || !vb.hasVibrator()) return;
                        if (Build.VERSION.SDK_INT >= 30) {
                            int pre = (kind == HapticFeedbackConstants.LONG_PRESS)
                                    ? VibrationEffect.EFFECT_CLICK
                                    : VibrationEffect.EFFECT_TICK;
                            vb.vibrate(VibrationEffect.createPredefined(pre));
                        } else if (Build.VERSION.SDK_INT >= 26) {
                            int dur = Math.max(8, Math.min(ms, 18));
                            vb.vibrate(VibrationEffect.createOneShot(dur, 110));
                        } else {
                            vb.vibrate(Math.max(8, Math.min(ms, 18)));
                        }
                    } catch (Exception ignored) { }
                }
            });
        }

        private Vibrator getVib() {
            try {
                if (Build.VERSION.SDK_INT >= 31) {
                    VibratorManager vm = (VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                    return vm == null ? null : vm.getDefaultVibrator();
                }
                return (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            } catch (Exception e) {
                return null;
            }
        }

        /** 读系统剪贴板：WebView 里 navigator.clipboard 常被拦，输入框的「粘贴」靠它 */
        @JavascriptInterface
        public String readClip() {
            try {
                android.content.ClipboardManager cm =
                        (android.content.ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm == null || !cm.hasPrimaryClip()) return "";
                android.content.ClipData clip = cm.getPrimaryClip();
                if (clip == null || clip.getItemCount() == 0) return "";
                CharSequence cs = clip.getItemAt(0).coerceToText(MainActivity.this);
                if (cs == null) return "";
                String t = cs.toString();
                return t.length() > 4000 ? t.substring(0, 4000) : t;
            } catch (Exception e) {
                return "";
            }
        }

        /** 写系统剪贴板（页面复制选区时调用） */
        @JavascriptInterface
        public boolean writeClip(final String text) {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                        if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("yiyue", text == null ? "" : text));
                    } catch (Exception ignored) { }
                }
            });
            return true;
        }

        /** 页面初始化完毕，可以接收外部打开的文件了 */
        @JavascriptInterface
        public void pageReady() {
            pageReady = true;
            runOnUiThread(new Runnable() {
                public void run() { deliverPending(); }
            });
        }

        @JavascriptInterface
        public void setTheme(final String mode) {
            runOnUiThread(new Runnable() {
                public void run() {
                    boolean dark = "dark".equals(mode);
                    int c = Color.parseColor(dark ? "#0D0F11" : "#F4F5F6");
                    getWindow().setStatusBarColor(c);
                    getWindow().setNavigationBarColor(c);
                    web.setBackgroundColor(c);
                    applyBarIcons(dark);
                }
            });
        }
    }

    private String sanitizeName(String n) {
        if (n == null || n.length() == 0) n = "亿阅导出.txt";
        n = n.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        if (!n.toLowerCase().endsWith(".txt")) n = n + ".txt";
        return n.length() > 80 ? n.substring(0, 76) + ".txt" : n;
    }

    /** 存到系统"下载/亿阅"目录（Android 10 起无需任何权限） */
    private String saveText(String name, String content) throws Exception {
        byte[] data = content.getBytes("UTF-8");
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            cv.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
            cv.put(MediaStore.MediaColumns.RELATIVE_PATH,
                    Environment.DIRECTORY_DOWNLOADS + "/亿阅");
            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
            if (uri == null) throw new Exception("无法创建文件");
            OutputStream os = getContentResolver().openOutputStream(uri);
            if (os == null) throw new Exception("无法写入");
            try {
                os.write(data);
                os.flush();
            } finally {
                try { os.close(); } catch (IOException ignored) { }
            }
            return "下载/亿阅/" + name;
        }
        File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) dir = getFilesDir();
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("无法创建目录");
        File f = new File(dir, name);
        FileOutputStream fo = new FileOutputStream(f);
        try {
            fo.write(data);
            fo.flush();
        } finally {
            try { fo.close(); } catch (IOException ignored) { }
        }
        return f.getAbsolutePath();
    }

    private static final String UA =
            "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 "
            + "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

    /** 抓网页并解码成字符串，返回给页面的 JSON */
    private String fetchJson(String urlStr) throws Exception {
        URL cur = checkUrl(urlStr);
        HttpURLConnection c = null;
        for (int hop = 0; hop < 4; hop++) {
            c = (HttpURLConnection) cur.openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(12000);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8");
            c.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
            int code = c.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null) throw new Exception("重定向地址缺失");
                cur = checkUrl(new URL(cur, loc).toString());
                continue;
            }
            if (code >= 400) {
                c.disconnect();
                throw new Exception("HTTP " + code + (code == 403 ? "（站点拒绝访问）" : ""));
            }
            InputStream in = c.getInputStream();
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n; int total = 0;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > 8 * 1024 * 1024) break;
                bo.write(buf, 0, n);
            }
            in.close();
            byte[] data = bo.toByteArray();
            String charset = detectCharset(c.getContentType(), data);
            String html = new String(data, charset);
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("url", cur.toString());
            o.put("charset", charset);
            o.put("html", html);
            c.disconnect();
            return o.toString();
        }
        throw new Exception("重定向次数过多");
    }

    /** 抓取封面图并转为 base64；沿用网页抓取的公网校验与重定向限制 */
    private String fetchImageJson(String urlStr, String referer) throws Exception {
        URL cur = checkUrl(urlStr);
        for (int hop = 0; hop < 4; hop++) {
            HttpURLConnection c = (HttpURLConnection) cur.openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(12000);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");
            c.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
            if (referer != null && referer.length() > 0) c.setRequestProperty("Referer", referer);
            int code = c.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null) throw new Exception("重定向地址缺失");
                cur = checkUrl(new URL(cur, loc).toString());
                continue;
            }
            if (code >= 400) {
                c.disconnect();
                throw new Exception("HTTP " + code);
            }
            String ct = c.getContentType();
            String mime = ct == null ? "" : ct.split(";")[0].trim().toLowerCase(Locale.ROOT);
            if (!mime.startsWith("image/")) {
                c.disconnect();
                throw new Exception("不是图片");
            }
            InputStream in = c.getInputStream();
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n; int total = 0;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > 4 * 1024 * 1024) {
                    try { in.close(); } catch (IOException ignored) { }
                    c.disconnect();
                    throw new Exception("图片过大");
                }
                bo.write(buf, 0, n);
            }
            in.close();
            byte[] data = bo.toByteArray();
            c.disconnect();
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("url", cur.toString());
            o.put("mime", mime);
            o.put("data", Base64.encodeToString(data, Base64.NO_WRAP));
            return o.toString();
        }
        throw new Exception("重定向次数过多");
    }

    /** 只放行公网 http/https，挡住内网与回环地址 */
    private URL checkUrl(String s) throws Exception {
        URL u = new URL(s);
        String proto = u.getProtocol().toLowerCase();
        if (!"http".equals(proto) && !"https".equals(proto)) throw new Exception("只支持 http / https");
        String host = u.getHost();
        if (host == null || host.length() == 0) throw new Exception("网址不完整");
        InetAddress[] addrs = InetAddress.getAllByName(host);
        for (InetAddress a : addrs) {
            if (a.isLoopbackAddress() || a.isSiteLocalAddress() || a.isAnyLocalAddress()
                    || a.isLinkLocalAddress() || a.isMulticastAddress()) {
                throw new Exception("不允许访问内网地址");
            }
        }
        return u;
    }

    private String detectCharset(String contentType, byte[] data) {
        String cs = null;
        if (contentType != null) {
            Matcher m = Pattern.compile("charset\\s*=\\s*[\"']?([\\w\\-]+)",
                    Pattern.CASE_INSENSITIVE).matcher(contentType);
            if (m.find()) cs = m.group(1);
        }
        if (cs == null) {
            int n = Math.min(data.length, 3000);
            String head = new String(data, 0, n, StandardCharsets.ISO_8859_1);
            Matcher m = Pattern.compile("charset\\s*=\\s*[\"']?([\\w\\-]+)",
                    Pattern.CASE_INSENSITIVE).matcher(head);
            if (m.find()) cs = m.group(1);
        }
        if (cs != null) {
            String low = cs.toLowerCase();
            if (low.equals("gb2312") || low.equals("gbk") || low.equals("gb18030")) return "GB18030";
            try { Charset.forName(cs); return cs; } catch (Exception ignored) { }
        }
        try {
            StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(data));
            return "UTF-8";
        } catch (Exception e) {
            return "GB18030";
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    /** 处理"用亿阅打开"传进来的文件 */
    private void handleIntent(Intent intent) {
        if (intent == null) return;
        Uri u = intent.getData();
        if (u == null) return;
        pendingImport = u;
        deliverPending();
    }

    private void deliverPending() {
        if (pendingImport == null || web == null || !pageReady) return;
        Uri uri = pendingImport;
        pendingImport = null;

        String name = queryName(uri);
        String ext = "txt";
        int dot = name.lastIndexOf('.');
        if (dot >= 0 && dot < name.length() - 1) ext = name.substring(dot + 1).toLowerCase();

        File dir = new File(getCacheDir(), "import");
        if (!dir.exists() && !dir.mkdirs()) return;
        File out = new File(dir, "f" + System.currentTimeMillis() + "." + ext);

        InputStream in = null;
        FileOutputStream fo = null;
        try {
            in = getContentResolver().openInputStream(uri);
            if (in == null) throw new IOException("open failed");
            fo = new FileOutputStream(out);
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) fo.write(buf, 0, n);
        } catch (Exception e) {
            Toast.makeText(this, "读取文件失败", Toast.LENGTH_SHORT).show();
            return;
        } finally {
            try { if (in != null) in.close(); } catch (IOException ignored) { }
            try { if (fo != null) fo.close(); } catch (IOException ignored) { }
        }

        String js = "window.__yiyueOpenExternal(" + JSONObject.quote(name) + ","
                + JSONObject.quote(ORIGIN + "/__import/" + out.getName()) + ")";
        web.evaluateJavascript(js, null);
    }

    private String queryName(Uri u) {
        Cursor c = null;
        try {
            c = getContentResolver().query(u, null, null, null, null);
            if (c != null && c.moveToFirst()) {
                int i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (i >= 0) {
                    String n = c.getString(i);
                    if (n != null && n.length() > 0) return n;
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        String p = u.getLastPathSegment();
        return (p == null || p.length() == 0) ? "导入文件" : p;
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE) {
            if (fileCallback == null) return;
            Uri[] out = null;
            if (res == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    out = new Uri[n];
                    for (int i = 0; i < n; i++) out[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    out = new Uri[]{ data.getData() };
                }
            }
            fileCallback.onReceiveValue(out);
            fileCallback = null;
            return;
        }
        super.onActivityResult(req, res, data);
    }

    @Override
    public void onBackPressed() {
        // 先问页面：能处理（关面板 / 回书架）就交给 JS，否则退出
        web.evaluateJavascript(
                "(function(){try{return window.__yiyueBack&&window.__yiyueBack()?'1':'0';}catch(e){return '0';}})()",
                new ValueCallback<String>() {
                    public void onReceiveValue(String v) {
                        if (v == null || !v.contains("1")) finish();
                    }
                });
    }

    @Override
    protected void onDestroy() {
        try { if (bridge != null) bridge.ttsRelease(); } catch (Exception ignored) { }
        super.onDestroy();
    }

    protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }
}
