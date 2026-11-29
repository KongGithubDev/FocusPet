package com.focuspet.app;

import android.app.AlarmManager;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * FocusService — "โหมดอัตโนมัติ" ของ FocusPet
 *
 * ทำไมต้องเป็น foreground service: Android จะหยุดจับเวลาของหน้าเว็บ (WebView) ทันทีที่จอดับ
 * หรือสลับไปแอปอื่น ถ้าให้หน้าเว็บเป็นคนนับเวลาและคนยิง API นักเรียนต้องเปิดแอปค้างไว้ตลอด
 * service นี้จึงเป็นเจ้าของทั้งการวัดเวลาจอดับและการคุยกับเซิร์ฟเวอร์ โดยทำงานต่อแม้ปิดจอ
 * ปิดแอป หรือเครื่องรีสตาร์ต (ดู BootReceiver)
 *
 * พฤติกรรมเมื่อ "ติดอาวุธ" (armed) แล้ว:
 *   จอดับ            → ขอเริ่มเซสชันให้อัตโนมัติ (POST /api/focus/auto — เซิร์ฟเวอร์เลือกวิชาจากตารางเรียน)
 *   ครบเวลา          → ส่งผลให้เซิร์ฟเวอร์ (POST /api/focus/complete) แล้วแจ้งเตือน "ได้ขวด"
 *                      จากนั้นเริ่มเซสชันถัดไปให้เลย ถ้ายังปิดจออยู่และยังอยู่ในคาบเรียน
 *   เปิดจอก่อนครบ    → แจ้งเซิร์ฟเวอร์ว่าตื่นแล้ว (wake + complete) ขวดแตกตามกติกาเดิม
 *
 * เวลาทั้งหมดวัดด้วย SystemClock.elapsedRealtime() ซึ่งเป็นนาฬิกา monotonic
 * ผู้ใช้ปรับเวลาเครื่องไม่ได้ และเซิร์ฟเวอร์ยังตรวจซ้ำอีกชั้นเสมอ
 */
public class FocusService extends Service {

    public static final String ACTION_ARM = "com.focuspet.app.ARM";
    public static final String ACTION_DISARM = "com.focuspet.app.DISARM";
    public static final String ACTION_TICK = "com.focuspet.app.TICK";

    public static final String PREFS = "focuspet_auto";

    private static final String TAG = "FocusService";
    private static final String CHANNEL_STATUS = "focus_status";
    private static final String CHANNEL_REWARD = "focus_reward";
    private static final int NOTIFICATION_ID = 4711;
    private static final int REWARD_ID = 4712;
    /** เผื่อเวลาให้คำขอเดินทางถึงเซิร์ฟเวอร์ ก่อนสรุปผลตอนครบเวลาพอดี */
    private static final long COMPLETE_MARGIN_MS = 1500;
    /**
     * ช่วงผ่อนผันเมื่อ "จอติดขึ้นมาเองโดยที่ยังล็อกอยู่" (แจ้งเตือนเด้ง / AOD / เครื่องสั่น)
     * ถ้าจอดับกลับภายในเวลานี้ถือว่ายังหลับต่อ · ถ้ายังติดอยู่เกินนี้ถือว่าตื่นจริง ขวดแตก
     * ปลดล็อกเครื่อง (USER_PRESENT) ถือว่าตื่นทันทีไม่ว่าจะกี่วินาที
     */
    private static final long BLINK_GRACE_MS = 30_000;
    private static final long WAKELOCK_TIMEOUT_MS = 30 * 60_000L;
    /** เซิร์ฟเวอร์ปฏิเสธ (นอกคาบ/ครบโควตา/ยังไม่มีวิชา) → เว้นไว้เท่านี้ แล้วลองใหม่เองถ้ายังปิดจออยู่ */
    private static final long QUIET_AFTER_REFUSAL_MS = 5 * 60_000L;
    /** เน็ตล่ม → ลองใหม่เป็นช่วง ๆ (เริ่ม 30 วิ เพิ่มเป็นเท่าตัว ไม่เกิน 5 นาที) */
    private static final long RETRY_MIN_MS = 30_000L;
    private static final long RETRY_MAX_MS = 5 * 60_000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService net = Executors.newSingleThreadExecutor();

    private PowerManager power;
    private KeyguardManager keyguard;
    private PowerManager.WakeLock wakeLock;
    private NotificationManager notifications;
    private BroadcastReceiver screenReceiver;
    private boolean receiverRegistered = false;

    /* ---------------------------------------------------------------- สถานะ */

    private boolean armed = false;
    private String baseUrl = "";
    private String token = "";

    private int testSeconds = 0;          // > 0 = โหมดทดสอบ: ขอให้รอบสั้นลง (เซิร์ฟเวอร์ตัดสินว่าจะให้หรือไม่)
    private String sessionId = "";
    private String subjectName = "";
    private long requiredMs = 0;
    private long darkAccumMs = 0;
    private long darkStartElapsed = -1;
    private boolean busy = false;         // กำลังคุยกับเซิร์ฟเวอร์อยู่ กันยิงซ้ำ
    private boolean screenOff = false;    // สถานะจอจาก broadcast (เชื่อถือได้กว่า isInteractive)
    private String lastResult = "";       // ข้อความล่าสุดไว้โชว์ในแอป
    private long bottlesToday = 0;
    /** นอกคาบเรียน: เซิร์ฟเวอร์ปฏิเสธแล้ว อย่าเพิ่งยิงซ้ำทุกครั้งที่ปิดจอ */
    private long quietUntilElapsed = 0;
    /** ส่งผลไม่สำเร็จเพราะเน็ต → เก็บไว้ลองส่งใหม่ (null = ครบเวลาปกติ) */
    private String pendingFault = null;
    private boolean pendingComplete = false;
    private long retryDelayMs = RETRY_MIN_MS;
    private boolean destroyed = false;
    @Override
    public void onCreate() {
        super.onCreate();
        power = (PowerManager) getSystemService(Context.POWER_SERVICE);
        keyguard = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
        notifications = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        createChannels();
        restore();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_ARM : intent.getStringExtra("action");
        if (action == null) action = intent.getAction() == null ? ACTION_ARM : intent.getAction();

        Log.i(TAG, "onStartCommand action=" + action + " armed=" + armed + " session=" + sessionId);
        if (ACTION_DISARM.equals(action)) {
            disarm();
            return START_NOT_STICKY;
        }
        // ถูกปลุกโดย alarm / ระบบ restart (ไม่ใช่แอปสั่ง ARM) แต่ผู้ใช้ปิดโหมดไปแล้ว → ไม่ต้องกลับมาทำงาน
        boolean fromApp = intent != null && ACTION_ARM.equals(action) && intent.hasExtra("token");
        if (!fromApp && !prefs().getBoolean("armed", false)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        if (intent != null) {
            String url = intent.getStringExtra("baseUrl");
            String tok = intent.getStringExtra("token");
            boolean serverChanged = url != null && !url.isEmpty() && !url.equals(baseUrl);
            boolean tokenChanged = tok != null && !tok.isEmpty() && !tok.equals(token);
            if (url != null && !url.isEmpty()) baseUrl = url;
            if (tok != null && !tok.isEmpty()) token = tok;
            if (intent.hasExtra("testSeconds")) testSeconds = intent.getIntExtra("testSeconds", 0);
            if (serverChanged || tokenChanged) {
                // ย้ายเซิร์ฟเวอร์ / เปลี่ยนบัญชี: เซสชันเดิมไม่ใช่ของบัญชีนี้แล้ว
                clearSession();
                quietUntilElapsed = 0;
            }
            if (serverChanged || tokenChanged) {
                lastResult = "";
                save();
            }
        }

        if (baseUrl.isEmpty() || token.isEmpty()) {
            // ยังไม่รู้ที่อยู่เซิร์ฟเวอร์หรือยังไม่ได้ล็อกอิน — ไม่มีอะไรให้ทำ
            stopSelf();
            return START_NOT_STICKY;
        }

        armed = true;
        screenOff = !power.isInteractive();
        save();
        if (!startForegroundSafely()) {
            // ระบบไม่ยอมให้เป็น foreground service (เช่น ถูกสั่งจากเบื้องหลัง) → หยุดเลย ดีกว่าโดนปิดแบบแครช
            armed = false;
            save();
            stopSelf();
            return START_NOT_STICKY;
        }
        Log.i(TAG, "foreground started, screenDark=" + isScreenDark());
        registerScreenReceiver();

        if (pendingComplete) {
            requestComplete(pendingFault);
        } else if (ACTION_TICK.equals(action)) {
            onTick();
        } else if (!sessionId.isEmpty()) {
            // กลับมาทำงานต่อ (process ถูกฆ่า/แอปสั่ง arm ซ้ำ) — broadcast ระหว่างนั้นอาจหายไป ตรวจสถานะจอใหม่
            if (isScreenDark()) {
                if (darkStartElapsed < 0) darkStartElapsed = SystemClock.elapsedRealtime();
                save();
                scheduleCompletion();
            } else if (darkStartElapsed >= 0) {
                // จอติดอยู่ทั้งที่เราคิดว่ายังดับ = พลาดตอนตื่นไป ถือว่าตื่นแล้ว
                onScreenAwake();
            }
        } else if (isScreenDark()) {
            // ติดอาวุธตอนจอดับอยู่แล้ว (เช่น เครื่องรีสตาร์ตแล้วจอยังไม่ติด)
            beginDarkPeriod();
        }
        updateNotification();
        return START_STICKY;
    }

    /** Android 15+: ระบบจำกัดเวลา foreground service บางประเภท — ครบแล้วต้องหยุดเอง ไม่งั้นแอปแครช */
    @Override
    public void onTimeout(int startId, int fgsType) {
        Log.w(TAG, "foreground service timeout type=" + fgsType);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        unregisterScreenReceiver();
        releaseWakeLock();
        handler.removeCallbacksAndMessages(null);
        net.shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    /* ------------------------------------------------------- วงจรของเซสชัน */

    /** จอเพิ่งดับ: ถ้ายังไม่มีเซสชัน ให้ขอเริ่มใหม่ ถ้ามีแล้วให้นับต่อ */
    private void beginDarkPeriod() {
        Log.i(TAG, "beginDarkPeriod session=" + sessionId + " darkAccum=" + darkAccumMs);
        handler.removeCallbacks(blinkRunnable);
        if (darkStartElapsed < 0) darkStartElapsed = SystemClock.elapsedRealtime();
        save();
        if (sessionId.isEmpty()) {
            requestAutoStart();
        } else {
            scheduleCompletion();
        }
        updateNotification();
    }

    private void closeDarkPeriod() {
        if (darkStartElapsed >= 0) {
            darkAccumMs += Math.max(0, SystemClock.elapsedRealtime() - darkStartElapsed);
            darkStartElapsed = -1;
        }
    }

    private long darkMs() {
        long extra = darkStartElapsed >= 0 ? SystemClock.elapsedRealtime() - darkStartElapsed : 0;
        return darkAccumMs + Math.max(0, extra);
    }

    /** ตั้งเวลาปลุกตัวเองตอนครบเวลา (ระหว่างนี้ถือ wake lock ไว้ให้ CPU ตื่นพอจะยิง API ได้) */
    private void scheduleCompletion() {
        handler.removeCallbacks(completeRunnable);
        if (sessionId.isEmpty() || requiredMs <= 0 || darkStartElapsed < 0) return;
        long remaining = requiredMs - darkMs() + COMPLETE_MARGIN_MS;
        if (remaining < 0) remaining = 0;
        acquireWakeLock();
        handler.postDelayed(completeRunnable, remaining);
        scheduleAlarm(remaining);
    }

    private final Runnable completeRunnable = new Runnable() {
        @Override
        public void run() {
            onTick();
        }
    };

    /** ถูกเรียกทั้งจาก handler และจาก AlarmManager (กันกรณีระบบพัก handler ไว้) */
    private void onTick() {
        if (!armed) return;
        if (sessionId.isEmpty()) {
            // alarm ปลุกมาเพื่อลองเริ่มใหม่ (หลังถูกปฏิเสธ/เน็ตล่ม) — เฉพาะตอนยังปิดจออยู่
            if (isScreenDark()) requestAutoStart();
            else releaseWakeLock();
            return;
        }
        if (darkMs() + 500 >= requiredMs) {
            requestComplete(null);
        } else if (darkStartElapsed >= 0) {
            scheduleCompletion();
        }
    }

    /* --------------------------------------------------------- คุยกับ server */

    private void requestAutoStart() {
        if (busy || !sessionId.isEmpty() || !armed) return;
        if (SystemClock.elapsedRealtime() < quietUntilElapsed) {
            scheduleStartRetry(quietUntilElapsed - SystemClock.elapsedRealtime());
            return;
        }
        busy = true;
        final JSONObject body = new JSONObject();
        if (testSeconds > 0) {
            try {
                body.put("testSeconds", testSeconds);
            } catch (Exception ignored) {
                // JSONObject.put โยน exception เฉพาะคีย์ว่าง
            }
        }
        net.execute(() -> {
            JSONObject res = post("/api/focus/auto", body);
            handler.post(() -> {
                busy = false;
                if (destroyed || !armed) {
                    // ถูกปิดโหมดระหว่างรอคำตอบ — ทิ้งเซสชันที่เพิ่งได้มาให้เรียบร้อย
                    JSONObject late = res != null ? res.optJSONObject("session") : null;
                    if (late != null) cancelOnServer(late.optString("id", ""), "disarmed");
                    return;
                }
                if (res == null) {
                    // เน็ตล่ม: ลองใหม่เองถ้ายังปิดจออยู่ · เวลาที่จอดับก่อนเริ่มเซสชันไม่นับ
                    darkStartElapsed = -1;
                    lastResult = "ต่อเซิร์ฟเวอร์ไม่ได้ ยังไม่เริ่มนับ — จะลองใหม่เอง";
                    save();
                    scheduleStartRetry(retryDelayMs);
                    retryDelayMs = Math.min(RETRY_MAX_MS, retryDelayMs * 2);
                    updateNotification();
                    return;
                }
                retryDelayMs = RETRY_MIN_MS;
                JSONObject session = res.optJSONObject("session");
                if (session == null) {
                    // เช่น นอกคาบเรียน เก็บครบโควตาวันนี้แล้ว หรือยังไม่มีวิชาในห้อง
                    darkStartElapsed = -1;
                    int status = res.optInt("httpStatus", 0);
                    JSONObject err = res.optJSONObject("error");
                    String message = err != null ? err.optString("message", "เริ่มอัตโนมัติไม่ได้") : "เริ่มอัตโนมัติไม่ได้";
                    if (status == 401 || status == 403) {
                        stopForAuth(message);
                        return;
                    }
                    // สถานะที่จะคงอยู่อีกพัก → พักการยิงซ้ำ แล้วลองใหม่เองถ้ายังปิดจออยู่
                    quietUntilElapsed = SystemClock.elapsedRealtime() + QUIET_AFTER_REFUSAL_MS;
                    scheduleStartRetry(QUIET_AFTER_REFUSAL_MS);
                    lastResult = message;
                    save();
                    updateNotification();
                    return;
                }
                quietUntilElapsed = 0;
                String id = session.optString("id", "");
                if (!isScreenDark()) {
                    // นักเรียนเปิดจอระหว่างรอคำตอบ → ไม่เก็บเซสชันนี้ไว้ (กันไปนับต่อตอนนอกคาบ)
                    cancelOnServer(id, "screen_on");
                    darkStartElapsed = -1;
                    save();
                    updateNotification();
                    return;
                }
                sessionId = id;
                subjectName = session.optString("subjectName", "");
                requiredMs = (long) (session.optDouble("requiredSeconds", 600) * 1000);
                darkAccumMs = 0;
                // นับจากตอนที่เซิร์ฟเวอร์สร้างเซสชันแล้วเท่านั้น (เวลาจอดับก่อนหน้านี้ไม่นับ)
                darkStartElapsed = SystemClock.elapsedRealtime();
                lastResult = "";
                save();
                scheduleCompletion();
                updateNotification();
            });
        });
    }

    private final Runnable startRetryRunnable = new Runnable() {
        @Override
        public void run() {
            if (armed && sessionId.isEmpty() && isScreenDark()) requestAutoStart();
        }
    };

    /** ลองเริ่มเซสชันใหม่ภายหลัง (handler + alarm เผื่อเครื่องหลับลึก) */
    private void scheduleStartRetry(long delayMs) {
        handler.removeCallbacks(startRetryRunnable);
        if (!isScreenDark()) return;
        long delay = Math.max(1000, delayMs);
        handler.postDelayed(startRetryRunnable, delay);
        scheduleAlarm(delay);
    }

    /** ยกเลิกเซสชันฝั่งเซิร์ฟเวอร์ (ไม่รอผล) */
    private void cancelOnServer(String id, String reason) {
        if (id == null || id.isEmpty()) return;
        final JSONObject body = new JSONObject();
        try {
            body.put("sessionId", id);
            body.put("reason", reason);
        } catch (Exception ignored) {
            // คีย์ไม่ว่าง ไม่มีทางโยน
        }
        try {
            net.execute(() -> post("/api/focus/cancel", body));
        } catch (Exception ignored) {
            // executor ปิดไปแล้ว
        }
    }

    /** โทเคนใช้ไม่ได้แล้ว (ออกจากระบบ / เปลี่ยนรหัส / บัญชีถูกปิด) → หยุดโหมดอัตโนมัติ รอเปิดแอปแล้วล็อกอินใหม่ */
    private void stopForAuth(String message) {
        notifyReward("โหมดอัตโนมัติหยุดทำงาน", "เปิดแอป FocusPet แล้วเข้าสู่ระบบอีกครั้ง");
        lastResult = message == null || message.isEmpty() ? "ต้องเข้าสู่ระบบใหม่" : message;
        disarm();
    }

    /**
     * ส่งผลให้เซิร์ฟเวอร์ตัดสิน
     * @param fault null = ครบเวลาตามปกติ · "early_wake"/"app_switch" = ขวดแตกเพราะนักเรียน
     */
    private void requestComplete(String fault) {
        if (busy || sessionId.isEmpty()) return;
        Log.i(TAG, "requestComplete fault=" + fault + " darkMs=" + darkMs());
        busy = true;
        final String id = sessionId;
        final long dark = darkMs();
        final boolean wokeUp = fault != null;
        net.execute(() -> {
            if (wokeUp) {
                JSONObject wake = new JSONObject();
                try {
                    wake.put("sessionId", id);
                } catch (Exception ignored) {
                    // JSONObject.put โยน JSONException เฉพาะคีย์ว่าง
                }
                post("/api/focus/wake", wake);
            }
            JSONObject body = new JSONObject();
            try {
                body.put("sessionId", id);
                body.put("hiddenMs", dark);
                body.put("nativeMs", dark);
                body.put("platform", "android");
                if (fault != null) body.put("clientFault", fault);
            } catch (Exception ignored) {
                // เหมือนด้านบน
            }
            JSONObject res = post("/api/focus/complete", body);
            handler.post(() -> {
                busy = false;
                if (destroyed || !armed) return;
                if (res == null || res.optInt("httpStatus", 200) >= 500) {
                    // เน็ตล่ม/เซิร์ฟเวอร์ล่ม: เก็บผลไว้ส่งใหม่ (เซิร์ฟเวอร์รับซ้ำได้) ไม่ทิ้งขวดที่ได้แล้ว
                    pendingComplete = true;
                    pendingFault = fault;
                    lastResult = "ส่งผลไม่สำเร็จ กำลังลองใหม่…";
                    save();
                    handler.removeCallbacks(completeRetryRunnable);
                    handler.postDelayed(completeRetryRunnable, retryDelayMs);
                    scheduleAlarm(retryDelayMs);
                    retryDelayMs = Math.min(RETRY_MAX_MS, retryDelayMs * 2);
                    updateNotification();
                    return;
                }
                retryDelayMs = RETRY_MIN_MS;
                pendingComplete = false;
                pendingFault = null;
                int status = res.optInt("httpStatus", 200);
                boolean ok = res.optBoolean("ok", false);
                JSONObject err = res.optJSONObject("error");
                if (status == 401 || status == 403) {
                    clearSession();
                    stopForAuth(err != null ? err.optString("message", "") : "");
                    return;
                }
                if (ok) {
                    JSONObject reward = res.optJSONObject("reward");
                    String name = reward != null ? reward.optString("subjectName", subjectName) : subjectName;
                    bottlesToday++;
                    lastResult = "ได้ 1 ขวด: " + name;
                    notifyReward("ได้ขวด XP แล้ว 🍼", name.isEmpty() ? "เก็บได้ 1 ขวด" : "วิชา" + name + " · เก็บได้ 1 ขวด");
                } else if (err != null) {
                    // เซสชันจบไปแล้ว/ไม่พบ ฯลฯ — ไม่ใช่ความผิดของนักเรียน ไม่ต้องเด้ง "ขวดแตก"
                    lastResult = err.optString("message", "");
                } else if (res.has("state") && !res.has("reason")) {
                    lastResult = "";
                } else {
                    String message = res.optString("message", "ขวดแตก เริ่มนับใหม่");
                    lastResult = message;
                    notifyReward("ขวดแตก", message);
                }
                clearSession();
                // ยังปิดจออยู่และยังติดอาวุธ → เริ่มรอบใหม่ให้ต่อเนื่อง
                if (armed && ok && isScreenDark()) {
                    requestAutoStart();
                } else {
                    releaseWakeLock();
                }
                updateNotification();
            });
        });
    }

    private final Runnable completeRetryRunnable = new Runnable() {
        @Override
        public void run() {
            if (armed && pendingComplete) requestComplete(pendingFault);
        }
    };

    private void clearSession() {
        handler.removeCallbacks(completeRunnable);
        handler.removeCallbacks(completeRetryRunnable);
        pendingComplete = false;
        pendingFault = null;
        cancelAlarm();
        sessionId = "";
        requiredMs = 0;
        darkAccumMs = 0;
        darkStartElapsed = -1;
        save();
    }

    /** คำขอ JSON แบบ synchronous (ถูกเรียกบน executor เท่านั้น) — คืน null เมื่อเครือข่ายล้ม */
    private JSONObject post(String path, JSONObject body) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(baseUrl + path);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(12000);
            conn.setDoOutput(true);
            conn.setRequestProperty("content-type", "application/json; charset=utf-8");
            conn.setRequestProperty("authorization", "Bearer " + token);
            byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(payload.length);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(payload);
            }
            int code = conn.getResponseCode();
            InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = readAll(stream);
            JSONObject parsed;
            try {
                parsed = text == null || text.isEmpty() ? new JSONObject() : new JSONObject(text);
            } catch (Exception notJson) {
                // หน้า error ของ proxy ฯลฯ ที่ไม่ใช่ JSON
                parsed = new JSONObject();
            }
            parsed.put("httpStatus", code);
            return parsed;
        } catch (Exception err) {
            Log.w(TAG, "post " + path + " failed: " + err.getMessage());
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private String readAll(InputStream stream) {
        if (stream == null) return "";
        StringBuilder out = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) out.append(line);
        } catch (Exception ignored) {
            return out.toString();
        }
        return out.toString();
    }

    /* ----------------------------------------------------------- จอเปิด/ปิด */

    private void registerScreenReceiver() {
        if (receiverRegistered) return;
        screenReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String action = intent == null ? null : intent.getAction();
                if (action == null) return;
                Log.i(TAG, "screen event " + action + " interactive=" + (power != null && power.isInteractive()));
                if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                    screenOff = true;
                    handler.removeCallbacks(blinkRunnable);
                    if (!armed) return;
                    beginDarkPeriod();
                } else if (Intent.ACTION_SCREEN_ON.equals(action)) {
                    screenOff = false;
                    onScreenLit();
                } else if (Intent.ACTION_USER_PRESENT.equals(action)) {
                    screenOff = false;
                    handler.removeCallbacks(blinkRunnable);
                    onScreenAwake();
                }
            }
        };
        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        filter.addAction(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_USER_PRESENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(screenReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(screenReceiver, filter);
        }
        receiverRegistered = true;
    }

    private void unregisterScreenReceiver() {
        if (!receiverRegistered) return;
        try {
            unregisterReceiver(screenReceiver);
        } catch (Exception ignored) {
            // ถูกถอนไปแล้ว
        }
        receiverRegistered = false;
    }

    /**
     * จอติดขึ้นมา — ยังไม่ตัดสินทันที
     * ถ้าเครื่องยังล็อกอยู่ ให้รอ BLINK_GRACE_MS เผื่อเป็นแค่แจ้งเตือนเด้งแล้วจอดับกลับ
     * ระหว่างนั้นหยุดนับเวลาหลับไว้ก่อน (ช่วงที่จอติดต้องไม่ถูกนับเป็นเวลาโฟกัส)
     */
    private void onScreenLit() {
        Log.i(TAG, "onScreenLit locked=" + isLocked() + " session=" + sessionId + " darkMs=" + darkMs());
        if (!armed) return;
        if (sessionId.isEmpty()) {
            // ยังไม่มีเซสชัน: เวลาที่จอดับก่อนหน้านี้ไม่ต้องจำ (กันไปรวมกับรอบถัดไป)
            darkStartElapsed = -1;
            handler.removeCallbacks(startRetryRunnable);
            save();
            return;
        }
        handler.removeCallbacks(completeRunnable);
        closeDarkPeriod();
        save();
        if (!isLocked()) {
            onScreenAwake();
            return;
        }
        handler.removeCallbacks(blinkRunnable);
        handler.postDelayed(blinkRunnable, BLINK_GRACE_MS);
        updateNotification();
    }

    /** ครบช่วงผ่อนผันแล้วจอยังติดอยู่ = ตื่นจริง */
    private final Runnable blinkRunnable = new Runnable() {
        @Override
        public void run() {
            if (!armed || sessionId.isEmpty()) return;
            if (screenOff) {
                // จอดับกลับไปแล้วระหว่างรอ — SCREEN_OFF จัดการต่อให้เอง
                return;
            }
            Log.i(TAG, "blink grace expired → ถือว่าตื่นจริง");
            onScreenAwake();
        }
    };

    private boolean isLocked() {
        return keyguard != null && keyguard.isKeyguardLocked();
    }

    private void onScreenAwake() {
        Log.i(TAG, "onScreenAwake session=" + sessionId + " darkMs=" + darkMs());
        handler.removeCallbacks(blinkRunnable);
        handler.removeCallbacks(completeRunnable);
        long dark = darkMs();
        closeDarkPeriod();
        save();
        if (sessionId.isEmpty()) {
            updateNotification();
            return;
        }
        if (dark + 500 >= requiredMs) {
            // ครบเวลาแล้วพอดีตอนตื่น — ส่งผลตามปกติ (ยังได้ขวด)
            requestComplete(null);
        } else {
            requestComplete("early_wake");
        }
    }

    private boolean isScreenDark() {
        return power != null && !power.isInteractive();
    }

    /* ------------------------------------------------------------ แจ้งเตือน */

    private void createChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel status = new NotificationChannel(
            CHANNEL_STATUS, "สถานะโหมดอัตโนมัติ", NotificationManager.IMPORTANCE_LOW);
        status.setDescription("แสดงว่ากำลังนับเวลาโฟกัสอยู่หรือไม่");
        status.setShowBadge(false);
        NotificationChannel reward = new NotificationChannel(
            CHANNEL_REWARD, "ผลการโฟกัส", NotificationManager.IMPORTANCE_DEFAULT);
        reward.setDescription("แจ้งเมื่อได้ขวด XP หรือขวดแตก");
        notifications.createNotificationChannel(status);
        notifications.createNotificationChannel(reward);
    }

    private PendingIntent openAppIntent() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(this, 0, open, flags);
    }

    private Notification buildNotification() {
        String title;
        String text;
        if (!sessionId.isEmpty()) {
            long left = Math.max(0, requiredMs - darkMs());
            long minutes = (left + 59_000) / 60_000;
            title = subjectName.isEmpty() ? "กำลังนับเวลาโฟกัส" : "กำลังโฟกัส: " + subjectName;
            text = darkStartElapsed >= 0
                ? "ปิดจอต่ออีก " + minutes + " นาที แล้วจะได้ 1 ขวด"
                : "เปิดจออยู่ — ปิดจอเพื่อนับต่อ";
        } else {
            title = "โหมดอัตโนมัติพร้อมทำงาน";
            text = lastResult.isEmpty() ? "ปิดหน้าจอระหว่างคาบเรียนแล้วระบบจะเริ่มนับให้เอง" : lastResult;
        }

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_STATUS)
            : new Notification.Builder(this);
        return builder
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text))
            .setSmallIcon(android.R.drawable.ic_lock_idle_low_battery)
            .setContentIntent(openAppIntent())
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build();
    }

    /** คืน false ถ้าระบบไม่ยอมให้เป็น foreground service */
    private boolean startForegroundSafely() {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                // specialUse: ไม่มีเพดาน 6 ชม./วัน แบบ dataSync บน Android 15 และสตาร์ตหลังรีบูตได้
                startForeground(
                    NOTIFICATION_ID,
                    buildNotification(),
                    android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else {
                startForeground(NOTIFICATION_ID, buildNotification());
            }
            return true;
        } catch (Exception err) {
            Log.w(TAG, "startForeground failed: " + err.getMessage());
            return false;
        }
    }

    private void updateNotification() {
        if (!armed) return;
        try {
            notifications.notify(NOTIFICATION_ID, buildNotification());
        } catch (Exception ignored) {
            // ผู้ใช้ปิดการแจ้งเตือนไว้ — service ยังทำงานต่อได้
        }
        save();
    }

    private void notifyReward(String title, String text) {
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_REWARD)
            : new Notification.Builder(this);
        try {
            notifications.notify(
                REWARD_ID,
                builder
                    .setContentTitle(title)
                    .setContentText(text)
                    .setStyle(new Notification.BigTextStyle().bigText(text))
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentIntent(openAppIntent())
                    .setAutoCancel(true)
                    .build());
        } catch (Exception ignored) {
            // เหมือนด้านบน
        }
    }

    /* -------------------------------------------------------- alarm / wake */

    private PendingIntent tickIntent() {
        Intent tick = new Intent(this, FocusService.class);
        tick.setAction(ACTION_TICK);
        tick.putExtra("action", ACTION_TICK);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, 1, tick, flags);
    }

    /** กันเหนียว: ถ้าระบบพัก handler ตอน Doze ก็ยังมี alarm มาปลุกตอนครบเวลา */
    private void scheduleAlarm(long delayMs) {
        AlarmManager alarms = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        long at = SystemClock.elapsedRealtime() + delayMs;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, tickIntent());
            } else {
                alarms.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, tickIntent());
            }
        } catch (Exception ignored) {
            // ไม่มี alarm ก็ยังมี handler + wake lock
        }
    }

    private void cancelAlarm() {
        AlarmManager alarms = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
        if (alarms != null) alarms.cancel(tickIntent());
    }

    private void acquireWakeLock() {
        // ต่ออายุทุกครั้ง (รอบต่อกันหลายรอบ / รอบยาวกว่า 30 นาที)
        releaseWakeLock();
        try {
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "focuspet:focus");
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire(WAKELOCK_TIMEOUT_MS);
        } catch (Exception ignored) {
            wakeLock = null;
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {
                // ปล่อยไปแล้ว
            }
        }
        wakeLock = null;
    }

    /* --------------------------------------------------------------- ปิดโหมด */

    private void disarm() {
        armed = false;
        if (!sessionId.isEmpty() && !pendingComplete) cancelOnServer(sessionId, "disarmed");
        handler.removeCallbacks(startRetryRunnable);
        clearSession();
        quietUntilElapsed = 0;
        save();
        unregisterScreenReceiver();
        releaseWakeLock();
        try {
            notifications.cancel(NOTIFICATION_ID);
        } catch (Exception ignored) {
            // ไม่มีอะไรให้ยกเลิก
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(Service.STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        stopSelf();
    }

    /* ----------------------------------------------------------- persistence */

    private SharedPreferences prefs() {
        return getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private void save() {
        prefs().edit()
            .putBoolean("armed", armed)
            .putString("baseUrl", baseUrl)
            .putString("token", token)
            .putString("sessionId", sessionId)
            .putString("subjectName", subjectName)
            .putLong("requiredMs", requiredMs)
            .putLong("darkAccumMs", darkAccumMs)
            .putLong("darkStartElapsed", darkStartElapsed)
            .putString("lastResult", lastResult)
            .putLong("bottlesToday", bottlesToday)
            .putInt("testSeconds", testSeconds)
            .putLong("savedAtWall", System.currentTimeMillis())
            .putLong("bootWall", System.currentTimeMillis() - SystemClock.elapsedRealtime())
            .putBoolean("pendingComplete", pendingComplete)
            .putString("pendingFault", pendingFault == null ? "" : pendingFault)
            .apply();
    }

    private void restore() {
        SharedPreferences p = prefs();
        armed = p.getBoolean("armed", false);
        baseUrl = p.getString("baseUrl", "");
        token = p.getString("token", "");
        sessionId = p.getString("sessionId", "");
        subjectName = p.getString("subjectName", "");
        requiredMs = p.getLong("requiredMs", 0);
        darkAccumMs = p.getLong("darkAccumMs", 0);
        darkStartElapsed = p.getLong("darkStartElapsed", -1);
        lastResult = p.getString("lastResult", "");
        bottlesToday = p.getLong("bottlesToday", 0);
        testSeconds = p.getInt("testSeconds", 0);
        pendingComplete = p.getBoolean("pendingComplete", false);
        String fault = p.getString("pendingFault", "");
        pendingFault = fault == null || fault.isEmpty() ? null : fault;
        // elapsedRealtime รีเซ็ตเมื่อเครื่องรีบูต — ค่าที่เก็บไว้ก่อนรีบูตใช้ไม่ได้
        // เทียบ "เวลาบูต" ที่บันทึกไว้ (คลาดเคลื่อนได้นิดหน่อยจากการปรับนาฬิกา จึงเผื่อ 2 นาที)
        long bootNow = System.currentTimeMillis() - SystemClock.elapsedRealtime();
        long bootSaved = p.getLong("bootWall", bootNow);
        boolean rebooted = Math.abs(bootNow - bootSaved) > 120_000L || darkStartElapsed > SystemClock.elapsedRealtime();
        if (rebooted && !pendingComplete) {
            darkStartElapsed = -1;
            darkAccumMs = 0;
            sessionId = "";
            requiredMs = 0;
        } else if (rebooted) {
            // มีผลค้างส่ง: ส่งด้วยเวลาที่นับได้ก่อนรีบูต ช่วงที่เครื่องดับไม่นับ
            darkStartElapsed = -1;
        }
    }
}
