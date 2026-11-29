package com.focuspet.app;

import android.Manifest;
import android.app.ActivityManager;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * ScreenState — วัด "เวลาที่หน้าจอดับจริง" จากฝั่งระบบปฏิบัติการ
 *
 * เหตุผลที่ต้องมี plugin นี้: ในเบราว์เซอร์ เราแยกไม่ออกระหว่าง "จอดับ" กับ
 * "สลับไปแอปอื่น" เพราะทั้งคู่ทำให้หน้าเว็บถูกพัก (hidden) เหมือนกัน
 * ที่นี่เราฟัง ACTION_SCREEN_OFF / ACTION_SCREEN_ON / ACTION_USER_PRESENT
 * แล้วนับเฉพาะช่วงที่จอดับด้วย SystemClock.elapsedRealtime() ซึ่งเป็นนาฬิกา
 * monotonic ที่ผู้ใช้ปรับเวลาเครื่องไม่ได้
 *
 * สถานะถูกเก็บลง SharedPreferences ทุกครั้งที่เปลี่ยน เพื่อให้ยังตรวจสอบได้
 * แม้ระบบจะฆ่า process ตอนจอดับ (Android จะ freeze/kill แอปที่ไม่มี foreground)
 */
@CapacitorPlugin(name = "ScreenState")
public class ScreenStatePlugin extends Plugin {

    private static final String PREFS = "focuspet_screen";
    private static final long PAUSE_GRACE_MS = 700;

    private PowerManager power;
    private KeyguardManager keyguard;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private boolean tracking = false;
    private String sessionId = "";
    private long requiredMs = 0;
    private long startElapsed = 0;
    private long startWall = 0;
    private long darkAccumMs = 0;
    private long darkStartElapsed = -1;
    private boolean interrupted = false;
    private String interruptReason = null;

    private BroadcastReceiver receiver;
    private boolean receiverRegistered = false;

    @Override
    public void load() {
        Context ctx = getContext().getApplicationContext();
        power = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        keyguard = (KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
        restore();
        registerReceiver();
    }

    @Override
    protected void handleOnDestroy() {
        save();
        unregisterReceiver();
        super.handleOnDestroy();
    }

    /* ------------------------------------------------------------------ API */

    @PluginMethod
    public void start(PluginCall call) {
        sessionId = call.getString("sessionId", "");
        Double seconds = call.getDouble("requiredSeconds", 600.0);
        requiredMs = (long) (seconds * 1000);
        tracking = true;
        interrupted = false;
        interruptReason = null;
        darkAccumMs = 0;
        darkStartElapsed = isScreenDark() ? SystemClock.elapsedRealtime() : -1;
        startElapsed = SystemClock.elapsedRealtime();
        startWall = System.currentTimeMillis();
        save();
        call.resolve(state());
    }

    @PluginMethod
    public void stop(PluginCall call) {
        closeDarkPeriod();
        tracking = false;
        save();
        call.resolve(state());
    }

    @PluginMethod
    public void getState(PluginCall call) {
        call.resolve(state());
    }

    /* ------------------------------------------------- โหมดอัตโนมัติ (บริการ) */

    /**
     * เปิดโหมดอัตโนมัติ: ส่งที่อยู่เซิร์ฟเวอร์ + โทเคนให้ FocusService
     * แล้วให้ service เป็นคนเฝ้าหน้าจอและคุยกับเซิร์ฟเวอร์เองแม้ปิดแอป
     */
    @PluginMethod
    public void arm(PluginCall call) {
        String baseUrl = call.getString("baseUrl", "");
        String token = call.getString("token", "");
        int testSeconds = call.getInt("testSeconds", 0);
        if (baseUrl == null || baseUrl.isEmpty() || token == null || token.isEmpty()) {
            call.reject("ต้องส่ง baseUrl และ token");
            return;
        }
        // โหมดอัตโนมัติกับการจับเวลาจากหน้าเว็บทำงานพร้อมกันไม่ได้ — ปิดฝั่งหน้าเว็บก่อน
        closeDarkPeriod();
        tracking = false;
        save();

        // เขียนสถานะลง prefs ตรงนี้เลย ไม่รอ service สตาร์ต
        // (startForegroundService คืนค่าทันที ถ้าไปอ่าน prefs ต่อจะยังเป็นค่าเก่า)
        SharedPreferences prefs = getContext()
            .getApplicationContext()
            .getSharedPreferences(FocusService.PREFS, Context.MODE_PRIVATE);
        SharedPreferences.Editor edit = prefs.edit()
            .putBoolean("armed", true)
            .putString("baseUrl", baseUrl)
            .putString("token", token)
            .putInt("testSeconds", testSeconds);
        if (!token.equals(prefs.getString("token", "")) || !baseUrl.equals(prefs.getString("baseUrl", ""))) {
            // เปลี่ยนบัญชี/เซิร์ฟเวอร์: เซสชันที่ค้างอยู่เป็นของบัญชีเดิม ล้างทิ้ง
            // (service ที่เพิ่งสร้างใหม่จะอ่านค่าจาก prefs นี้ จึงต้องล้างตรงนี้ด้วย)
            edit.putString("sessionId", "")
                .putLong("requiredMs", 0)
                .putLong("darkAccumMs", 0)
                .putLong("darkStartElapsed", -1)
                .putBoolean("pendingComplete", false)
                .putString("lastResult", "");
        }
        edit.apply();

        Intent intent = new Intent(getContext(), FocusService.class);
        intent.setAction(FocusService.ACTION_ARM);
        intent.putExtra("action", FocusService.ACTION_ARM);
        intent.putExtra("baseUrl", baseUrl);
        intent.putExtra("token", token);
        intent.putExtra("testSeconds", testSeconds);
        if (!startFocusService(intent)) {
            // ระบบไม่ยอมให้สตาร์ต service — บอกหน้าเว็บตามจริง ไม่โชว์ว่ากำลังทำงาน
            prefs.edit().putBoolean("armed", false).apply();
        }
        call.resolve(autoStateObject());
    }

    @PluginMethod
    public void disarm(PluginCall call) {
        Intent intent = new Intent(getContext(), FocusService.class);
        intent.setAction(FocusService.ACTION_DISARM);
        intent.putExtra("action", FocusService.ACTION_DISARM);
        try {
            getContext().startService(intent);
        } catch (Exception ignored) {
            // service ไม่ได้ทำงานอยู่
        }
        getContext()
            .getApplicationContext()
            .getSharedPreferences(FocusService.PREFS, Context.MODE_PRIVATE)
            .edit()
            .putBoolean("armed", false)
            .apply();
        call.resolve(autoStateObject());
    }

    /** สถานะล่าสุดของโหมดอัตโนมัติ (service เขียนลง SharedPreferences ทุกครั้งที่เปลี่ยน) */
    @PluginMethod
    public void autoState(PluginCall call) {
        call.resolve(autoStateObject());
    }

    /** ขอสิทธิ์แสดงการแจ้งเตือน (Android 13+) — ไม่ได้สิทธิ์ก็ยังทำงาน แค่ไม่เห็นการแจ้งเตือน */
    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        JSObject out = new JSObject();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            out.put("granted", true);
            call.resolve(out);
            return;
        }
        boolean granted = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED;
        if (!granted && getActivity() != null) {
            ActivityCompat.requestPermissions(
                getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 7311);
        }
        out.put("granted", granted);
        call.resolve(out);
    }

    /**
     * เปิดหน้าตั้งค่า "ไม่ให้ระบบประหยัดแบตปิดแอปนี้"
     * จำเป็นกับเครื่อง Xiaomi/MIUI, Oppo, Vivo ที่ฆ่า service เบื้องหลังอย่างดุดัน
     */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        JSObject out = new JSObject();
        try {
            Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            out.put("opened", true);
        } catch (Exception err) {
            try {
                Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                fallback.setData(Uri.parse("package:" + getContext().getPackageName()));
                fallback.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(fallback);
                out.put("opened", true);
            } catch (Exception ignored) {
                out.put("opened", false);
            }
        }
        call.resolve(out);
    }

    /** ระบบคืนเฉพาะ service ของแอปตัวเองตั้งแต่ Android 8 — พอใช้ตรวจว่าโหมดยังทำงานอยู่ */
    @SuppressWarnings("deprecation")
    private boolean isServiceRunning() {
        try {
            ActivityManager am = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
            if (am == null) return false;
            for (ActivityManager.RunningServiceInfo info : am.getRunningServices(Integer.MAX_VALUE)) {
                if (FocusService.class.getName().equals(info.service.getClassName())) return true;
            }
        } catch (Exception ignored) {
            // บางรุ่นจำกัดข้อมูลนี้ — ถือว่าไม่รู้
        }
        return false;
    }

    private boolean startFocusService(Intent intent) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                getContext().startForegroundService(intent);
            } else {
                getContext().startService(intent);
            }
            return true;
        } catch (Exception ignored) {
            // ระบบไม่ยอมให้สตาร์ต (เช่น ถูกจำกัดพื้นหลัง) — หน้าเว็บจะรายงานว่ายังไม่ติดอาวุธ
            return false;
        }
    }

    private JSObject autoStateObject() {
        SharedPreferences p = getContext()
            .getApplicationContext()
            .getSharedPreferences(FocusService.PREFS, Context.MODE_PRIVATE);
        JSObject out = new JSObject();
        out.put("armed", p.getBoolean("armed", false));
        out.put("sessionId", p.getString("sessionId", ""));
        out.put("subjectName", p.getString("subjectName", ""));
        out.put("requiredMs", p.getLong("requiredMs", 0));
        out.put("darkAccumMs", p.getLong("darkAccumMs", 0));
        out.put("counting", p.getLong("darkStartElapsed", -1) >= 0);
        out.put("lastResult", p.getString("lastResult", ""));
        out.put("bottlesToday", p.getLong("bottlesToday", 0));
        boolean notifications = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            notifications = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
        }
        out.put("notificationsAllowed", notifications);
        out.put("testSeconds", p.getInt("testSeconds", 0));
        out.put("baseUrl", p.getString("baseUrl", ""));
        out.put("serviceRunning", isServiceRunning());
        return out;
    }

    /* -------------------------------------------------------------- helpers */

    private JSObject state() {
        long now = SystemClock.elapsedRealtime();
        long dark = darkAccumMs + (darkStartElapsed >= 0 ? now - darkStartElapsed : 0);
        JSObject out = new JSObject();
        out.put("tracking", tracking);
        out.put("sessionId", sessionId);
        out.put("darkMs", dark);
        out.put("requiredMs", requiredMs);
        out.put("elapsedMs", tracking ? now - startElapsed : 0);
        out.put("screenOff", darkStartElapsed >= 0);
        out.put("interrupted", interrupted);
        if (interruptReason != null) out.put("reason", interruptReason);
        out.put("startedAtWall", startWall);
        out.put("nowWall", System.currentTimeMillis());
        return out;
    }

    private boolean isScreenDark() {
        return power != null && !power.isInteractive();
    }

    private void closeDarkPeriod() {
        if (darkStartElapsed >= 0) {
            darkAccumMs += Math.max(0, SystemClock.elapsedRealtime() - darkStartElapsed);
            darkStartElapsed = -1;
        }
    }

    private void interrupt(String reason) {
        if (!tracking || interrupted) return;
        closeDarkPeriod();
        interrupted = true;
        interruptReason = reason;
        save();
        notifyState();
    }

    private void notifyState() {
        notifyListeners("stateChanged", state());
    }

    /* ------------------------------------------------------------- receiver */

    private void registerReceiver() {
        if (receiverRegistered) return;
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                onScreenEvent(intent == null ? null : intent.getAction());
            }
        };
        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        filter.addAction(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_USER_PRESENT);
        try {
            Context ctx = getContext().getApplicationContext();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ctx.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                ctx.registerReceiver(receiver, filter);
            }
            receiverRegistered = true;
        } catch (Exception err) {
            receiverRegistered = false;
        }
    }

    private void unregisterReceiver() {
        if (!receiverRegistered) return;
        try {
            getContext().getApplicationContext().unregisterReceiver(receiver);
        } catch (Exception ignored) {
            // already gone
        }
        receiverRegistered = false;
    }

    private void onScreenEvent(String action) {
        if (!tracking || action == null) return;
        long now = SystemClock.elapsedRealtime();

        if (Intent.ACTION_SCREEN_OFF.equals(action)) {
            if (darkStartElapsed < 0) {
                darkStartElapsed = now;
                save();
                notifyState();
            }
            return;
        }

        if (Intent.ACTION_SCREEN_ON.equals(action)) {
            closeDarkPeriod();
            save();
            notifyState();
            return;
        }

        if (Intent.ACTION_USER_PRESENT.equals(action)) {
            // ปลดล็อก = นักเรียนกลับมาใช้เครื่องแล้ว
            closeDarkPeriod();
            save();
            if (interrupted) return;
            if (requiredMs > 0 && darkAccumMs < requiredMs) {
                interrupt("early_wake");
            } else {
                notifyState();
            }
        }
    }

    /* ------------------------------------------------------------ lifecycle */

    @Override
    public void handleOnPause() {
        super.handleOnPause();
        if (!tracking || interrupted) return;
        // ให้เวลาระบบส่ง ACTION_SCREEN_OFF ก่อน แล้วค่อยตัดสินว่า "ออกจากแอป"
        handler.postDelayed(pauseCheck, PAUSE_GRACE_MS);
    }

    @Override
    public void handleOnResume() {
        super.handleOnResume();
        closeDarkPeriod();
        notifyState();
    }

    private final Runnable pauseCheck = new Runnable() {
        @Override
        public void run() {
            if (!tracking || interrupted) return;
            if (darkStartElapsed >= 0) return;   // เข้าโหมดหลับตามปกติ
            if (!power.isInteractive()) return;  // จอดับแล้วแต่ยังไม่ได้รับ broadcast
            if (keyguard != null && keyguard.isKeyguardLocked()) return;
            interrupt("app_switch");
        }
    };

    /* ---------------------------------------------------------- persistence */

    private SharedPreferences prefs() {
        return getContext().getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private void save() {
        prefs().edit()
            .putBoolean("tracking", tracking)
            .putString("sessionId", sessionId)
            .putLong("requiredMs", requiredMs)
            .putLong("startElapsed", startElapsed)
            .putLong("startWall", startWall)
            .putLong("darkAccumMs", darkAccumMs)
            .putLong("darkStartElapsed", darkStartElapsed)
            .putBoolean("interrupted", interrupted)
            .putString("interruptReason", interruptReason)
            .apply();
    }

    private void restore() {
        SharedPreferences p = prefs();
        tracking = p.getBoolean("tracking", false);
        sessionId = p.getString("sessionId", "");
        requiredMs = p.getLong("requiredMs", 0);
        startElapsed = p.getLong("startElapsed", 0);
        startWall = p.getLong("startWall", 0);
        darkAccumMs = p.getLong("darkAccumMs", 0);
        darkStartElapsed = p.getLong("darkStartElapsed", -1);
        interrupted = p.getBoolean("interrupted", false);
        interruptReason = p.getString("interruptReason", null);
        if (tracking && startElapsed <= 0) tracking = false;
    }
}
