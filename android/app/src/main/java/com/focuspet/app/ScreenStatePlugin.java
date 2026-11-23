package com.focuspet.app;

import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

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
