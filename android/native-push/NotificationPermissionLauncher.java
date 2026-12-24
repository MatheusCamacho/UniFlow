package com.matheuscamacho.uniflow;

import android.Manifest;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;

public abstract class NotificationPermissionLauncher extends com.google.androidbrowserhelper.trusted.LauncherActivity {
    private static final int NOTIFICATION_PERMISSION = 1;
    private static final String FIRST_LAUNCH = "opened";
    private static final String WAITING = "waitingForNotificationPermission";
    private boolean waitingForPermission;

    @Override
    protected void onCreate(Bundle state) {
        SharedPreferences startup = getSharedPreferences("uniflow_startup", MODE_PRIVATE);
        boolean restoringRequest = state != null && state.getBoolean(WAITING);
        boolean firstLaunch = !startup.getBoolean(FIRST_LAUNCH, false);
        boolean shouldRequest = firstLaunch && Build.VERSION.SDK_INT >= 33
            && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED;
        waitingForPermission = restoringRequest || shouldRequest;
        super.onCreate(state);

        if (isFinishing()) return;
        if (firstLaunch) startup.edit().putBoolean(FIRST_LAUNCH, true).apply();
        if (shouldRequest && !restoringRequest) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_PERMISSION);
        }
    }

    @Override
    protected boolean shouldLaunchImmediately() {
        return !waitingForPermission;
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean(WAITING, waitingForPermission);
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == NOTIFICATION_PERMISSION && waitingForPermission) {
            waitingForPermission = false;
            launchTwa();
        }
    }
}
