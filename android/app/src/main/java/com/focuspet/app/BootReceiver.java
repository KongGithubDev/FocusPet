package com.focuspet.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

/**
 * เปิดโหมดอัตโนมัติกลับมาเองหลังเครื่องรีสตาร์ต
 *
 * ถ้านักเรียนเคยเปิด "โหมดอัตโนมัติ" ไว้ (armed = true ใน SharedPreferences)
 * หลังรีบูตเราจะสตาร์ต FocusService ต่อให้ โดยไม่ต้องเปิดแอปอีกรอบ
 * ถ้ายังไม่เคยเปิด จะไม่ทำอะไรเลย — ไม่มีการเฝ้าหน้าจอโดยที่นักเรียนไม่ได้สั่ง
 */
public class BootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (action == null) return;
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
            && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
            && !"android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            return;
        }

        SharedPreferences prefs = context.getApplicationContext()
            .getSharedPreferences(FocusService.PREFS, Context.MODE_PRIVATE);
        if (!prefs.getBoolean("armed", false)) return;
        if (prefs.getString("token", "").isEmpty() || prefs.getString("baseUrl", "").isEmpty()) return;

        Intent start = new Intent(context, FocusService.class);
        start.setAction(FocusService.ACTION_ARM);
        start.putExtra("action", FocusService.ACTION_ARM);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(start);
            } else {
                context.startService(start);
            }
        } catch (Exception ignored) {
            // บางรุ่นจำกัดการสตาร์ต service หลังบูต — นักเรียนเปิดแอปครั้งเดียวก็กลับมาทำงาน
        }
    }
}
